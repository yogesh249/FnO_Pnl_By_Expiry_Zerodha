// Runs in the MAIN world at document_start (declared via manifest "world":"MAIN",
// which sidesteps page CSP — no <script> tag injection needed).
(function () {
  if (window.__zpnl_installed) return;
  window.__zpnl_installed = true;

  function shouldCapture(url) {
    if (!url || typeof url !== 'string') return false;
    if (!/\/api\/reports\/pnl\?/.test(url)) return false;
    if (/\/heatmap/.test(url)) return false;
    if (/\/summary/.test(url)) return false;
    return true;
  }

  function emit(url, data) {
    try {
      document.dispatchEvent(
        new CustomEvent('zerodha-pnl-data', { detail: { url, data } })
      );
    } catch (e) {
      /* no-op */
    }
  }

  // ---- fetch ----
  var origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var promise = origFetch.apply(this, arguments);
      if (shouldCapture(url)) {
        promise
          .then(function (res) {
            res
              .clone()
              .json()
              .then(function (data) {
                emit(url, data);
              })
              .catch(function () {});
          })
          .catch(function () {});
      }
      return promise;
    };
  }

  // ---- XMLHttpRequest ----
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__zpnl_url = url;
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    var xhr = this;
    if (shouldCapture(xhr.__zpnl_url)) {
      xhr.addEventListener('load', function () {
        try {
          var data;
          if (xhr.responseType === 'json') {
            data = xhr.response;
          } else {
            data = JSON.parse(xhr.responseText);
          }
          emit(xhr.__zpnl_url, data);
        } catch (e) {
          /* not JSON / parse failure — ignore */
        }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
