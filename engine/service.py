"""Glue between the data layer, the strategies and the web API. Holds each market's loaded data in memory."""
import json
import os
import threading
import traceback
import uuid

import numpy as np
import pandas as pd

from . import config as C
from . import data as D
from . import markets as M
from . import strategies as S
from .common import BENCH, completed_month_ends, summarize


class MarketData:
    """Everything loaded for one market. Strategy modules receive this as `ctx`."""

    def __init__(self, market):
        self.market = market
        self.lock = threading.RLock()
        self.ready = False
        self.stage = "Waiting"
        self.progress = 0.0
        self.error = None
        self.universe = self.prices = self.panel = self.raw = None
        self.shares_now = {}

    def status(self):
        idx = self.prices["index"] if self.prices else None
        b = self.market["benchmark"]
        return {"market": self.market["id"], "name": self.market["name"], "locale": self.market["locale"],
                "ready": self.ready, "stage": self.stage, "progress": round(self.progress, 3), "error": self.error,
                "prices_asof": idx.index[-1].strftime("%Y-%m-%d") if idx is not None else None,
                "bench_name": b["name"], "bench_short": b["short"],
                "bench_last": float(idx.iloc[-1]) if idx is not None else None,
                "bench_change": float(idx.iloc[-1] / idx.iloc[-2] - 1) if idx is not None else None,
                "universe_source": self.universe["source"] if self.universe else None,
                "companies": len(self.universe["companies"]) if self.universe else None}


DATA = {mid: MarketData(m) for mid, m in M.MARKETS.items()}


def ctx_for(mid):
    return DATA[mid]


def status():
    ms = [d.status() for d in DATA.values()]
    return {"ready": all(m["ready"] for m in ms), "markets": ms}


def _needs_fundamentals(mid):
    return any(S.supports(s, mid) and s["impl"].NEEDS_FUNDAMENTALS for s in S.STRATEGIES.values())


def load_market(mid, force=False):
    st = DATA[mid]
    mkt = st.market
    try:
        st.ready, st.error = False, None
        st.stage, st.progress = f"Fetching {mkt['name']} stock list", 0.02
        uni = D.load_universe(mkt, force=force)
        syms = [c["symbol"] for c in uni["companies"]]
        st.stage, st.progress = "Downloading daily prices", 0.08
        prices = D.load_prices(mkt, syms, force=force)
        raw, panel = {}, None
        if _needs_fundamentals(mid):
            def prog(done, total, sym):
                st.stage = f"Downloading company results ({done}/{total}) · {sym}"
                st.progress = 0.15 + 0.75 * done / total
            raw = D.load_raw_fundamentals(mkt, syms, force=force, progress=prog)
            st.stage, st.progress = "Building point-in-time fundamentals", 0.93
            panel, _ = D.build_panel(mkt, uni, raw, prices)
        with st.lock:
            st.universe, st.prices, st.raw, st.panel = uni, prices, raw, panel
            st.shares_now = {s: raw.get(s, {}).get("shares_now", np.nan) for s in syms}
            st.ready, st.stage, st.progress = True, "Ready", 1.0
    except Exception as e:
        traceback.print_exc()
        st.error, st.stage = f"{type(e).__name__}: {e}", "Failed"


def start_background_load(force=False, market=None):
    ids = [market] if market else list(DATA)

    def run():
        for mid in ids:
            load_market(mid, force=force)
    threading.Thread(target=run, daemon=True).start()


# ---------------------------------------------------------------- helpers
def _clean(o):
    """Make numpy / pandas values JSON-safe (NaN -> None)."""
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (pd.Timestamp,)):
        return o.strftime("%Y-%m-%d")
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (float, np.floating)):
        return None if not np.isfinite(o) else float(o)
    return o


def _names(ctx):
    return {c["symbol"]: c for c in ctx.universe["companies"]}


def meta(mid, sid):
    return {"market": M.public(M.get(mid)), "strategy": S.public(S.get(sid))}


def _strip_raw(holdings):
    for h in holdings:
        h.pop("picks_raw", None)
        h.pop("weights_raw", None)


# ---------------------------------------------------------------- new-portfolio page
def universe_snapshot(mid, sid):
    ctx, strat = ctx_for(mid), S.get(sid)
    d = ctx.prices["index"].index[-1]
    out = strat["impl"].snapshot(ctx, d)
    out["meta"] = meta(mid, sid)
    return _clean(out)


# ---------------------------------------------------------------- back test (static snapshot)
def run_backtest(ctx, strat):
    impl = strat["impl"]
    me = completed_month_ends(ctx.prices["index"])
    n = C.TEST_YEARS * 12
    reb = me[-(n + 1):-1]
    ends = me[-n:]
    monthly, holdings, audits, coverage = impl.simulate(ctx, reb, ends)
    series, mets = summarize(monthly, reb[0].strftime("%Y-%m-%d"), impl.PORTS, ctx.market["risk_free"])
    return {
        "window": {"start": reb[0].strftime("%Y-%m-%d"), "end": ends[-1].strftime("%Y-%m-%d"), "months": len(monthly)},
        "series": series, "metrics": mets, "monthly": monthly, "holdings": holdings,
        "checks": build_checks(ctx, strat, audits, coverage, "back test"),
    }


def build_checks(ctx, strat, audits, coverage, label):
    impl, mkt = strat["impl"], ctx.market
    all_ok = all(a["ok"] for a in audits)
    return {
        "no_lookahead": {
            "passed": all_ok,
            "summary": (f"All {len(audits)} rebalances in the {label} used only prices up to the signal date and company "
                        f"results whose release date (statutory filing deadline) had passed. Returns are measured strictly "
                        f"after each rebalance." if all_ok else "One or more rebalances failed the look-ahead audit."),
            "rules": impl.lookahead_rules(ctx),
            "audit": audits,
        },
        "missing": impl.missing_report(ctx, coverage),
        "caveats": list(mkt["caveats"]) + impl.caveats(ctx) + [
            f"The Sharpe ratio uses a {mkt['risk_free']:.1%} annual risk-free rate ({mkt['risk_free_note']}). Trading costs are ignored.",
        ],
    }


# ---------------------------------------------------------------- forward test (dynamic)
def _forward(pf, ctx, strat):
    """Updates the forward-test record of a portfolio: new month-end rebalances are appended and frozen."""
    impl = strat["impl"]
    idx = ctx.prices["index"]
    start = pd.Timestamp(pf["forward"]["start"])
    last = idx.index[-1]
    me_after = [d for d in completed_month_ends(idx) if d > start]
    reb = [start] + me_after
    ends = me_after + ([last] if last > reb[-1] else [])
    reb = reb[:len(ends)] if ends else []
    frozen = pf["forward"].get("rebalances", [])
    if not reb:  # created today: show the initial picks with nothing to measure yet
        if not frozen:
            frozen = [{"date": start.strftime("%Y-%m-%d"), **impl.initial_picks(ctx, start)}]
        pf["forward"]["rebalances"] = frozen
        names = _names(ctx)
        h = frozen[0]
        return {"status": "waiting", "start": pf["forward"]["start"], "next_rebalance": (start + pd.offsets.BMonthEnd(0)).strftime("%Y-%m-%d"),
                "holdings": [{"date": h["date"], "end": None, "fallback": h.get("fallback", False),
                              **{k: [{"symbol": s, "name": names.get(s, {}).get("name", s), "weight": w, "ret": None}
                                     for s, w in h["weights"][k].items()] for k in impl.PORTS}}],
                "series": None, "metrics": None, "monthly": [], "checks": None}
    monthly, holdings, audits, coverage = impl.simulate(ctx, reb, ends,
                                                        partial_last=ends[-1] == last and last not in me_after, frozen=frozen)
    pf["forward"]["rebalances"] = [{"date": h["date"], "picks": h["picks_raw"], "fallback": h["fallback"],
                                    "weights": h["weights_raw"]} for h in holdings]
    series, mets = summarize(monthly, reb[0].strftime("%Y-%m-%d"), impl.PORTS, ctx.market["risk_free"])
    _strip_raw(holdings)
    return {"status": "live", "start": pf["forward"]["start"], "asof": last.strftime("%Y-%m-%d"),
            "next_rebalance": (last + pd.offsets.BMonthEnd(0 if last != last + pd.offsets.BMonthEnd(0) else 1)).strftime("%Y-%m-%d"),
            "series": series, "metrics": mets, "monthly": monthly, "holdings": holdings,
            "checks": build_checks(ctx, strat, audits, coverage, "forward test")}


# ---------------------------------------------------------------- storage
_RENAMED_KEYS = {"nifty": BENCH, "twin_fallback": "fallback"}   # files saved by earlier versions


def _normalize(o):
    if isinstance(o, dict):
        return {_RENAMED_KEYS.get(k, k): _normalize(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_normalize(v) for v in o]
    return o


def _path(pid):
    return os.path.join(C.PORTFOLIO_DIR, f"{pid}.json")


def _save(pf):
    tmp = _path(pf["id"]) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(_clean(pf), f)
    os.replace(tmp, _path(pf["id"]))


def _load(pid):
    with open(_path(pid), encoding="utf-8") as f:
        return _normalize(json.load(f))


def create_portfolio(name, mid, sid):
    ctx, strat = ctx_for(mid), S.get(sid)
    with ctx.lock:
        bt = run_backtest(ctx, strat)
        _strip_raw(bt["holdings"])
        pid = uuid.uuid4().hex[:10]
        asof = ctx.prices["index"].index[-1].strftime("%Y-%m-%d")
        pf = {"id": pid, "name": name, "market": mid, "strategy": sid,
              "created": pd.Timestamp.now().isoformat(timespec="seconds"), "data_asof": asof,
              "backtest": bt, "forward": {"start": asof, "rebalances": []}}
        _forward(pf, ctx, strat)
        _save(pf)
        return pid


def portfolio_market(pid):
    return _load(pid)["market"]


def get_portfolio(pid):
    pf = _load(pid)
    ctx, strat = ctx_for(pf["market"]), S.get(pf["strategy"])
    with ctx.lock:
        fwd = _forward(pf, ctx, strat)
    _save(pf)  # persists any newly frozen monthly picks
    out = {k: pf[k] for k in ("id", "name", "market", "strategy", "created", "data_asof", "backtest")}
    out["forward"] = fwd
    out["meta"] = meta(pf["market"], pf["strategy"])
    return _clean(out)


def list_portfolios():
    out = []
    for fn in sorted(os.listdir(C.PORTFOLIO_DIR)):
        if not fn.endswith(".json"):
            continue
        try:
            pf = _load(fn[:-5])
            strat, mkt = S.get(pf["strategy"]), M.get(pf["market"])
        except Exception:
            continue
        pk = S.primary_key(strat)
        bt = pf["backtest"]
        primary = next(p for p in strat["portfolios"] if p["key"] == pk)
        out.append({"id": pf["id"], "name": pf["name"], "market": pf["market"], "strategy": pf["strategy"],
                    "market_name": mkt["name"], "strategy_name": strat["name"],
                    "primary_label": primary["label"], "bench_name": mkt["benchmark"]["name"],
                    "created": pf["created"], "spark": bt["series"][pk], "spark_bench": bt["series"][BENCH],
                    "total_return": bt["metrics"][pk]["total_return"],
                    "excess": bt["metrics"][pk]["excess_total"], "sharpe": bt["metrics"][pk]["sharpe"],
                    "window": bt["window"]})
    out.sort(key=lambda p: p["created"], reverse=True)
    return _clean(out)


def delete_portfolio(pid):
    p = _path(pid)
    if os.path.exists(p):
        os.remove(p)
