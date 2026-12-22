# Paca trading terminal

**[Open the app at kachurovskiy.com/paca](https://kachurovskiy.com/paca/)**

A browser-only Alpaca day-trading workspace. TypeScript and Preact compile to one HTML file with bundled scripts, charts, styles, and fonts. Alpaca supplies market data, account information, and order execution.

## Workspace

The chart-first interface takes visual inspiration from TradingView and [DegenView](https://github.com/degenview/degenview): a compact top toolbar, left drawing rail, right watchlist, and collapsible account dock. **Focus charts** hides the sidebar and collapses the dock. **Ctrl+K / Cmd+K** focuses symbol search; **Esc** returns to the cursor. In **Object tree**, click the eye beside a drawing to hide or show it. Hidden drawings stay in the list and keep their visibility after reload. **Hide drawings** temporarily hides the whole layer and preserves individual choices.

- Show one to six independent charts, resize their dividers, or maximize one chart. Double-click a divider to restore equal sizes. Each chart keeps its symbol, timeframe, studies, drawings, and display settings.
- Choose from 15 intervals (1 minute through 1 month) and ten chart types: candles, hollow candles, Heikin Ashi, OHLC bars, line, markers, step line, area, baseline, and columns. Intraday chart times and other timestamps use your browser's local time zone, shown below the chart. Daily, weekly and monthly candles retain their exchange or reporting-period dates. Heikin Ashi prices are synthetic; orders use actual market quotes.
- Add any of the 100 built-in [Wickline](https://github.com/keptaduona/wickline) indicators, ported to strict TypeScript. Search by name or category, edit parameters and plot colors, hide studies, and resize oscillator panes. There is no application cap on studies per chart; practical capacity depends on your browser and the calculations you choose. Volume and VWAP are enabled initially.
- Use the arrow beside a left toolbar icon to open its group. The main button reuses your last choice. Choose from lines, channels, pitchforks, Fibonacci and Gann tools, patterns, forecasts, measurements, shapes, text and icons. Click to set anchors. You can also drag to place two-point tools or draw freehand with the brush and highlighter. Double-click or press Enter to finish a path. For a table, separate cells with commas and rows with `|`.
- Drag up or down on the plot with the cursor to pan prices on regular and log charts. A vertical drag releases **Auto scale**. Double-click the price axis or right-click it and select **Reset price scale** to fit prices again. A horizontal drag keeps automatic scaling active if it was on.
- **Bars pattern** copies the candles between your first two clicks. The third click places the first open. Drag the copied bars to reposition them, or drag either source anchor to change the selection. Log charts preserve percentage moves. Regular charts preserve dollar moves.
- Hovering over a projection or dragging a pattern into future space shows a date on the time axis. Scheduled projection dates use the chart calendar. Beyond the known timeline, **Est.** marks approximate times. Daily estimates skip weekends but can include holidays. Intraday estimates count elapsed intervals, including market closures.
- **Shift+click** the start and end points or **Shift+drag** to measure a move. The temporary ruler shows signed price and percentage changes, bars and elapsed days, hours and minutes. Weekends count toward elapsed time. Click again or press **Esc** to clear it. Use **Measure** on the left toolbar to save a measurement.
- Use the cursor to move a drawing or drag an anchor. **Ctrl+Z** or **Cmd+Z** undoes a drawing edit on the active chart and symbol. Add **Shift** to redo, or press **Ctrl+Y**. Undo covers adding, moving, recoloring, hiding, showing, erasing and clearing drawings. It leaves orders alone. Drawing history lasts until reload or a change to drawing sync.
- Enable **Stay in drawing mode** for repeated placements. **Magnet** snaps to OHLC prices. When switching from daily to hourly, a trend line anchored near a daily high or low follows the corresponding hourly wick. Other daily stock anchors start at the regular session open unless snapped to the close. Switching back restores the original candle and price. The toolbar also lets you lock drawings, hide chart layers, clear drawings or indicators and zoom into a selected region. **Sync drawings in layout** combines drawings by symbol across panes. Turning sync off leaves each pane with its own copy.
- Right-click the chart to reset the view, copy a price, start a price alert, place a line, manage studies or save a PNG. Right-click an existing drawing to edit or remove it. Right-click a price axis for automatic scaling, inversion and scale modes. Right-click the time axis to zoom, fit history or change time and grid visibility. Press Escape to close a menu.
- Draw a **Long position** or **Short position** from the entry to set an initial 1:1 risk/reward ratio. Drag the entry, stop, or target tag separately. Drag a square to change the time span, or the shaded area to move the whole drawing. Click the drawing for precise prices. In **Risk / reward**, enter `2` for 1:2 to set the target at twice the stop distance. Press **Apply** or Enter to save, or Esc to discard typed changes.
- Forecasts and risk drawings are visual annotations. Fixed-range and anchored volume profiles estimate volume at price by spreading each candle’s volume uniformly across its high-low range.
- Zoom or pan any chart to move all charts together. **Sync → View range** is on by default, including existing saved workspaces; turn it off for independent views. The shared time window follows actual timestamps across different symbols, intervals, and history lengths. Latest also moves all linked views back to current data. Price scales remain independent for each symbol. Link symbols, timeframes, and crosshairs separately; use linear, logarithmic, percentage or indexed scales; compare another ticker; export the chart with its studies and drawings as PNG.
- Replay loaded candles with a scrubber, step controls, and playback speeds. Quick trading is disabled for the active chart while it is in replay. Replay is a chart inspection tool, with no simulated fills or backtest results.
- Choose **Implied moves** in the top toolbar to show daily, weekly, monthly, quarterly, or all option-implied ranges for a stock or ETF. Each chart saves its own choice; the default is Off. Colored dashed lines show rolling ±1σ estimates around the latest fetched underlying price, and the legend opens the dollar ranges, IV, strike, expiry and quote times. Ranges appear only when the latest candle is visible and pause during replay.
- Maintain a watchlist and price-crossing alerts without an application count limit. Drawings and studies are also saved without truncation. Add multiple symbols separated by commas or spaces, filter the watchlist, and sort by symbol, last price, or percentage change. Large lists render only nearby rows and fetch snapshots in batches; Alpaca subscription and rate limits still apply. Alerts appear in the workspace and optionally as desktop notifications while the terminal is open and receiving prices. They do not execute orders or run after the page is closed.

The workspace, including all six chart configurations and saved alerts, is encrypted and restored after unlocking. The Ext checkbox controls chart visibility of extended-session bars; extended-hours order eligibility is a separate trading setting.

Implied moves use [Alpaca OPRA option snapshots](https://docs.alpaca.markets/us/reference/optionchain) and require options data access. For each horizon, Paca averages call and put annualized IV at the same nearest available strike (within 10% of spot), using the first available expiry on or after the horizon, up to 35 days later. The estimate is `price × IV × sqrt(calendar days / 365)`, with 1, 7, 30 and 90 days respectively; negative lower bounds are clipped at zero. These are rolling estimates, not fixed session-open bands or price targets. Inputs refresh every minute while enabled. Quotes may come from the previous session; inputs older than seven days are excluded. Missing IV or denied access is shown as unavailable, without substituting historical volatility. Crypto, indices and public economic series are unsupported.

Alpaca SIP access is required for real-time daytime stock data. Overnight stock sessions use BOATS quotes, trades, and intraday history. Charts initially load up to 10,000 actual bars. Pan or zoom toward the oldest candle and pause briefly to load another batch automatically. You can also click **Earlier** in the chart footer. **All** fits the loaded candles and **Latest** returns to the live edge. Loading older candles keeps your view in place. There is no application cap on accumulated bars, and live candles retain the oldest loaded data.

When several bars share a pixel, Paca groups them for drawing. Zoom in to see individual bars again. Indicators, hover values and drawings still use the full history. Available depth depends on Alpaca data access and browser capacity. Streamed trades update intraday prices between history refreshes; volume comes from reported bars. Missing bars remain missing. Duplicate history requests from multiple panes are shared, and a canceled pane cannot cancel another pane's history request. See the [Alpaca bar API](https://docs.alpaca.markets/us/reference/stockbars).

### Index, forex and economic charts

Use symbol search, Add ticker or Compare. These chart-only symbols have no stock order ticket or trading hotkeys. For a daily or monthly comparison, Paca automatically uses a common interval and matches values by calendar period. Removing the comparison restores your original interval unless you changed it.

| Symbols | Data and source |
| --- | --- |
| `DXY` | Daily dollar index **estimate** calculated from six ECB currency fixings with [ICE's published basket weights](https://www.ice.com/publicdocs/futures_us/ICE_Dollar_Index_FAQ.pdf). It can differ from the official ICE level. |
| `EUR/USD`, `USD/JPY`, `GBP/USD` | ECB reference rates via [Frankfurter](https://frankfurter.dev/). Compact spellings such as `EURUSD` also work. |
| `US02Y` (or `US2Y`), `US10Y`, `US30Y` | Daily US Treasury constant maturity yields, in percent, via the [Office of Financial Research](https://www.financialresearch.gov/short-term-funding-monitor/api-specs/api-use/). |
| `FEDFUNDS` | Daily effective federal funds rate from the New York Fed via OFR. |
| `CPI` | Monthly US all-items CPI-U level, seasonally adjusted, from [BLS](https://data.bls.gov/timeseries/CUSR0000SA0). The base is 1982–84 = 100. |
| `M2` | Monthly US money supply in billions of dollars, seasonally adjusted, from the [Federal Reserve via DBnomics](https://db.nomics.world/FED/H6_H6_M2/M2.M). If unavailable, open M2 and use the sidebar to download and import the [FRED M2SL CSV](https://fred.stlouisfed.org/series/M2SL). |
| `SPX`, `NDX`, `VIX`, `XSP`, `DJX` | [Alpaca index bars](https://docs.alpaca.markets/us/docs/historical-index-data), polled every 30 seconds. Each index requires its own data entitlement. |

Paca displays published observations as a line. Each weekly or monthly point uses the last available observation for that period. Dates represent the observation period. Releases may arrive later and include revisions. The watchlist shows the relative change since the preceding observation. Projection is unavailable for these public series.

Data loads at runtime. The public requests omit credentials and referrers. Paca stores observations and imported M2 data in the encrypted browser cache and replaces older releases on refresh. Daily series refresh hourly and monthly series every 12 hours. No downloaded observations belong in the repository or the standalone HTML. Use synthetic values in tests.

### Crypto charts

Enter a pair such as **ETH/USD**, **SOL/USD** or **BTC/USD** in symbol search, Add ticker or Compare. Type the first letters of a coin to see active pairs from [Alpaca's asset list](https://docs.alpaca.markets/us/reference/get-v2-assets-1). **ETHUSD** and **ETH/USD** open the same chart and share one watchlist entry. Paca recognizes USD, USDC, USDT and BTC as quote currencies. Available combinations and history depend on [Alpaca's crypto coverage](https://docs.alpaca.markets/us/docs/crypto-trading).

Bare symbols such as **BTC** and **ETH** still select US securities. If Alpaca lists a matching dollar pair, click the shortcut on the chart (for example **View ETH/USD**) to switch to spot crypto. Use the slash for single-letter crypto bases to avoid collisions with equity symbols like **GBTC**.

Paca uses [Alpaca US crypto bars](https://docs.alpaca.markets/us/reference/cryptobars-1), [snapshots](https://docs.alpaca.markets/us/reference/cryptosnapshots-1), and one [live trade stream](https://docs.alpaca.markets/us/docs/real-time-crypto-pricing-data) shared by watched pairs. The chart runs 24/7 through weekends and holidays, with UTC daily boundaries and local intraday times. The stock **Ext** setting has no effect on crypto pairs. When the live stream is unavailable, Paca checks for snapshots every 15 seconds. The chart supports indicators, drawings, alerts, replay and projections. Stock order controls and hotkeys are disabled for crypto pairs.

### Candle cache

Paca saves broker candles, including **Earlier** pages, in encrypted IndexedDB in this browser. Each account, environment, symbol, feed and interval has separate history. When reopening a chart, Paca displays saved bars while it fetches newer data, overlapping the two most recent bars. The chart refreshes every 30 seconds. A periodic check samples the oldest candle, and signs of a split adjustment trigger a fresh download of the loaded range. Older corrections outside those checks may require a manual refresh.

Right-click the chart and choose **Clear candle cache for SPY** (or the current symbol). This clears that symbol across all intervals and feeds for the connected account. Open charts immediately download a fresh initial window. Other symbols, drawings, trade history and orders stay intact. If a refresh fails, the chart labels the saved data. If browser storage fills up, charts can still load for the current session.

## Price projections

Select a chart and turn on **Projection** in the top toolbar. **Auto (max)** tries **6 months**, **3 months**, **1 month**, then **5 days**, using the longest supported horizon with at least three separate pattern matches. The chart label shows the chosen horizon. Pick a fixed horizon to keep it even when the data changes. Each pane remembers its setting and starts with projections off.

The dotted divider marks the latest real candle. Hover over the purple section for the date, projected price and range, or click the projection label for the horizon, sample dates and final estimates.

- Crypto projections use 5, 30, 91 or 183 calendar days for daily steps. Historical comparisons use the same seven-day calendar.
- On intraday stock charts, Paca projects one close per trading day. Each projected day takes the same horizontal space as a typical recent session at the selected interval, including extended hours when **Ext** is on. Paca uses the median bar count of up to 15 completed sessions or estimates session hours when history is short. For example, 126 days at 16 hourly bars per day span 2,016 hourly slots. Hover to see the slot time on the axis and that day's projection in the header.
- Opening an intraday projection fits a comparable span of loaded history beside it. Closing it restores the prior zoom and margin if you left the view unchanged.
- Paca loads daily history for that ticker on demand and uses the latest displayed close for the partial day. Daily charts use their own candles. Daily stock projections span 5, 21, 63 or 126 trading sessions. Dates use the [Alpaca trading calendar](https://docs.alpaca.markets/us/reference/legacycalendar) when available. Estimated dates skip weekends and may include holidays.
- Weekly charts extend by 1, 4, 13 or 26 weekly bars. Monthly charts offer 1, 3 or 6 monthly bars. Dates identify the start of each projected bar.
- The model compares the last 20 close-to-close moves with historical patterns at scales from 1 to 20 bars. It normalizes log price changes by the root mean square of each pattern’s one-bar moves and penalizes differences in volatility. It ranks patterns before examining subsequent returns and requires at least three separate examples, using up to twelve. Each example and its full outcome window finish before the current pattern and do not overlap any other selected example.
- **Adjust for volatility** starts on. Click the projection label to change it for this ticker and pane. Paca measures volatility at each forecast start using the root mean square (RMS) of the last 20 close-to-close log returns. It scales each subsequent move in a matched example by the ratio of that starting volatility to the RMS of the 20 returns immediately before the move. The multiplier stays between ⅓ and 3. If the preceding RMS is zero, the move stays unchanged. Turning the adjustment off restores the original historical percentage changes. The live forecast, past comparisons and Skill use the same setting.
- Paca compounds the moves in each example from the starting close. The dashed line shows the median of the resulting prices and can look smoother than any individual path. The shaded band spans the 25th to 75th percentiles at each step. These are descriptive scenarios. Match quality can vary, and the band gives no probability of a future price landing inside it.

**Past** lists forecasts starting 6, 12, 18 and more calendar months before the latest trading date. Each uses the last available candle on or before that date. Auto selects the horizon independently at each start, using only prices known then. Starts with too little history or too few matches are skipped. The automatic comparisons exclude the latest, potentially unfinished candle. An asterisk marks a partial horizon.

Past forecasts are hidden on the chart by default. Use the eye beside **Past** to show or hide them. Each chart remembers your choice per ticker. The live projection, comparison list and Skill score stay available. With past forecasts visible, Auto makes room for the two most recent comparisons on daily, weekly and monthly charts. Choose a row in **Past** to compare the purple median and range with actual closes in blue. **Show on chart** focuses the selected start. When the intraday chart does not reach that far back, the panel uses daily closes for those older examples.

To compare a forecast with actual prices, right-click a past candle and select **Project from here**, or use **Pick candle** in the Projection legend. Only data through the selected close goes into the pattern search. The purple forecast overlays the real candles. The blue dot marks the last observed close in the selected horizon. Intraday comparisons use the last visible close of each subsequent trading day. The newest bar can still change.

Click the projection label for the projected and actual returns, the number of closes inside the shaded band, and the mean absolute difference between projected and actual returns in percentage points. Only observed steps count. Use the arrows in the details to move the start one candle at a time. **From latest** returns to the live projection. The historical start stays local to the pane and resets on reload or when changing symbols or intervals.

Click **Skill** for a historical check of the selected ticker and horizon. A score of **+20%** means the projected median cut average absolute return error by 20% compared with predicting an unchanged price. **−20%** means the average error was 20% higher. Both errors are measured in percentage points at the end of each forecast.

- Paca works backward from the candle before the selected start and tests up to 100 non-overlapping periods. Each forecast uses only the history available through its own start. Intraday charts test completed daily closes, so results can differ from forecasts made during the day.
- The panel shows the date range, number of forecasts, direction accuracy excluding flat predictions or outcomes, and the share of final closes inside the projected middle 50%. Periods without a forecast are skipped for both methods.
- Fewer than 20 forecasts get a small-sample warning. The score is withheld below five forecasts or when no-change error is zero. Loading earlier history can change the results.

The live projection updates as the last candle changes, appears in PNG exports and pauses during replay. Projected prices never enter the candle history, indicators, alerts, trade setup or order ticket.

## Quick trading

In **Trade**, open **Setup** and choose **Long** or **Short**. The panel follows the active pane’s symbol, timeframe and extended-hours filter. Your direction stays selected until you change it or close Setup. The panel starts closed each session. **Equity risk** defaults to 1% and is saved with the encrypted workspace. This is a risk budget for a new position. For example, 1% of $10,000 is $100. With a $3 gap between the entry and stop, the budget allows 33 whole shares and $99 of estimated risk before costs.

Paca uses up to 200 recent underlying candles, including the latest candle as it changes. The 9-period and 21-period exponential moving averages (EMAs) show the trend for context. You can choose either direction regardless of the trend. Sizing a short requires short selling to be enabled. The stop goes beyond the five-bar low or high and at least 1.5 times the 14-period [average true range](https://www.fidelity.com/learning-center/trading-investing/technical-analysis/technical-indicator-guide/atr) from entry. Share count is rounded down and capped by available buying power after reservations, Alpaca’s short-sale allowance and the 100,000-share ticket limit.

The active chart plots the suggested entry in blue and the stop in red, with the risk area shaded beside the latest candle. The labels show the direction, share count, prices and estimated risk. The plot follows the current suggestion even after you fill a ticket. It stays visible in focus mode and PNG exports. **Hide options → Hide trade setup** hides both the live levels and historical examples independently of positions and orders.

**Your history** opens automatically in Setup. On the regular stock ticket, expand **History** below the quote. Compare wins and median P/L before fees for the ticker, the current New York entry window across tickers, and all closed trades. Choosing Long or Short narrows the ticker row to that direction. **Entry traits & prediction check** shows each matching group separately and how much the property helped or hurt past win predictions. The scores apply to the entire property. They do not predict the outcome of this order or change its size.

Use **Load history** for the first import. Paca opens the account’s saved fills locally on later visits. After a complete import, the ticket checks for new fills when the order list reports a more recent fill. Use **Refresh** to check manually. Entry order, repeat status and the previous result use only saved fills. The clock assumes an entry now, even for a draft or limit order. Replay hides this comparison.

**Similar setups** searches the loaded candles of the active chart. Select a numbered result to zoom to the signal, then use **Latest** to return. The shaded interval starts on the signal bar. The line connects the simulated entry (open circle) and exit (solid dot). Percentages are signed returns for your selected direction before costs. These examples are hypothetical and separate from account history.

- The search needs at least 52 candles. It compares the latest 21 bars, including the changing live bar, with earlier 21-bar windows. It checks 1, 3, 5, 10 and 20-bar moves, the latest candle body and distances to the five-bar high and low, all in units of each window’s mean true range. It rejects differences above one range, a root-mean-square difference above half a range or relative volatility differing by more than a factor of 1.5.
- The closest five qualifying examples have separate 21-bar patterns and 10-bar outcome windows. Each outcome ends before the current pattern. The search ranks examples before evaluating outcomes. Load **Earlier** to extend the search.
- Simulations enter at the following open with a stop calculated from that entry and candles through the signal. They exit at the first stop touch, at the open if a bar gaps through the stop, or at the tenth bar’s close. They omit spread, slippage and fees. They use the chart’s session filter and assume fills at the modeled prices.

**Fill ticket** copies shares, entry limit and stop into an editable ticket. It uses a fresh ask for a long or bid for a short when the chart is current. Outside regular hours you can prepare this ticket even over the weekend. If live prices or current candles are missing outside regular hours, the draft uses the last chart close. A ticket with an attached stop can only be submitted during regular hours. Nothing is submitted or queued automatically. Review the ticket before submitting. Market updates change the suggestion while the copied prices stay fixed. Changing the active chart, symbol, timeframe, extended-hours filter, direction or risk setting clears the copied setup. Closing Setup removes its chart annotations and leaves the ticket editable. Replay disables analysis. During regular hours, stale quotes or candles allow a preview only. Gaps, slippage and costs can make losses exceed the budget. See [Alpaca order and stop behavior](https://docs.alpaca.markets/us/docs/orders-at-alpaca).

During premarket, after-hours or overnight trading with current market data, **Fill extended limit without stop** prepares an extended-hours limit ticket. The setup uses extended-hours buying power and the displayed stop only for sizing. No stop will be sent with this order. Review the ticket and explicitly choose **Buy / Long** or **Sell / Short** to submit.

Select a chart or watchlist symbol, set Shares (or use the 1/10/100/500 presets), then click **Buy / Long** or **Sell / Short**. Orders submit directly. Choose Market or Limit, Day or GTC. A blank limit uses the current ask for a buy or bid for a sell and requires a fresh quote. An entered limit price without an attached stop can be submitted even when that symbol's quote is stale or missing. Extended hours requires a limit order and an eligible session; overnight orders also require an eligible asset.

During regular market hours, enable **Attach stop loss** and enter the stop price before opening a long or short. The entry and stop are submitted together as one Alpaca OTO (`order_class: "oto"`) request with `stop_loss.stop_price`. A long receives a sell stop; a short receives a buy stop. The stop must be at least $0.01 below/above both the current market price and, for limit entries, the entry limit. Whole shares are required. The entry and stop share the selected Day/GTC duration, and neither is extended-hours eligible. Alpaca activates the stop only after the entry fills completely; partial entry fills are not yet protected by it. Stops appear in Orders and on the chart and survive disconnect/reload according to their duration. Cancel and reconcile an existing stop before manually closing its position. The option never attaches a new stop to a closing order, and an invalid, rejected, or unconfirmed stop never causes an automatic unprotected entry. See [Alpaca OTO orders](https://docs.alpaca.markets/us/docs/orders-at-alpaca#oto-orders).

Open positions have **Close 25%**, **50%**, and **Close 100%** actions. The positions table offers Close for a long or Cover for a short. A cover submits a buy; a long exit submits a sell. Partial closes round down to whole shares; the full fractional remainder may be closed using Day duration. Close an opposite position before opening a new direction. Existing working orders for that symbol must be canceled and reconciled before another trade. Closing does not silently cancel protective orders.

Live accounts require **Enable live trading** once per connection; it resets on reconnect/reload. Optional keyboard shortcuts are **Alt+L** (long), **Alt+S** (short), and **Alt+X** (close the selected position). They are off initially and ignored while editing inputs or dialogs. Order quantity, order type, duration, and extended-hours choices apply to these actions too.

The execution queue validates fresh account data, an authenticated real-time feed, trading sessions, inventory, price increments, buying power, and short availability. Market orders and stop validation also require a fresh trade price, including when adding shares beside an existing protective stop. Shorts require a short-enabled account and a shortable, easy-to-borrow asset. One connected tab owns an account within the browser origin. Commands are durably journaled before broker submission. Repeated clicks cannot submit the same in-flight action twice, and an uncertain response is never automatically retried. Use **Reconcile** to resolve broker state. The Orders tab shows working orders and cancellation status. Broker rules remain authoritative: [orders](https://docs.alpaca.markets/us/docs/orders-at-alpaca) and [short selling](https://docs.alpaca.markets/us/docs/margin-and-short-selling).

An uncertain command blocks new entries and trades in its symbol; confirmed positions in other symbols can still be closed after the usual fresh inventory and working-order checks. Missing submissions appear in the positions/orders dock after reload too. If a submission never reached Alpaca, use **Review missing order** only after confirming with Alpaca that the exact client order ID was never accepted. Wait at least one minute, acknowledge that confirmation, and enter the client order ID. Paca checks fresh account data and the exact broker lookup before recording your review and releasing the block and reservation. A 404 alone never releases a block. The encrypted journal is retained, no order is resent, and a late order or failed subsequent lookup restores broker reconciliation or uncertainty. Known broker orders and pending cancellations cannot be cleared this way.

Reviewed absences are checked against each refreshed account order list. Additional background lookups rotate through that history at most four times per minute, with at least a minute between checks of the same record. New submissions recheck every reviewed absence before proceeding.

Stream prices use Alpaca's [trade-condition rules](https://docs.alpaca.markets/us/docs/market-data-faq#how-are-bars-aggregated) for minute open/close prices. Odd lots, prior-reference trades, and other excluded prints cannot update the displayed price, live candle, or execution freshness. Conditions are interpreted by tape, with the strictest condition taking precedence. Unknown or incomplete metadata is ignored; BOATS accepts unflagged overnight-tape trades separately.

## Existing accounts and removed features

Robots and Scanner, including their research, subscriptions, and execution loops, have been removed. Existing broker positions and orders remain at Alpaca and appear in the positions/orders views. No legacy robot is resumed or supervised. Previously stored encrypted robot/research records are left untouched and are no longer loaded by the runtime. Existing manual command journals continue reconciling, including previously attached stop orders.

This rebuild focuses on Alpaca day trading. Wickline's international feeds, news, options chains, community scripts, and strategy backtesting are not included.

## Performance and history

Performance charts show equity or cumulative P/L excluding deposits, withdrawals, cash journals, and ACAT cash transfers. Dividends, interest, and fees remain in performance. The 1D, 1W, 1M, and all-time views retain actual observations; incomplete cash-transfer data is reported as unavailable.

**History** charts win rate by day, week, month, quarter, or year. The initial grouping is daily for up to 31 active days, weekly for up to 26 active weeks, and monthly for longer histories. Weeks start on Monday in your local time zone. Only periods with matched exits appear. Hover, tap, or focus the chart and use the arrow keys to inspect a period. Use **Compare with** to plot realized P/L, closed trades, average trade, or profit factor alongside win rate. Switching views uses the imported fills.

When you first open **History**, Paca imports fills from oldest to newest. It encrypts each page in this browser, keeping paper and live accounts separate. The status shows the total saved, latest fill, new fills and pages this run, and elapsed time. The broker supplies no total page count. Charts preview partial results during a long import. **Show more trades** expands the table in batches of 100 without limiting statistics or exports.

Use **Pause import** and **Resume import** to stop and continue. If you close Paca or a request fails, the next visit to History resumes after the last saved fill. **Refresh history** uses the same [Alpaca activity cursor](https://docs.alpaca.markets/us/docs/account-activities) to check for newer fills while keeping saved results visible. It does not revisit corrections to older fills. A different browser or cleared site storage requires a fresh import.

In **Ticker results**, set **Minimum trades** to 4 to hide symbols with only one to three trades. The filter counts open and closed trades together. **Show all** clears it. This filter leaves the charts, other tables and exports unchanged.

**Trade analysis** appears above **Trades** after a complete import. It uses all fully closed trades, including rows beyond the first 100. Choose a property to compare win rates, median and total P/L, and the best and worst trades in each group. Click a group to filter the Trades table. Click the value in **Trade traits** to see all 12 characteristics for a closed trade. These calculations run locally when imported fills change and make no extra broker requests.

The analysis uses New York calendar dates. Compare the latest 100 closes, trades closed before a date, or trades opened on or after it. Excluding the best exit day removes the most profitable day in that sample, assigning each trade's full result to its final close. Entry order counts prior entries across tickers, including open positions. Previous exit uses the net outcome of the last completed minute with final exits. Those historical labels stay fixed when filtering.

**Prediction check** compares eight entry properties against the overall win rate using only trades that closed before each entry date in the selected sample. It starts after 20 earlier closes and displays results after at least 10 tested trades on two or more dates. A positive score means the property reduced mean squared probability error relative to that baseline. Early and late divide the tested entry dates in half. Entry amount, average entry, total shares and holding time can depend on later fills, so they are descriptive only. Small groups, related exits and patterns chosen after looking at the results can overstate predictive power.

A win is a fully closed trade with positive P/L before fees. Win rate includes breakeven trades in the denominator. The overall rate uses all closed trades. A gap means there were no closed trades that period. Realized P/L counts each partial exit on its own date. Win rate, average trade, and profit factor use the entire trade on its final exit date. Profit factor is gross gains divided by absolute gross losses and is unavailable without losing trades.

Trade history combines partial fills and matches entries/exits FIFO. Complete imports reconstruct both long trades and short covers, including realized P/L before fees. Incomplete imports and unmatched fills remain explicit; incomplete imports retain the conservative matched-long-only reconstruction. JSON exports are available from history and performance.

The footer's API activity view shows actual Trading API and Market Data API HTTP attempts over the past 60 seconds, with endpoint totals, retries, statuses, and failures. It excludes WebSocket messages and never records credentials or request bodies.

## Password protection

Create a password of at least 12 characters. A successful password entry unlocks this browser profile for 14 hours, including reloads, new tabs, and reopening the browser. Reopening never extends that deadline. The app locks when the window expires and requires the password again. Disconnect keeps the page disconnected until reconnect/reload; Forget saved keys removes saved credentials.

Credentials, watchlists, chart workspace, cached candles, trade history, and execution records are encrypted using Web Crypto AES-256-GCM with fresh random nonces, PBKDF2-HMAC-SHA-256 with 600,000 iterations and a random 256-bit salt, and a separate key for opaque database lookup tokens. Record identity and indexes are authenticated with their ciphertext. Passwords are never persisted or sent to a server. To remember the unlock, non-extractable CryptoKeys are stored in IndexedDB with a fixed expiration; expired sessions are rejected and removed when the app opens again. Anyone using this browser profile can access the workspace during the unlock window. If session storage is unavailable, password entry still works and the app explains that reopening may require it again. HTTPS (or localhost), Web Crypto, Web Locks, local storage, and IndexedDB are required.

Lock app immediately revokes the remembered unlock across tabs, clears its saved keys, and disconnects and reloads open workspaces to discard decrypted state. New broker writes are also checked against the unlock deadline; an already-sent order is still journaled before disconnect finishes. Broker orders and positions remain at Alpaca. There is no password recovery. Wrong passwords or damaged records never trigger an automatic reset. Exported JSON and PNG files are readable, unencrypted files. Earlier plaintext storage is not loaded or migrated; clearing browser storage does not cancel broker orders or close positions.

The app refuses to mount its password screen or trading UI inside any frame, including when served as standalone HTML. Development and preview servers also send `Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'` and `X-Frame-Options: DENY`. The build includes `_headers` for static hosts that support that format. GitHub Pages does not apply this file; its build is protected by the application guard. On other hosting, configure the same HTTP headers at the server or proxy. `frame-ancestors` cannot be supplied through an HTML meta tag. Trading shortcuts are disabled whenever a dialog is mounted, including when focus remains outside it.

## Run and build

Requires Node.js 22 or newer and npm.

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173`.

```sh
npm test          # Unit tests with synthetic data; no credentials
npm run typecheck # Check application, test and config types without writing files
npm run build     # Type-check and generate docs/index.html
npm run preview  # Preview the production build
npx playwright install --with-deps chromium
npm run test:e2e  # Broker HTTP/WebSockets intercepted; no real orders
```

Commit the regenerated `docs/index.html` after changes and retain `docs/.nojekyll`. CI rebuilds and rejects distribution drift. `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` may select a local Chromium; otherwise Playwright uses its matching browser revision.

## Development

`app/session.ts` composes and disposes services. `broker/` owns credentials and protocol. `market/` owns facts, subscriptions, and candle caching. `charting/` owns the indicator math, workspace contracts, and chart primitives. `trading/` alone owns commands, broker mutations, reconciliation, and execution storage. `portfolio/` projects account facts. `ui/` contains Preact views and interactions.

Pass read-only facades to features. Route broker mutations through `trading/executor.ts`, commit pending intent before sending, and await storage completion. Keep numerical helpers independent of ambient time and browser APIs. Architecture checks cover import boundaries, cycles, mutation call sites, and kernel purity. Unit tests belong beside source modules; browser tests belong in `e2e/`.

Paca is [MIT licensed](LICENSE). The Wickline port is pinned and attributed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md); TradingView Lightweight Charts uses Apache 2.0. Both license texts are also bundled into the app's Licenses dialog, including the standalone HTML distribution.
