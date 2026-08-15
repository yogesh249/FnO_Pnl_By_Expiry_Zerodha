# Zerodha FNO P&L by Expiry

Chrome MV3 extension for `https://console.zerodha.com/reports/pnl` that groups
realized F&O P&L by option expiry (weekly/monthly), with a floating button and
summary modal.

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**, select this folder
4. Go to `https://console.zerodha.com/reports/pnl`, pick a date range with F&O
   trades — the **"PnL — N trades"** button appears bottom-right once data loads

## How it works

- `inject.js` is declared as a `"world": "MAIN"` content script (manifest-native,
  not a programmatically injected `<script>` tag — this is what dodges the
  page's CSP). It patches `window.fetch` and `XMLHttpRequest.prototype`
  (`open`/`send`) to watch for responses from `/api/reports/pnl?...` (excluding
  `/heatmap` and `/summary`), and re-broadcasts each response as a
  `zerodha-pnl-data` CustomEvent on `document`.
- `content.js` (isolated world) listens for that event. On the `page=1`
  response it resets state, reads `pagination.total_pages`, and self-fetches
  pages `2..N` with the `x-csrftoken` header set from the `public_token`
  cookie, guarding against double-counting with a `loadedPages` Set.
- Entries are grouped by expiry (parsed from the trading symbol), trades =
  entry count × 2, brokerage = ₹30 × trades, net = realized − brokerage.

## One assumption worth knowing

The exact JSON shape of the `/api/reports/pnl` response (where the entry array
and the `pagination`/`from_date`/`to_date` fields live) wasn't something I
could inspect directly. `content.js` therefore extracts these defensively —
it recursively searches the response for an array whose items look like P&L
entries (have a `tradingsymbol`/`symbol` field plus a `realized_profit` /
`realized_net_amount` / `pnl` field), and separately searches for an object
carrying `total_pages`, `from_date`, `to_date`. This makes it resilient to
however the real payload is actually nested, but if the button ever shows
`0 trades` on a page you know has trades, open DevTools → Network, inspect one
`/api/reports/pnl?...page=1` response, and let me know the shape — the
extraction helpers (`extractEntries`, `findPagination`, `findDateRange` in
`content.js`) may need a one-line adjustment to match it exactly.


[Floating button](screenshot.png)

## Credits & license

Built by **Yogesh Gandhi** ([yogesh249@gmail.com](mailto:yogesh249@gmail.com)).

Free to use and distribute, provided no changes are made.

If you find it useful, tips are welcome (BTC):
`bc1qqky52mh2zxcmu7jcxcgtgaf24ennal4hjrv7rt`
