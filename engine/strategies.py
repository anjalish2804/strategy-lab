"""Strategy registry. Each strategy names its implementation module, the portfolios it builds, the markets it
can run on, and the words the UI shows for it, so pages never hard-code one strategy.

An implementation module must provide:
    PORTS                      list of portfolio keys it builds (must match "portfolios" below)
    NEEDS_FUNDAMENTALS         True if it reads company results
    snapshot(ctx, d)           today's scores + picks for the new-portfolio page
    simulate(ctx, rebalance_dates, end_dates, partial_last=False, frozen=None)
    missing_report(ctx, coverage)
    lookahead_rules(ctx)       plain-language rules shown under "Quick checks"
where ctx is the loaded market data (engine.service.MarketData).
"""
from . import config as C
from . import twin_momentum

STRATEGIES = {
    "TWIN_MOMENTUM": {
        "id": "TWIN_MOMENTUM",
        "name": "Twin Momentum",
        "summary": "Buys stocks whose share price is rising and whose profits are improving. Rebalanced every month end.",
        "markets": ["NIFTY50"],          # or "*" for every market
        "impl": twin_momentum,
        "builder": "factor_ranking",     # which new-portfolio layout the UI uses
        "portfolios": [
            {"key": "twin", "label": "Twin", "long": "Twin momentum", "primary": True,
             "desc": "Stocks in the top group on both price trend and fundamentals."},
            {"key": "price", "label": "Price only", "long": f"Price trend top {C.TOP_N}",
             "desc": f"The {C.TOP_N} stocks with the strongest price trend."},
            {"key": "fund", "label": "Fundamentals only", "long": f"Fundamental top {C.TOP_N}",
             "desc": f"The {C.TOP_N} stocks with the best fundamental score."},
        ],
        "fallback_note": f"No stock was in the top group on both signals, so Twin used the top {C.TOP_N} by average rank.",
        "signals": [
            {"key": "price", "label": "Price trend", "short": "Price"},
            {"key": "fund", "label": "Fundamental score", "short": "Fund"},
        ],
    },
}


def get(sid):
    return STRATEGIES[sid]


def supports(s, mid):
    return s["markets"] == "*" or mid in s["markets"]


def primary_key(s):
    return next(p["key"] for p in s["portfolios"] if p.get("primary"))


def public(s):
    """The parts of a strategy the browser needs."""
    return {k: s[k] for k in ("id", "name", "summary", "markets", "builder", "portfolios", "fallback_note",
                              "signals")} | {"primary": primary_key(s)}
