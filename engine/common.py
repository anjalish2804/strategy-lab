"""Strategy-neutral helpers: month-end calendar, performance metrics and growth series."""
import numpy as np
import pandas as pd

BENCH = "bench"   # key of the market benchmark in every result


def month_ends(index_series):
    idx = index_series.index
    s = pd.Series(idx, index=idx)
    return list(s.groupby(idx.to_period("M")).max())


def completed_month_ends(index_series):
    me = month_ends(index_series)
    last_period = index_series.index[-1].to_period("M")
    return [d for d in me if d.to_period("M") < last_period]


def last_on_or_before(dates, target):
    pos = dates.searchsorted(target, side="right") - 1
    return dates[pos] if pos >= 0 else None


def metrics(rets, bench, rf_annual):
    rets, bench = np.asarray(rets, float), np.asarray(bench, float)
    if len(rets) == 0:
        return None
    growth = np.cumprod(1 + rets)
    total = float(growth[-1] - 1)
    bench_total = float(np.prod(1 + bench) - 1)
    curve = np.concatenate([[1.0], growth])
    dd = curve / np.maximum.accumulate(curve) - 1
    rf_m = (1 + rf_annual) ** (1 / 12) - 1
    ex = rets - rf_m
    sd = ex.std(ddof=1) if len(ex) > 1 else np.nan
    sharpe = float(ex.mean() / sd * np.sqrt(12)) if sd and np.isfinite(sd) and sd > 0 else None
    n_years = len(rets) / 12
    return {
        "total_return": total,
        "avg_monthly": float(rets.mean()),
        "cagr": float((1 + total) ** (1 / n_years) - 1) if n_years >= 1 else None,
        "excess_total": total - bench_total,
        "excess_avg_monthly": float((rets - bench).mean()),
        "max_drawdown": float(dd.min()),
        "worst_month": float(rets.min()),
        "best_month": float(rets.max()),
        "sharpe": sharpe,
        "volatility": float(rets.std(ddof=1) * np.sqrt(12)) if len(rets) > 1 else None,
        "hit_rate": float((rets > bench).mean()),
        "months": int(len(rets)),
    }


def summarize(monthly, start_date, ports, rf_annual):
    keys = list(ports) + [BENCH]
    series = {"dates": [start_date] + [m["end"] for m in monthly]}
    for k in keys:
        series[k] = [1.0] + list(np.cumprod([1 + m[k] for m in monthly]))
    full = [m for m in monthly if not m.get("partial")]
    fb = [m[BENCH] for m in full]
    mets = {k: metrics([m[k] for m in full], fb, rf_annual) for k in keys}
    return series, mets
