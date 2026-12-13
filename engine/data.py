"""Data layer for one market (see engine/markets.py): stock list, daily prices and a point-in-time
quarterly fundamentals panel.

Every fundamental value carries an `avail` date: the first day the market could have known it.
Signals may only read rows whose `avail` is on or before the rebalance date.
"""
import io
import json
import os
import pickle
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pandas as pd
import yfinance as yf

from . import config as C

ROWS = {
    "ni": ["Net Income Common Stockholders", "Net Income", "Net Income From Continuing Operation Net Minority Interest"],
    "opinc": ["Operating Income", "EBIT"],
    "gp": ["Gross Profit"],
    "eps": ["Diluted EPS", "Basic EPS"],
    "ocf": ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"],
    "div": ["Cash Dividends Paid", "Common Stock Dividend Paid"],
    "rep": ["Repurchase Of Capital Stock", "Common Stock Payments"],
    "iss": ["Issuance Of Capital Stock", "Common Stock Issuance"],
    "equity": ["Stockholders Equity", "Common Stock Equity"],
    "assets": ["Total Assets"],
    "shares": ["Ordinary Shares Number", "Share Issued"],
}
FLOW_ITEMS = ["ni", "opinc", "gp", "eps", "ocf", "div", "rep", "iss"]
STOCK_ITEMS = ["equity", "assets", "shares"]

# Column names accepted in data/fundamentals_override/<SYMBOL>.csv
OVERRIDE_COLS = {
    "net_income": "ni", "operating_income": "opinc", "gross_profit": "gp", "eps": "eps",
    "operating_cash_flow": "ocf", "dividends_paid": "div", "buybacks": "rep", "shares_issued": "iss",
    "equity": "equity", "total_assets": "assets", "shares_outstanding": "shares",
}


def _fresh(path, max_age_h):
    return os.path.exists(path) and (time.time() - os.path.getmtime(path)) < max_age_h * 3600


def _load_pickle(path):
    with open(path, "rb") as f:
        return pickle.load(f)


def _save_pickle(obj, path):
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        pickle.dump(obj, f)
    os.replace(tmp, path)


def yahoo_symbol(sym, mkt):
    return sym + mkt["yahoo_suffix"]


def cache_dir(mkt):
    d = os.path.join(C.CACHE_DIR, mkt["id"])
    os.makedirs(d, exist_ok=True)
    return d


def override_dir(mkt):
    d = os.path.join(C.OVERRIDE_DIR, mkt["id"])
    os.makedirs(d, exist_ok=True)
    return d


# ---------------------------------------------------------------- universe
def load_universe(mkt, force=False):
    path = os.path.join(cache_dir(mkt), "universe.json")
    cons = mkt["constituents"]
    if not force and _fresh(path, C.UNIVERSE_MAX_AGE_HOURS):
        with open(path) as f:
            return json.load(f)
    source = cons["source"]
    col = cons["columns"]
    try:
        req = urllib.request.Request(cons["url"], headers={"User-Agent": "Mozilla/5.0"})
        raw = urllib.request.urlopen(req, timeout=20).read().decode("utf-8", "ignore")
        df = pd.read_csv(io.StringIO(raw))
        strip = cons.get("strip_suffix") or ""
        rows = [{"symbol": str(r[col["symbol"]]).strip(),
                 "name": str(r[col["name"]]).strip().replace(strip, "") if strip else str(r[col["name"]]).strip(),
                 "industry": str(r[col["industry"]]).strip()} for _, r in df.iterrows()]
        if len(rows) < cons["min_count"]:
            raise ValueError("constituent list too short")
    except Exception as e:  # offline or site change
        if os.path.exists(path):
            with open(path) as f:
                return json.load(f)
        source = f"built-in list (live download failed: {e})"
        rows = [{"symbol": s, "name": n, "industry": i} for s, n, i in cons["fallback"]]
    out = {"source": source, "fetched": pd.Timestamp.now().isoformat(timespec="seconds"), "companies": rows}
    with open(path, "w") as f:
        json.dump(out, f, indent=1)
    return out


# ---------------------------------------------------------------- prices
def price_start_date(today=None):
    today = pd.Timestamp(today or pd.Timestamp.today()).normalize()
    # test window + price lookback + an extra year so quarter-end market values exist for the payout measure
    years = C.TEST_YEARS + C.FUNDAMENTAL_HISTORY_YEARS + 1
    return (today - pd.DateOffset(years=years)).replace(day=1)


def load_prices(mkt, symbols, force=False):
    """Returns dict(adj=DataFrame, close=DataFrame, index=Series, fetched=str). Columns are the market's symbols;
    "index" is the market's benchmark."""
    path = os.path.join(cache_dir(mkt), "prices.pkl")
    bench = mkt["benchmark"]["ticker"]
    if not force and _fresh(path, C.PRICE_MAX_AGE_HOURS):
        cached = _load_pickle(path)
        if set(symbols) <= set(cached["adj"].columns):
            return cached
    tickers = [yahoo_symbol(s, mkt) for s in symbols] + [bench]
    raw = yf.download(tickers, start=price_start_date().strftime("%Y-%m-%d"), auto_adjust=False,
                      progress=False, threads=True, group_by="column")
    adj, close = raw["Adj Close"].copy(), raw["Close"].copy()
    index = adj[bench].dropna()
    rename = {yahoo_symbol(s, mkt): s for s in symbols}
    adj = adj.drop(columns=[bench]).rename(columns=rename)
    close = close.drop(columns=[bench]).rename(columns=rename)
    # trading calendar = days the index traded
    adj, close = adj.reindex(index.index), close.reindex(index.index)
    for df in (adj, close):
        df.index = pd.DatetimeIndex(df.index).tz_localize(None)
    index.index = pd.DatetimeIndex(index.index).tz_localize(None)
    out = {"adj": adj, "close": close, "index": index, "fetched": pd.Timestamp.now().isoformat(timespec="seconds")}
    _save_pickle(out, path)
    return out


# ---------------------------------------------------------------- fundamentals (raw)
def _fetch_one(ysym):
    t = yf.Ticker(ysym)
    out = {}
    for attr in ("quarterly_income_stmt", "quarterly_balance_sheet", "quarterly_cashflow",
                 "income_stmt", "balance_sheet", "cashflow"):
        for attempt in range(3):
            try:
                df = getattr(t, attr)
                out[attr] = df if isinstance(df, pd.DataFrame) else pd.DataFrame()
                break
            except Exception:
                time.sleep(1.5 * (attempt + 1))
                out[attr] = pd.DataFrame()
    try:
        out["shares_now"] = float(t.fast_info["shares"])
    except Exception:
        out["shares_now"] = np.nan
    return out


def load_raw_fundamentals(mkt, symbols, force=False, progress=None):
    path = os.path.join(cache_dir(mkt), "fundamentals_raw.pkl")
    cached = {}
    if os.path.exists(path):
        cached = _load_pickle(path)
        if not force and _fresh(path, C.FUNDAMENTAL_MAX_AGE_HOURS) and set(symbols) <= set(cached):
            return cached
    todo = list(symbols)
    done = 0
    result = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        for sym, data in zip(todo, ex.map(_fetch_one, [yahoo_symbol(x, mkt) for x in todo])):
            # keep the older cached copy if this download came back empty
            if all(isinstance(v, pd.DataFrame) and v.empty for k, v in data.items() if k != "shares_now") and sym in cached:
                data = cached[sym]
            result[sym] = data
            done += 1
            if progress:
                progress(done, len(todo), sym)
    _save_pickle(result, path)
    return result


# ---------------------------------------------------------------- fundamentals (point-in-time panel)
def _row(df, item):
    if df is None or df.empty:
        return pd.Series(dtype=float)
    for name in ROWS[item]:
        if name in df.index:
            s = pd.to_numeric(df.loc[name], errors="coerce")
            s.index = pd.DatetimeIndex(s.index).tz_localize(None).normalize()
            return s.dropna()
    return pd.Series(dtype=float)


def _lag(qend, dis):
    return pd.Timedelta(days=dis["year_end_lag_days"] if qend.month == dis["fy_end_month"] else dis["quarter_lag_days"])


def _fy_end(q, dis):
    """End of the fiscal year containing quarter end q (the market's fiscal year-end month)."""
    m = dis["fy_end_month"]
    return pd.Timestamp(year=q.year + (1 if q.month > m else 0), month=m, day=1) + pd.offsets.MonthEnd(0)


def _read_override(sym, mkt):
    path = os.path.join(override_dir(mkt), f"{sym}.csv")
    if not os.path.exists(path):
        return None
    df = pd.read_csv(path)
    df["quarter_end"] = pd.to_datetime(df["quarter_end"]).dt.normalize()
    if "announce_date" in df.columns:
        df["announce_date"] = pd.to_datetime(df["announce_date"]).dt.normalize()
    return df.set_index("quarter_end").sort_index()


def build_item_table(sym, raw, quarters, mkt):
    """Per quarter end: value, availability date and source of every raw item."""
    dis = mkt["disclosure"]
    ye_lag = pd.Timedelta(days=dis["year_end_lag_days"])
    qi, qb, qc = raw.get("quarterly_income_stmt"), raw.get("quarterly_balance_sheet"), raw.get("quarterly_cashflow")
    ai, ab, ac = raw.get("income_stmt"), raw.get("balance_sheet"), raw.get("cashflow")
    ovr = _read_override(sym, mkt)
    recs = {}
    for item in FLOW_ITEMS:
        q_src = _row(qc if item in ("ocf", "div", "rep", "iss") else qi, item)
        a_src = _row(ac if item in ("ocf", "div", "rep", "iss") else ai, item)
        for q in quarters:
            val, avail, src = np.nan, pd.NaT, None
            if ovr is not None and q in ovr.index and _ovr_col(item) in ovr.columns and pd.notna(ovr.at[q, _ovr_col(item)]):
                val = float(ovr.at[q, _ovr_col(item)])
                if item in ("div", "rep"):
                    val = -abs(val)
                avail = ovr.at[q, "announce_date"] if "announce_date" in ovr.columns and pd.notna(ovr.at[q, "announce_date"]) else q + _lag(q, dis)
                src = "override"
            elif q in q_src.index:
                val, avail, src = float(q_src[q]), q + _lag(q, dis), "quarterly"
            else:
                fy = _fy_end(q, dis)
                if fy in a_src.index:
                    val, avail, src = float(a_src[fy]) / 4.0, fy + ye_lag, "annual/4"
            recs[(q, item)] = (val, avail, src)
    for item in STOCK_ITEMS:
        qs, as_ = _row(qb, item), _row(ab, item)
        points = []  # (date, value, avail, src)
        for d, v in qs.items():
            points.append((d, float(v), d + _lag(d, dis), "quarterly"))
        for d, v in as_.items():
            if d not in qs.index:
                points.append((d, float(v), d + ye_lag, "annual"))
        if ovr is not None and _ovr_col(item) in ovr.columns:
            for d, r in ovr.iterrows():
                if pd.notna(r[_ovr_col(item)]):
                    av = r["announce_date"] if "announce_date" in ovr.columns and pd.notna(r.get("announce_date")) else d + _lag(d, dis)
                    points = [p for p in points if p[0] != d] + [(d, float(r[_ovr_col(item)]), av, "override")]
        points.sort()
        for q in quarters:
            prior = [p for p in points if p[0] <= q]
            if prior:
                d, v, av, src = prior[-1]
                recs[(q, item)] = (v, av, src if d == q else f"{src} (carried from {d.date()})")
            else:
                recs[(q, item)] = (np.nan, pd.NaT, None)
    return recs


def _ovr_col(item):
    for k, v in OVERRIDE_COLS.items():
        if v == item:
            return k
    return item


def build_panel(mkt, universe, raw_all, prices):
    """Long table: symbol, qend, measure, value, avail, source."""
    today = pd.Timestamp.today().normalize()
    first = today - pd.DateOffset(years=C.TEST_YEARS + C.FUNDAMENTAL_HISTORY_YEARS) - pd.DateOffset(months=3)
    quarters = list(pd.date_range(first, today, freq="QE").normalize())
    close = prices["close"]
    rows, item_audit = [], {}
    for comp in universe["companies"]:
        sym = comp["symbol"]
        raw = raw_all.get(sym, {})
        recs = build_item_table(sym, raw, quarters, mkt)
        item_audit[sym] = recs
        shares_now = raw.get("shares_now", np.nan)
        px = close[sym].dropna() if sym in close.columns else pd.Series(dtype=float)
        for q in quarters:
            g = lambda it: recs[(q, it)]

            def ratio(num, den, positive_den=True):
                (nv, na, ns), (dv, da, ds) = g(num), g(den)
                if np.isnan(nv) or np.isnan(dv) or dv == 0 or (positive_den and dv < 0):
                    return None
                return nv / dv, max(na, da), ns
            vals = {
                "roe": ratio("ni", "equity"),
                "roa": ratio("ni", "assets"),
                "opbe": ratio("opinc", "equity"),
                "cbopa": ratio("ocf", "assets"),
                "gpa": ratio("gp", "assets"),
            }
            ev, ea, es = g("eps")
            if np.isnan(ev):
                r = ratio("ni", "shares")
                vals["eps"] = r
            else:
                vals["eps"] = (ev, ea, es)
            dv, da, ds = g("div")
            rv, ra, _ = g("rep")
            iv, ia, _ = g("iss")
            mcap = np.nan
            if not px.empty and not np.isnan(shares_now):
                p_q = px[:q]
                if len(p_q) and (q - p_q.index[-1]).days < 10:
                    mcap = float(p_q.iloc[-1]) * shares_now
            if not np.isnan(dv) and not np.isnan(mcap) and mcap > 0:
                payout = -(dv + (0 if np.isnan(rv) else rv)) - (0 if np.isnan(iv) else iv)
                vals["payout"] = (payout / mcap, max(x for x in (da, ra, ia) if pd.notna(x)), ds)
            else:
                vals["payout"] = None
            for m, v in vals.items():
                if v is not None and np.isfinite(v[0]) and pd.notna(v[1]):
                    rows.append((sym, q, m, float(v[0]), pd.Timestamp(v[1]), v[2]))
    panel = pd.DataFrame(rows, columns=["symbol", "qend", "measure", "value", "avail", "source"])
    return panel, item_audit
