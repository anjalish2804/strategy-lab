# Strategy Lab

Back testing and forward testing of stock-selection strategies. Markets and strategies are registered in one place each, and the app and UI read everything from there. It currently ships with one market (Nifty 50) and one strategy (Twin Momentum). Python handles the data and models, and the UI is HTML/CSS/vanilla JS. No other languages and no front-end libraries are used.

## Run

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python app.py
```
Open http://127.0.0.1:5000. On first start the server downloads prices and company results for each market, which takes about 30 seconds per market. After that the data is cached in `data/cache/<MARKET>/` (prices for 12 h, results for 7 days).

## Layout
| Path | What |
|---|---|
| `engine/markets.py` | **Market registry**: stock-list source, benchmark, data-source suffix, filing deadlines, risk-free rate, caveats |
| `engine/strategies.py` | **Strategy registry**: implementation module, portfolios it builds, supported markets and UI wording |
| `engine/twin_momentum.py` | Twin Momentum: fundamental score, price trend, portfolios, missing-data report |
| `engine/common.py` | Strategy-neutral month-end calendar, metrics and growth series |
| `engine/config.py` | Engine settings (test years, windows, look-back, group count, top N) |
| `engine/data.py` | Per-market stock list, prices and results from Yahoo Finance, point-in-time quarterly panel |
| `engine/service.py` | Loaded data per market, back test (static snapshot saved at creation), forward test (new month-ends appended and frozen), storage |
| `app.py` | Flask API (`/api/options` lists markets and strategies) |
| `static/` | UI: intro animation, dashboard, new-portfolio builder, portfolio page |
| `data/portfolios/` | Saved portfolios (JSON); each records its market and strategy |

## Adding a market or a strategy
- **Market:** add an entry to `MARKETS` in `engine/markets.py` with the same keys as the existing one. Then add its id to a strategy's `"markets"` list, or set that list to `"*"`. It appears in the New Portfolio dropdown, and its data loads at startup.
- **Strategy:** write a module with the hooks listed at the top of `engine/strategies.py` (`PORTS`, `simulate`, `snapshot`, `initial_picks`, `missing_report`, `lookahead_rules`, `caveats`). Then add an entry to `STRATEGIES`. Results pages, labels and colours all come from that entry. The New Portfolio page has one builder layout so far, `factor_ranking`; a strategy that needs a different layout gets a "no builder page yet" panel until one is written.

## Method notes (Twin Momentum)
- **Fundamental score.** Each of the 7 measures is averaged over the last 1, 2, 4 and 8 quarters. Its signals are the short averages minus the 8-quarter average (improvement) plus the 4-quarter level; EPS uses improvement only, as % growth. Each signal is ranked across stocks (0–1). A measure's score is the average of its signal ranks, and the fundamental score is the average of the measure scores. A company needs at least 3 usable measures to get a score.
- **SHAP explanation.** The score is additive, so the per-measure contributions shown are exact Shapley values against the median company (50). The `shap` library isn't needed.
- **No look-ahead.** A quarter's results count only after the market's filing deadline (Nifty 50: quarter end + 45 days, or 60 days for March and annual statements, per SEBI LODR). Each rebalance is audited, and the audit is shown under Quick checks.
- **Price trend.** Defaults to the 12-month return skipping the latest month (`PRICE_LOOKBACK_MONTHS = 12`). For a 3-year trend, set it to 36; the engine downloads the extra price history automatically.

## Better fundamentals (optional)
Yahoo only has about 5 quarters of quarterly results for Indian stocks, so older quarters are derived from annual statements (annual ÷ 4). To use exact quarterly data, put `data/fundamentals_override/<MARKET>/<SYMBOL>.csv` files with the columns
`quarter_end, announce_date, net_income, operating_income, gross_profit, equity, total_assets, eps, operating_cash_flow, dividends_paid, buybacks, shares_issued, shares_outstanding`
(any subset; `announce_date` is optional). Then press Refresh data.

## Look & fonts
- **Background.** A WebGL particle field: about 150,000 points on a noisy, slowly turning shell in dark burgundy. Moving the cursor pushes and swirls nearby points, and faster movement stirs harder. It is drawn by `static/js/liquidglass.js` on every page and is dimmed slightly behind inner pages. Without WebGL, a plain dark burgundy gradient is shown instead. With "reduce motion" switched on, the field stops turning but still reacts to the cursor.
- **Liquid glass.** Cards, tabs and the menu button refract and blur the particle field. The glass model (refraction, rim, ripple, blur, tint) comes from [liquid-glass-js](https://github.com/dashersw/liquid-glass-js) by Armagan Amcalar (MIT licence). It is adapted to one shared canvas, because browsers cap WebGL contexts at about 16, and it refracts the live field instead of a still html2canvas snapshot. The open phone menu uses CSS glass, because it sits on top of page content and the canvas draws behind it.
- **Type.** One monospace family throughout: uppercase headings, with bracketed section tags such as `[MARKET DATA]`. It uses JetBrains Mono or IBM Plex Mono if installed, else Cascadia Mono (ships with Windows 11), else Consolas. To bundle a font, put its files in `static/fonts/` and add a `url(...)` to the `@font-face` rule at the top of `style.css`.
- **Dashboard.** The dashboard has no top bar. A market-data card (benchmark level per market, plus Refresh) sits with one glass card per page: New Portfolio, Latest Results, My Portfolios and Method. Inner pages keep the top bar so you can move between pages.
