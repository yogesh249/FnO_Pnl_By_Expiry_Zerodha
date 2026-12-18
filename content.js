// Runs in the isolated world at document_end.
(function () {
  var PARENT_SUMMARY_SELECTOR =
    '#app > div.wrapper > div > div > div:nth-child(3) > div.section.pnl-summary-section.hide-on-mobile > div';
  var STORAGE_KEY = 'zpnl_brokerage_per_trade';

  var state = {
    pagesData: new Map(),   // pageNum -> entries[]
    loadedPages: new Set(), // pageNums already stored (dedupe)
    totalPages: 1,
    fromDate: null,
    toDate: null,
    baseUrl: null,
    brokeragePerTrade: loadBrokerage()
  };

  var floatingBtn = null;
  var modalEl = null;

  function loadBrokerage() {
    try {
      var v = parseFloat(localStorage.getItem(STORAGE_KEY));
      if (isFinite(v) && v >= 0) return v;
    } catch (e) { /* ignore */ }
    return 30;
  }

  function saveBrokerage(v) {
    try { localStorage.setItem(STORAGE_KEY, String(v)); } catch (e) { /* ignore */ }
  }

  document.addEventListener('zerodha-pnl-data', function (e) {
    var detail = e.detail || {};
    if (!detail.url || !detail.data) return;
    handlePnLResponse(detail.url, detail.data);
  });

  function getPageNumber(url) {
    try {
      var u = new URL(url, location.origin);
      var p = u.searchParams.get('page');
      return p ? parseInt(p, 10) : 1;
    } catch (e) {
      return 1;
    }
  }

  function handlePnLResponse(url, data) {
    var pageNum = getPageNumber(url);

    if (pageNum === 1) {
      // Fresh load (e.g. date range changed) — reset everything.
      state.pagesData.clear();
      state.loadedPages.clear();
      state.baseUrl = url;

      var pagination = findPagination(data);
      state.totalPages = pagination && pagination.total_pages ? pagination.total_pages : 1;

      var range = findDateRange(data);
      state.fromDate = range.from_date;
      state.toDate = range.to_date;
    }

    if (state.loadedPages.has(pageNum)) return; // already counted this page
    state.loadedPages.add(pageNum);
    state.pagesData.set(pageNum, extractEntries(data));

    updateUI();

    if (pageNum === 1 && state.totalPages > 1) {
      fetchRemainingPages();
    }
  }

  function fetchRemainingPages() {
    var token = getCookie('public_token');
    var base = state.baseUrl;
    var startedForBase = base;

    function next(pg) {
      if (base !== startedForBase) return; // a newer page=1 event superseded this run
      if (pg > state.totalPages) return;
      if (state.loadedPages.has(pg)) {
        next(pg + 1);
        return;
      }
      var u;
      try {
        u = new URL(base, location.origin);
      } catch (e) {
        return;
      }
      u.searchParams.set('page', String(pg));

      fetch(u.toString(), {
        method: 'GET',
        credentials: 'include',
        headers: token ? { 'x-csrftoken': token } : {}
      })
        .then(function (res) {
          return res.json();
        })
        .then(function (json) {
          if (base !== state.baseUrl) return; // superseded
          if (state.loadedPages.has(pg)) return;
          state.loadedPages.add(pg);
          state.pagesData.set(pg, extractEntries(json));
          updateUI();
        })
        .catch(function (err) {
          console.error('[zpnl] failed to fetch page', pg, err);
        })
        .finally(function () {
          next(pg + 1);
        });
    }

    next(2);
  }

  function getCookie(name) {
    var match = document.cookie.split('; ').find(function (row) {
      return row.indexOf(name + '=') === 0;
    });
    if (!match) return null;
    return decodeURIComponent(match.split('=').slice(1).join('='));
  }

  // ---- Defensive extraction (response shape isn't guaranteed) ----
  function looksLikePnlEntry(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    var hasSymbol = 'tradingsymbol' in obj || 'symbol' in obj;
    var hasPnl = 'realized_profit' in obj || 'realized_net_amount' in obj || 'pnl' in obj;
    return hasSymbol && hasPnl;
  }

  function extractEntries(data) {
    var found = null;
    (function walk(node) {
      if (found) return;
      if (Array.isArray(node)) {
        if (node.length && looksLikePnlEntry(node[0])) {
          found = node;
          return;
        }
        for (var i = 0; i < node.length; i++) walk(node[i]);
      } else if (node && typeof node === 'object') {
        for (var key in node) {
          if (Object.prototype.hasOwnProperty.call(node, key)) walk(node[key]);
        }
      }
    })(data);
    return found || [];
  }

  function findPagination(data) {
    var found = null;
    (function walk(node) {
      if (found) return;
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) walk(node[i]);
      } else if (node && typeof node === 'object') {
        if ('total_pages' in node) {
          found = node;
          return;
        }
        for (var key in node) {
          if (Object.prototype.hasOwnProperty.call(node, key)) walk(node[key]);
        }
      }
    })(data);
    return found;
  }

  function findDateRange(data) {
    var from_date = null;
    var to_date = null;
    (function walk(node) {
      if (from_date && to_date) return;
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) walk(node[i]);
      } else if (node && typeof node === 'object') {
        if (!from_date && 'from_date' in node) from_date = node.from_date;
        if (!to_date && 'to_date' in node) to_date = node.to_date;
        for (var key in node) {
          if (Object.prototype.hasOwnProperty.call(node, key)) walk(node[key]);
        }
      }
    })(data);
    if (!from_date || !to_date) {
      var params = new URLSearchParams(location.search);
      from_date = from_date || params.get('from_date') || params.get('from');
      to_date = to_date || params.get('to_date') || params.get('to');
    }
    return { from_date: from_date, to_date: to_date };
  }

  // ---- Symbol -> Expiry label parsing ----
  var WEEKLY_RE = /^([A-Z]+)(\d{2})([1-9OND])(\d{2})(\d+)(CE|PE)$/;
  var MONTHLY_RE = /^([A-Z]+)(\d{2})([A-Z]{3})(\d+)(CE|PE)$/;
  var MONTH_CHAR_MAP = {
    '1': '01', '2': '02', '3': '03', '4': '04', '5': '05',
    '6': '06', '7': '07', '8': '08', '9': '09',
    O: '10', N: '11', D: '12'
  };
  var MONTH_NAME_MAP = {
    JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06',
    JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12'
  };

  function parseExpiry(symbol) {
    if (typeof symbol !== 'string') symbol = String(symbol || '');

    var m = symbol.match(WEEKLY_RE);
    if (m) {
      var yy = m[2], monChar = m[3], dd = m[4];
      var mm = MONTH_CHAR_MAP[monChar];
      if (mm) return '20' + yy + '-' + mm + '-' + dd + ' (Weekly)';
    }

    m = symbol.match(MONTHLY_RE);
    if (m) {
      var yy2 = m[2], mon = m[3];
      var mm2 = MONTH_NAME_MAP[mon];
      if (mm2) return '20' + yy2 + '-' + mm2 + ' (Monthly-' + mon + ')';
    }

    return symbol + ' (Unknown)';
  }

  // ---- Aggregation ----
  function buildSummary() {
    var groups = new Map(); // label -> { count, realized }
    var totalEntries = 0;
    var perTrade = state.brokeragePerTrade;

    state.loadedPages.forEach(function (pageNum) {
      var entries = state.pagesData.get(pageNum) || [];
      entries.forEach(function (entry) {
        totalEntries++;
        var symbol = entry.tradingsymbol != null ? entry.tradingsymbol : entry.symbol;
        var pnl =
          entry.realized_profit != null
            ? entry.realized_profit
            : entry.realized_net_amount != null
            ? entry.realized_net_amount
            : entry.pnl != null
            ? entry.pnl
            : 0;
        var label = parseExpiry(symbol);
        if (!groups.has(label)) groups.set(label, { count: 0, realized: 0 });
        var g = groups.get(label);
        g.count += 1;
        g.realized += Number(pnl) || 0;
      });
    });

    var rows = [];
    var grand = { trades: 0, realized: 0, brokerage: 0, net: 0 };

    groups.forEach(function (g, label) {
      var trades = g.count * 2;
      var brokerage = perTrade * trades;
      var net = g.realized - brokerage;
      rows.push({ label: label, trades: trades, realized: g.realized, brokerage: brokerage, net: net });
      grand.trades += trades;
      grand.realized += g.realized;
      grand.brokerage += brokerage;
      grand.net += net;
    });

    rows.sort(function (a, b) {
      return a.label.localeCompare(b.label);
    });

    return { rows: rows, grand: grand, totalEntries: totalEntries, expiryCount: rows.length };
  }

  // ---- Parent page "Net realised P&L" ----
  function parseBalloonAmount(h1) {
    if (!h1) return null;
    var raw = h1.getAttribute('data-balloon') || '';
    var num = parseFloat(raw.replace(/[^\d.]/g, ''));
    if (!isFinite(num)) return null;
    var negative =
      h1.classList.contains('neg') ||
      /[-\u2212]/.test(raw) ||
      /[-\u2212]/.test(h1.textContent || '');
    return negative ? -num : num;
  }

  function readParentNetPnl() {
    var root = document.querySelector(PARENT_SUMMARY_SELECTOR) ||
      document.querySelector('.pnl-summary');
    if (!root) return null;
    var labels = root.querySelectorAll('label');
    for (var i = 0; i < labels.length; i++) {
      if (/net\s+realised/i.test(labels[i].textContent)) {
        var h1 = labels[i].parentElement && labels[i].parentElement.querySelector('h1');
        var v = parseBalloonAmount(h1);
        if (v != null) return v;
      }
    }
    return null;
  }

  // ---- Binary search on brokerage/trade ----
  // net(b) = realized - b * trades  (strictly decreasing in b)
  function solveBrokerageBinary(realized, trades, target) {
    function net(b) { return realized - b * trades; }
    var lo = 0;
    var hi = 1e7;
    if (net(lo) < target) return { ok: false, reason: 'low', at: net(lo) };
    if (net(hi) > target) return { ok: false, reason: 'high', at: net(hi) };
    for (var i = 0; i < 200 && hi - lo > 1e-9; i++) {
      var mid = (lo + hi) / 2;
      if (net(mid) > target) lo = mid;
      else hi = mid;
    }
    return { ok: true, value: (lo + hi) / 2 };
  }

  // ---- Formatting ----
  function fmtINR(n) {
    var num = Number(n) || 0;
    var sign = num < 0 ? '\u2212' : '+';
    var abs = Math.abs(num).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return sign + abs;
  }

  function colorClass(n) {
    return n < 0 ? 'zpnl-neg' : 'zpnl-pos';
  }

  // ---- UI ----
  function ensureStyles() {
    if (document.getElementById('zpnl-styles')) return;
    var style = document.createElement('style');
    style.id = 'zpnl-styles';
    style.textContent =
      '#zpnl-fab{position:fixed;bottom:20px;right:20px;z-index:2147483000;' +
      'background:#387ed1;color:#fff;border:none;border-radius:24px;padding:12px 18px;' +
      "font:600 13px/1.2 -apple-system,Segoe UI,Roboto,Arial,sans-serif;" +
      'box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer;display:none;}' +
      '#zpnl-fab:hover{background:#2f6bb3;}' +
      '#zpnl-overlay{position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.5);' +
      'display:flex;align-items:center;justify-content:center;}' +
      '#zpnl-modal{background:#fff;width:min(720px,92vw);max-height:82vh;overflow:auto;' +
      "border-radius:10px;box-shadow:0 10px 40px rgba(0,0,0,.3);" +
      "font:400 13px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1a1a1a;}" +
      '#zpnl-modal-header{display:flex;align-items:center;justify-content:space-between;' +
      'padding:16px 20px;border-bottom:1px solid #eaeaea;}' +
      '#zpnl-modal-header h2{margin:0;font-size:16px;font-weight:700;}' +
      '#zpnl-close{background:none;border:none;font-size:20px;cursor:pointer;color:#666;line-height:1;}' +
      '#zpnl-close:hover{color:#000;}' +
      '#zpnl-controls{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:12px 20px;' +
      'border-bottom:1px solid #f0f0f0;}' +
      '#zpnl-controls label{font-weight:600;font-size:12.5px;}' +
      '#zpnl-brokerage{width:90px;padding:6px 8px;border:1px solid #ccc;border-radius:4px;' +
      'font:inherit;text-align:right;}' +
      '#zpnl-match{background:#387ed1;color:#fff;border:none;border-radius:4px;padding:7px 14px;' +
      'font:600 12.5px/1 inherit;cursor:pointer;}' +
      '#zpnl-match:hover{background:#2f6bb3;}' +
      '#zpnl-status{flex-basis:100%;font-size:12px;color:#555;min-height:16px;}' +
      '#zpnl-status.zpnl-err{color:#c0392b;}' +
      '#zpnl-status.zpnl-ok{color:#1a8a3c;}' +
      '#zpnl-meta{padding:10px 20px;color:#555;font-size:12.5px;border-bottom:1px solid #f0f0f0;}' +
      '#zpnl-table-wrap{padding:0 20px 20px;}' +
      '#zpnl-table{width:100%;border-collapse:collapse;margin-top:12px;}' +
      '#zpnl-table th,#zpnl-table td{padding:8px 10px;text-align:right;border-bottom:1px solid #f0f0f0;}' +
      '#zpnl-table th:first-child,#zpnl-table td:first-child{text-align:left;}' +
      '#zpnl-table thead th{font-size:11.5px;text-transform:uppercase;color:#888;' +
      'border-bottom:2px solid #e0e0e0;}' +
      '#zpnl-table tfoot td{font-weight:700;border-top:2px solid #ccc;border-bottom:none;}' +
      '.zpnl-pos{color:#1a8a3c;}' +
      '.zpnl-neg{color:#c0392b;}' +
      '#zpnl-footer{padding:12px 20px;border-top:1px solid #f0f0f0;color:#888;' +
      'font-size:11.5px;line-height:1.6;}' +
      '#zpnl-footer a{color:#387ed1;text-decoration:none;}' +
      '#zpnl-footer a:hover{text-decoration:underline;}' +
      '#zpnl-footer code{background:#f5f5f5;padding:1px 4px;border-radius:3px;font-size:11px;}';
    document.head.appendChild(style);
  }

  function ensureFab() {
    if (floatingBtn) return floatingBtn;
    ensureStyles();
    floatingBtn = document.createElement('button');
    floatingBtn.id = 'zpnl-fab';
    floatingBtn.addEventListener('click', openModal);
    document.body.appendChild(floatingBtn);
    return floatingBtn;
  }

  function updateUI() {
    var summary = buildSummary();
    var btn = ensureFab();
    var tradesCount = summary.totalEntries * 2;
    btn.textContent = 'PnL \u2014 ' + tradesCount + ' trades';
    btn.style.display = 'block';

    if (modalEl) renderDynamic(summary); // keep modal live if open during pagination
  }

  function openModal() {
    if (modalEl) return;
    var overlay = document.createElement('div');
    overlay.id = 'zpnl-overlay';

    var modal = document.createElement('div');
    modal.id = 'zpnl-modal';
    overlay.appendChild(modal);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeModal();
    });
    document.addEventListener('keydown', onKeydown);

    document.body.appendChild(overlay);
    modalEl = overlay;
    buildModalSkeleton(modal);
    renderDynamic(buildSummary());
  }

  function onKeydown(e) {
    if (e.key === 'Escape') closeModal();
  }

  function closeModal() {
    if (!modalEl) return;
    modalEl.remove();
    modalEl = null;
    document.removeEventListener('keydown', onKeydown);
  }

  function td(text, cls) {
    var cell = document.createElement('td');
    cell.textContent = text;
    if (cls) cell.className = cls;
    return cell;
  }

  function setStatus(msg, kind) {
    var el = modalEl && modalEl.querySelector('#zpnl-status');
    if (!el) return;
    el.textContent = msg || '';
    el.className = kind === 'err' ? 'zpnl-err' : kind === 'ok' ? 'zpnl-ok' : '';
  }

  // Built once per modal open, so the input keeps focus while data refreshes.
  function buildModalSkeleton(modal) {
    var header = document.createElement('div');
    header.id = 'zpnl-modal-header';
    var h2 = document.createElement('h2');
    h2.textContent = 'Zerodha FNO P&L Summary';
    var closeBtn = document.createElement('button');
    closeBtn.id = 'zpnl-close';
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', closeModal);
    header.appendChild(h2);
    header.appendChild(closeBtn);
    modal.appendChild(header);

    // Brokerage controls
    var controls = document.createElement('div');
    controls.id = 'zpnl-controls';

    var lbl = document.createElement('label');
    lbl.htmlFor = 'zpnl-brokerage';
    lbl.textContent = 'Brokerage / trade (\u20b9)';

    var input = document.createElement('input');
    input.id = 'zpnl-brokerage';
    input.type = 'number';
    input.min = '0';
    input.step = 'any';
    input.value = String(state.brokeragePerTrade);
    input.addEventListener('input', function () {
      var v = parseFloat(input.value);
      if (!isFinite(v) || v < 0) return;
      state.brokeragePerTrade = v;
      saveBrokerage(v);
      setStatus('');
      renderDynamic(buildSummary());
    });

    var matchBtn = document.createElement('button');
    matchBtn.id = 'zpnl-match';
    matchBtn.textContent = 'Match page P&L';
    matchBtn.title = 'Binary-search the brokerage/trade so Net P&L equals the Net realised P&L on the page';
    matchBtn.addEventListener('click', onMatchClick);

    var status = document.createElement('div');
    status.id = 'zpnl-status';

    controls.appendChild(lbl);
    controls.appendChild(input);
    controls.appendChild(matchBtn);
    controls.appendChild(status);
    modal.appendChild(controls);

    var meta = document.createElement('div');
    meta.id = 'zpnl-meta';
    modal.appendChild(meta);

    var wrap = document.createElement('div');
    wrap.id = 'zpnl-table-wrap';
    modal.appendChild(wrap);

    modal.appendChild(buildFooter());
  }

  function onMatchClick() {
    var target = readParentNetPnl();
    if (target == null) {
      setStatus('Could not read "Net realised P&L" from the page.', 'err');
      return;
    }
    var summary = buildSummary();
    if (!summary.grand.trades) {
      setStatus('No trades loaded yet.', 'err');
      return;
    }
    var res = solveBrokerageBinary(summary.grand.realized, summary.grand.trades, target);
    if (!res.ok) {
      setStatus(
        res.reason === 'low'
          ? 'Cannot match: even at \u20b90 brokerage, Net P&L (' + fmtINR(res.at) +
            ') is below the page value (' + fmtINR(target) + ').'
          : 'Cannot match: brokerage search range exceeded.',
        'err'
      );
      return;
    }
    var b = Math.round(res.value * 10000) / 10000;
    state.brokeragePerTrade = b;
    saveBrokerage(b);
    modalEl.querySelector('#zpnl-brokerage').value = String(b);
    var after = buildSummary();
    renderDynamic(after);
    setStatus(
      'Matched: \u20b9' + b + '/trade \u2192 Net P&L ' + fmtINR(after.grand.net) +
      ' (page: ' + fmtINR(target) + ')',
      'ok'
    );
  }

  // Refreshes only the meta line and the table.
  function renderDynamic(summary) {
    if (!modalEl) return;
    var meta = modalEl.querySelector('#zpnl-meta');
    var wrap = modalEl.querySelector('#zpnl-table-wrap');
    if (!meta || !wrap) return;

    var dateRange =
      state.fromDate && state.toDate
        ? state.fromDate + ' \u2192 ' + state.toDate
        : 'Date range unavailable';
    meta.textContent =
      dateRange + '  \u00b7  ' + summary.totalEntries * 2 + ' trades across ' + summary.expiryCount + ' expiries';

    wrap.innerHTML = '';
    var table = document.createElement('table');
    table.id = 'zpnl-table';

    var thead = document.createElement('thead');
    thead.innerHTML =
      '<tr><th>Expiry</th><th>Trades</th><th>Realized P&L</th><th>Brokerage</th><th>Net P&L</th></tr>';
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    summary.rows.forEach(function (row) {
      var tr = document.createElement('tr');
      tr.appendChild(td(row.label));
      tr.appendChild(td(String(row.trades)));
      tr.appendChild(td(fmtINR(row.realized), colorClass(row.realized)));
      tr.appendChild(td(fmtINR(-Math.abs(row.brokerage)), 'zpnl-neg'));
      tr.appendChild(td(fmtINR(row.net), colorClass(row.net)));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    var tfoot = document.createElement('tfoot');
    var tr2 = document.createElement('tr');
    tr2.appendChild(td('Grand Total'));
    tr2.appendChild(td(String(summary.grand.trades)));
    tr2.appendChild(td(fmtINR(summary.grand.realized), colorClass(summary.grand.realized)));
    tr2.appendChild(td(fmtINR(-Math.abs(summary.grand.brokerage)), 'zpnl-neg'));
    tr2.appendChild(td(fmtINR(summary.grand.net), colorClass(summary.grand.net)));
    tfoot.appendChild(tr2);
    table.appendChild(tfoot);

    wrap.appendChild(table);
  }

  function buildFooter() {
    var footer = document.createElement('div');
    footer.id = 'zpnl-footer';

    var line1 = document.createElement('div');
    line1.textContent = 'Built by Yogesh Gandhi (';
    var mail = document.createElement('a');
    mail.href = 'mailto:yogesh249@gmail.com';
    mail.textContent = 'yogesh249@gmail.com';
    line1.appendChild(mail);
    line1.appendChild(document.createTextNode(') \u2014 free to use and distribute, provided no changes are made.'));

    var line2 = document.createElement('div');
    line2.textContent = 'Enjoyed this? Buy me a coffee (BTC): ';
    var code = document.createElement('code');
    code.textContent = 'bc1qqky52mh2zxcmu7jcxcgtgaf24ennal4hjrv7rt';
    line2.appendChild(code);

    footer.appendChild(line1);
    footer.appendChild(line2);
    return footer;
  }
})();
