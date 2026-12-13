"""Twin Momentum strategy: price trend + fundamental score, three portfolios, monthly rebalance.
Market-specific facts (benchmark, disclosure lags, risk-free rate) come from ctx.market."""
import numpy as np
import pandas as pd

from . import config as C
from .common import BENCH, month_ends, last_on_or_before as _last_on_or_before

PORTS = ["twin", "price", "fund"]
NEEDS_FUNDAMENTALS = True


# ---------------------------------------------------------------- STEP 2: price trend
def price_scores(prices, d):
    adj = prices["adj"]
    dates = adj.index
    me = set(month_ends(prices["index"]))
    if d in me:  # month-end rebalance: step back whole months on the month-end calendar
        t1 = _last_on_or_before(dates, (d - pd.DateOffset(months=C.PRICE_SKIP_MONTHS)) + pd.offsets.MonthEnd(0))
        t0 = _last_on_or_before(dates, (d - pd.DateOffset(months=C.PRICE_LOOKBACK_MONTHS)) + pd.offsets.MonthEnd(0))
    else:
        t1 = _last_on_or_before(dates, d - pd.DateOffset(months=C.PRICE_SKIP_MONTHS))
        t0 = _last_on_or_before(dates, d - pd.DateOffset(months=C.PRICE_LOOKBACK_MONTHS))
    p1, p0 = adj.loc[t1], adj.loc[t0]
    ret = (p1 / p0 - 1).replace([np.inf, -np.inf], np.nan)
    return ret, t0, t1


# ---------------------------------------------------------------- STEP 1: fundamental score
def _pct_rank(s):
    s = s.dropna()
    if len(s) <= 1:
        return pd.Series(0.5, index=s.index)
    return (s.rank(method="average") - 1) / (len(s) - 1)


def fundamental_scores(panel, d, symbols):
    """Point-in-time fundamental score at date d. Only rows with avail <= d are read."""
    p = panel[(panel["avail"] <= d) & (panel["symbol"].isin(symbols))]
    stale_cut = d - pd.DateOffset(months=15)
    p = p.sort_values("qend")
    last8 = p.groupby(["symbol", "measure"], sort=False).tail(max(C.QUARTER_WINDOWS))

    feats = {}     # (measure, feature) -> {symbol: value}
    details = {}   # symbol -> measure -> dict
    max_avail = p["avail"].max() if len(p) else pd.NaT
    for (sym, m), grp in last8.groupby(["symbol", "measure"], sort=False):
        if grp["qend"].iloc[-1] < stale_cut:
            continue  # latest result is too old to be meaningful
        v = grp["value"].to_numpy()[::-1]  # most recent first
        n = len(v)
        avgs = {w: float(np.mean(v[:w])) for w in C.QUARTER_WINDOWS if n >= w}
        L = max(avgs) if avgs else None
        f = {}
        if L and L >= 2:
            base = avgs[L]
            for w in C.QUARTER_WINDOWS:
                if w < L:
                    diff = avgs[w] - base
                    f[f"d{w}"] = diff / abs(base) if m == "eps" and base != 0 else (np.nan if m == "eps" else diff)
        if m != "eps":
            f["level"] = avgs.get(4, float(np.mean(v)))
        for k, val in f.items():
            if val is not None and np.isfinite(val):
                feats.setdefault((m, k), {})[sym] = val
        details.setdefault(sym, {})[m] = {
            "avgs": {str(w): a for w, a in avgs.items()},
            "quarters": n,
            "latest_qend": grp["qend"].iloc[-1].strftime("%Y-%m-%d"),
            "latest_avail": grp["avail"].iloc[-1].strftime("%Y-%m-%d"),
            "source": grp["source"].iloc[-1],
            "series": [{"q": q.strftime("%Y-%m-%d"), "v": float(x)} for q, x in zip(grp["qend"], grp["value"])],
        }

    ranks = {key: _pct_rank(pd.Series(vals)) for key, vals in feats.items()}
    sub = pd.DataFrame(index=symbols, columns=C.MEASURE_KEYS, dtype=float)
    for m in C.MEASURE_KEYS:
        cols = [r for (mm, _), r in ranks.items() if mm == m]
        if cols:
            sub[m] = pd.concat(cols, axis=1).mean(axis=1).reindex(symbols)
    n_meas = sub.notna().sum(axis=1)
    score = sub.mean(axis=1).where(n_meas >= C.MIN_MEASURES)
    # Exact additive attribution (Shapley values of a mean-of-ranks model, baseline = 0.5 = median company)
    contrib = sub.sub(0.5).div(n_meas.replace(0, np.nan), axis=0)
    return {"score": score, "sub": sub, "contrib": contrib, "n_measures": n_meas,
            "details": details, "max_avail": max_avail}


# ---------------------------------------------------------------- STEP 3: portfolios
def _groups(score):
    s = score.dropna()
    r = s.rank(ascending=False, method="first")
    size = len(s) / C.N_GROUPS
    return np.ceil(r / size).clip(1, C.N_GROUPS).astype(int), r


def form_portfolios(prices, panel, symbols, d, shares_now):
    pr, t0, t1 = price_scores(prices, d)
    pr = pr.reindex(symbols)
    fs = fundamental_scores(panel, d, symbols)
    fund = fs["score"]
    pg, prank = _groups(pr)
    fg, frank = _groups(fund)

    close_d = prices["close"].loc[:d].ffill().iloc[-1]
    mcap = (close_d * pd.Series(shares_now)).reindex(symbols)

    picks = {}
    picks["price"] = list(pr.dropna().sort_values(ascending=False).index[:C.TOP_N])
    picks["fund"] = list(fund.dropna().sort_values(ascending=False).index[:C.TOP_N])
    both = pr.dropna().index.intersection(fund.dropna().index)
    twin = [s for s in both if pg.get(s) == 1 and fg.get(s) == 1]
    fallback = False
    if not twin:
        fallback = True
        avg_rank = (_pct_rank(pr[both]) + _pct_rank(fund[both])) / 2
        twin = list(avg_rank.sort_values(ascending=False).index[:C.TOP_N])
    else:
        twin = sorted(twin, key=lambda s: -(pr[s] if pd.notna(pr[s]) else 0))
    picks["twin"] = twin

    weights = {}
    for k, names in picks.items():
        mc = mcap.reindex(names)
        if mc.notna().sum() == 0:
            w = pd.Series(1 / len(names), index=names) if names else pd.Series(dtype=float)
        else:
            mc = mc.fillna(mc.median())
            w = mc / mc.sum()
        weights[k] = w

    table = pd.DataFrame({"price_score": pr, "price_group": pg, "price_rank": prank,
                          "fund_score": fund, "fund_group": fg, "fund_rank": frank,
                          "n_measures": fs["n_measures"], "mcap": mcap})
    audit = {"date": d, "price_t0": t0, "price_t1": t1, "fund_max_avail": fs["max_avail"],
             "ok": bool(t1 <= d and (pd.isna(fs["max_avail"]) or fs["max_avail"] <= d))}
    return {"picks": picks, "weights": weights, "fallback": fallback, "table": table,
            "fs": fs, "audit": audit}


# ---------------------------------------------------------------- returns & metrics
def _period_return(adj_ff, weights, d0, d1):
    if weights is None or len(weights) == 0:
        return 0.0, {}
    p0 = adj_ff.loc[d0, weights.index]
    p1 = adj_ff.loc[d1, weights.index]
    r = (p1 / p0 - 1).fillna(0.0)
    return float((weights * r).sum()), {k: float(v) for k, v in r.items()}


def _holdings_rows(form, period_rets, names):
    out = {}
    for k in PORTS:
        w = form["weights"][k]
        out[k] = [{"symbol": s, "name": names.get(s, s), "weight": float(w[s]),
                   "ret": period_rets.get(k, {}).get(s)} for s in w.index]
    return out


def simulate(ctx, rebalance_dates, end_dates, partial_last=False, frozen=None):
    """Runs the strategy across rebalance_dates; period i is held from rebalance_dates[i] to end_dates[i]."""
    prices, panel, universe, shares_now = ctx.prices, ctx.panel, ctx.universe, ctx.shares_now
    symbols = [c["symbol"] for c in universe["companies"]]
    names = {c["symbol"]: c["name"] for c in universe["companies"]}
    adj_ff = prices["adj"].ffill(limit=10)
    idx = prices["index"]
    monthly, holdings, audits, coverage = [], [], [], []
    for i, (d0, d1) in enumerate(zip(rebalance_dates, end_dates)):
        form = form_portfolios(prices, panel, symbols, d0, shares_now)
        if frozen and i < len(frozen):  # forward test: picks already recorded stay fixed
            fz = frozen[i]
            form["picks"] = fz["picks"]
            form["weights"] = {k: pd.Series(fz["weights"][k]) for k in PORTS}
            form["fallback"] = fz.get("fallback", fz.get("twin_fallback", False))
        row = {"start": d0.strftime("%Y-%m-%d"), "end": d1.strftime("%Y-%m-%d")}
        per = {}
        for k in PORTS:
            row[k], per[k] = _period_return(adj_ff, form["weights"][k], d0, d1)
        row[BENCH] = float(idx.loc[d1] / idx.loc[d0] - 1)
        row["partial"] = bool(partial_last and i == len(rebalance_dates) - 1)
        monthly.append(row)
        h = _holdings_rows(form, per, names)
        h.update({"date": d0.strftime("%Y-%m-%d"), "end": d1.strftime("%Y-%m-%d"),
                  "fallback": form["fallback"],
                  "weights_raw": {k: {s: float(v) for s, v in form["weights"][k].items()} for k in PORTS},
                  "picks_raw": form["picks"]})
        holdings.append(h)
        a = form["audit"]
        audits.append({"rebalance": d0.strftime("%Y-%m-%d"),
                       "price_window": f"{a['price_t0'].date()} → {a['price_t1'].date()}",
                       "latest_result_used": a["fund_max_avail"].strftime("%Y-%m-%d") if pd.notna(a["fund_max_avail"]) else None,
                       "holding_from": d0.strftime("%Y-%m-%d"), "holding_to": d1.strftime("%Y-%m-%d"),
                       "ok": a["ok"] and d1 > d0})
        t = form["table"]
        coverage.append({"date": d0, "no_price": list(t.index[t["price_score"].isna()]),
                         "no_fund": list(t.index[t["fund_score"].isna()]),
                         "n_measures": t["n_measures"].to_dict()})
    return monthly, holdings, audits, coverage


# ---------------------------------------------------------------- STEP 5: missing data report
def missing_report(ctx, coverage):
    panel, universe, prices, mkt = ctx.panel, ctx.universe, ctx.prices, ctx.market
    symbols = [c["symbol"] for c in universe["companies"]]
    names = {c["symbol"]: c["name"] for c in universe["companies"]}
    n = len(coverage)
    dis = mkt["disclosure"]
    out = []
    words = mkt.get("financial_industry_words", [])
    banks_like = {c["symbol"] for c in universe["companies"] if any(w in c["industry"] for w in words)}
    for s in symbols:
        issues = []
        no_price = sum(s in c["no_price"] for c in coverage)
        no_fund = sum(s in c["no_fund"] for c in coverage)
        first_px = prices["adj"][s].first_valid_index() if s in prices["adj"].columns else None
        if first_px is None:
            issues.append({"what": "No price history at all", "handling": "Excluded from every ranking and portfolio."})
        elif no_price:
            issues.append({"what": f"Price history only starts {first_px.date()}",
                           "handling": f"Left out of the price-trend ranking for {no_price} of {n} months until "
                                       f"{C.PRICE_LOOKBACK_MONTHS} months of prices existed."})
        ps = panel[panel["symbol"] == s]
        present = set(ps["measure"].unique())
        missing_m = [m for m in C.MEASURE_KEYS if m not in present]
        if missing_m:
            label = ", ".join(next(x["short"] for x in C.MEASURES if x["key"] == m) for m in missing_m)
            why = "not reported for financial companies / not applicable" if s in banks_like else "not available from the data source"
            issues.append({"what": f"Measures unavailable: {label}",
                           "handling": f"Skipped ({why}); score uses the remaining {len(C.MEASURE_KEYS) - len(missing_m)} measures."})
        if no_fund:
            issues.append({"what": f"Fewer than {C.MIN_MEASURES} usable measures in {no_fund} of {n} months",
                           "handling": "No fundamental score those months: left out of the Fundamentals only and Twin portfolios."})
        if len(ps):
            ann = ps["source"].astype(str).str.startswith("annual").mean()
            if ann > 0:
                issues.append({"what": f"{ann:.0%} of quarterly values derived from annual statements",
                               "handling": "Quarterly figures older than the source's ~5-quarter history are the annual "
                                           f"figure ÷ 4 (balance-sheet items carried), released {dis['year_end_lag_days']} days after the {dis['year_end_label']} year end."})
        if issues:
            out.append({"symbol": s, "name": names.get(s, s), "issues": issues})
    return out


# ---------------------------------------------------------------- hooks used by engine.service
def snapshot(ctx, d):
    """Today's scores and picks, for the new-portfolio page."""
    syms = [c["symbol"] for c in ctx.universe["companies"]]
    form = form_portfolios(ctx.prices, ctx.panel, syms, d, ctx.shares_now)
    t, fs = form["table"], form["fs"]
    companies = []
    for c in ctx.universe["companies"]:
        s = c["symbol"]
        r = t.loc[s]
        companies.append({
            **c,
            "price_score": r["price_score"], "price_group": r["price_group"], "price_rank": r["price_rank"],
            "fund_score": r["fund_score"], "fund_group": r["fund_group"], "fund_rank": r["fund_rank"],
            "n_measures": r["n_measures"], "mcap": r["mcap"],
            "sub": fs["sub"].loc[s].to_dict(), "contrib": fs["contrib"].loc[s].to_dict(),
            "details": fs["details"].get(s, {}),
            "in_primary": s in form["picks"]["twin"],
        })
    a = form["audit"]
    return {
        "asof": d, "price_window": [a["price_t0"], a["price_t1"]], "measures": C.MEASURES,
        "companies": companies, "primary_preview": form["picks"]["twin"], "fallback": form["fallback"],
        "settings": {"lookback": C.PRICE_LOOKBACK_MONTHS, "skip": C.PRICE_SKIP_MONTHS, "groups": C.N_GROUPS,
                     "top_n": C.TOP_N, "windows": list(C.QUARTER_WINDOWS), "test_years": C.TEST_YEARS,
                     "min_measures": C.MIN_MEASURES},
    }


def initial_picks(ctx, d):
    syms = [c["symbol"] for c in ctx.universe["companies"]]
    form = form_portfolios(ctx.prices, ctx.panel, syms, d, ctx.shares_now)
    return {"picks": form["picks"], "fallback": form["fallback"],
            "weights": {k: {s: float(v) for s, v in form["weights"][k].items()} for k in PORTS}}


def lookahead_rules(ctx):
    dis = ctx.market["disclosure"]
    return [
        f"Price trend: return from {C.PRICE_LOOKBACK_MONTHS} months to {C.PRICE_SKIP_MONTHS} month before the rebalance date.",
        f"Company results count only from quarter end + {dis['quarter_lag_days']} days ({dis['year_end_lag_days']} days for "
        f"{dis['year_end_label']} year-end and annual statements), following {dis['rule']}.",
        "Holdings are fixed at the rebalance close and held to the next month-end close.",
        "Market value weights use the rebalance-day close.",
    ]


def caveats(ctx):
    return [
        "Market value = rebalance-day close × current shares outstanding (historical share counts are not in the free data source).",
        "Free data has about 5 quarters of quarterly results; older quarters come from annual statements. To replace them, put exact "
        f"quarterly files in data/fundamentals_override/{ctx.market['id']}/.",
    ]
