"""Central engine settings. Market-specific values (benchmark, filing lags, risk-free rate) live in
engine/markets.py; strategy wording lives in engine/strategies.py."""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
CACHE_DIR = os.path.join(DATA_DIR, "cache")
OVERRIDE_DIR = os.path.join(DATA_DIR, "fundamentals_override")
PORTFOLIO_DIR = os.path.join(DATA_DIR, "portfolios")

TEST_YEARS = 3                    # back-test window, rebalanced at each month end
PRICE_LOOKBACK_MONTHS = 12        # price trend = return over this many months ...
PRICE_SKIP_MONTHS = 1             # ... leaving out the most recent month
FUNDAMENTAL_HISTORY_YEARS = 2     # company results used before the test period
QUARTER_WINDOWS = (1, 2, 4, 8)    # averaging windows for each profit measure
MIN_MEASURES = 3                  # a company needs this many usable measures to get a fundamental score
N_GROUPS = 5                      # rank groups (quintiles)
TOP_N = 10                        # stocks held by the single-signal portfolios

PRICE_MAX_AGE_HOURS = 12
FUNDAMENTAL_MAX_AGE_HOURS = 24 * 7
UNIVERSE_MAX_AGE_HOURS = 24 * 7

MEASURES = [
    {"key": "roe",    "name": "Return on equity",        "short": "ROE",      "formula": "Net profit ÷ shareholders' equity"},
    {"key": "roa",    "name": "Return on assets",        "short": "ROA",      "formula": "Net profit ÷ total assets"},
    {"key": "eps",    "name": "Earnings per share",      "short": "EPS",      "formula": "Net profit ÷ shares (scored on growth vs its own 8-qtr average)"},
    {"key": "opbe",   "name": "Operating profitability", "short": "OP/BE",    "formula": "Operating profit ÷ shareholders' equity"},
    {"key": "cbopa",  "name": "Cash-based op. profit",   "short": "CbOP/A",   "formula": "Operating cash flow ÷ total assets"},
    {"key": "gpa",    "name": "Gross profitability",     "short": "GP/A",     "formula": "Gross profit ÷ total assets"},
    {"key": "payout", "name": "Net payout yield",        "short": "Payout",   "formula": "(Dividends + buybacks − new shares) ÷ market value"},
]
MEASURE_KEYS = [m["key"] for m in MEASURES]

for d in (DATA_DIR, CACHE_DIR, OVERRIDE_DIR, PORTFOLIO_DIR):
    os.makedirs(d, exist_ok=True)
