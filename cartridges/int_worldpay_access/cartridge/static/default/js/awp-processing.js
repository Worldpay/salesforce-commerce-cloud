(function () {
  function init() {
    var root = document.querySelector('[data-awp-processing]');
    if (!root) return;

    if (root.__awpProcessingInit) return;
    root.__awpProcessingInit = true;

    var orderNo = root.dataset.orderNo;
    var token = root.dataset.token;
    var checkUrl = root.dataset.checkUrl;
    var errorUrl = root.dataset.errorUrl;
    var notApprovedUrl = root.dataset.notapprovedUrl;
    var timeout = root.querySelector('[data-awp-timeout]');
    var retry = root.querySelector('[data-awp-retry]');

    var maxTries = parseInt(root.dataset.maxTries, 10) || 45;
    var baseDelay = parseInt(root.dataset.baseDelay, 10) || 2000;

    var tries = 0;

    function showTimeout() {
      if (timeout) timeout.style.display = 'block';
    }

    function tick() {
      fetch(
        checkUrl +
          '?orderNo=' + encodeURIComponent(orderNo) +
          '&token=' + encodeURIComponent(token),
        { credentials: 'same-origin' }
      )
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          if (data.status === 'paid' && data.continueUrl) {
            window.location = data.continueUrl;
            return;
          }

          if (data.terminal && data.continueUrl) {
            window.location = data.continueUrl;
            return;
          }

          if (data.success && !data.terminal) {
            if (++tries >= maxTries) {
              showTimeout();
              return;
            }
            setTimeout(tick, baseDelay);
            return;
          }

          if (data.error) {
            window.location = errorUrl;
            return;
          }

          if (!data.ready) {
            if (++tries >= maxTries) {
              showTimeout();
              return;
            }
            setTimeout(tick, baseDelay);
            return;
          }

          if (data.continueUrl) {
            window.location = data.continueUrl;
            return;
          }

          window.location = notApprovedUrl;
        })
        .catch(function () {
          if (++tries >= maxTries) {
            showTimeout();
            return;
          }
          setTimeout(tick, baseDelay);
        });
    }

    if (retry) {
      retry.addEventListener('click', function () {
        tries = 0;
        if (timeout) timeout.style.display = 'none';
        tick();
      });
    }

    tick();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
