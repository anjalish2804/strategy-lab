"""Market registry. Everything specific to one market (its stock list, benchmark, data-source symbols,
results-disclosure rules, risk-free rate and caveats) lives here, so the engine and UI stay market-neutral.

To add a market: add an entry to MARKETS with the same keys, then list its id in a strategy's "markets"
(engine/strategies.py), or use "*" there.
"""

_NIFTY50_FALLBACK = [
    ("ADANIENT", "Adani Enterprises", "Metals & Mining"), ("ADANIPORTS", "Adani Ports & SEZ", "Services"),
    ("APOLLOHOSP", "Apollo Hospitals", "Healthcare"), ("ASIANPAINT", "Asian Paints", "Consumer Durables"),
    ("AXISBANK", "Axis Bank", "Financial Services"), ("BAJAJ-AUTO", "Bajaj Auto", "Automobile"),
    ("BAJFINANCE", "Bajaj Finance", "Financial Services"), ("BAJAJFINSV", "Bajaj Finserv", "Financial Services"),
    ("BEL", "Bharat Electronics", "Capital Goods"), ("BHARTIARTL", "Bharti Airtel", "Telecommunication"),
    ("CIPLA", "Cipla", "Healthcare"), ("COALINDIA", "Coal India", "Oil Gas & Fuels"),
    ("DRREDDY", "Dr. Reddy's", "Healthcare"), ("EICHERMOT", "Eicher Motors", "Automobile"),
    ("ETERNAL", "Eternal", "Consumer Services"), ("GRASIM", "Grasim", "Construction Materials"),
    ("HCLTECH", "HCL Tech", "IT"), ("HDFCBANK", "HDFC Bank", "Financial Services"),
    ("HDFCLIFE", "HDFC Life", "Financial Services"), ("HINDALCO", "Hindalco", "Metals & Mining"),
    ("HINDUNILVR", "Hindustan Unilever", "FMCG"), ("ICICIBANK", "ICICI Bank", "Financial Services"),
    ("INDIGO", "InterGlobe Aviation", "Services"), ("INFY", "Infosys", "IT"), ("ITC", "ITC", "FMCG"),
    ("JIOFIN", "Jio Financial", "Financial Services"), ("JSWSTEEL", "JSW Steel", "Metals & Mining"),
    ("KOTAKBANK", "Kotak Mahindra Bank", "Financial Services"), ("LT", "Larsen & Toubro", "Construction"),
    ("M&M", "Mahindra & Mahindra", "Automobile"), ("MARUTI", "Maruti Suzuki", "Automobile"),
    ("MAXHEALTH", "Max Healthcare", "Healthcare"), ("NESTLEIND", "Nestle India", "FMCG"),
    ("NTPC", "NTPC", "Power"), ("ONGC", "ONGC", "Oil Gas & Fuels"), ("POWERGRID", "Power Grid", "Power"),
    ("RELIANCE", "Reliance Industries", "Oil Gas & Fuels"), ("SBILIFE", "SBI Life", "Financial Services"),
    ("SBIN", "State Bank of India", "Financial Services"), ("SHRIRAMFIN", "Shriram Finance", "Financial Services"),
    ("SUNPHARMA", "Sun Pharma", "Healthcare"), ("TATACONSUM", "Tata Consumer", "FMCG"),
    ("TMPV", "Tata Motors PV", "Automobile"), ("TATASTEEL", "Tata Steel", "Metals & Mining"),
    ("TCS", "TCS", "IT"), ("TECHM", "Tech Mahindra", "IT"), ("TITAN", "Titan", "Consumer Durables"),
    ("TRENT", "Trent", "Consumer Services"), ("ULTRACEMCO", "UltraTech Cement", "Construction Materials"),
    ("WIPRO", "Wipro", "IT"),
]

MARKETS = {
    "NIFTY50": {
        "id": "NIFTY50",
        "name": "Nifty 50",
        "description": "India's 50 largest listed companies on the National Stock Exchange.",
        "country": "India",
        "currency": "₹",
        "locale": "en-IN",
        "yahoo_suffix": ".NS",
        "benchmark": {"name": "Nifty 50", "short": "Nifty", "ticker": "^NSEI", "kind": "price index"},
        "constituents": {
            "url": "https://niftyindices.com/IndexConstituent/ind_nifty50list.csv",
            "columns": {"symbol": "Symbol", "name": "Company Name", "industry": "Industry"},
            "strip_suffix": " Ltd.",
            "min_count": 40,
            "source": "niftyindices.com (live constituents list)",
            "fallback": _NIFTY50_FALLBACK,
        },
        # results count as public only after the filing deadline (SEBI LODR)
        "disclosure": {"quarter_lag_days": 45, "year_end_lag_days": 60, "fy_end_month": 3,
                       "rule": "SEBI LODR filing deadlines", "year_end_label": "March"},
        "risk_free": 0.065,
        "risk_free_note": "approx. Indian T-bill yield",
        "financial_industry_words": ["Financial"],
        "caveats": [
            "The stock list is today's Nifty 50, applied to the whole history (survivorship bias: past members that left the index are not included).",
            "Stock returns include dividends (adjusted prices), but the Nifty 50 benchmark is a price index. This slightly favours the portfolios, by about 1–1.5% a year.",
        ],
    },
}


def get(mid):
    return MARKETS[mid]


def public(m):
    """The parts of a market the browser needs."""
    return {k: m[k] for k in ("id", "name", "description", "country", "currency", "locale", "risk_free")} | {"benchmark": m["benchmark"]}
