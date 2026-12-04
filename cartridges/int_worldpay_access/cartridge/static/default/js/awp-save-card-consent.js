(function () {
  var METHOD_IDS = {
    checkoutSdk: 'WORLDPAY_CHECKOUTSDK',
    direct: 'CREDIT_CARD'
  };

  function el(id) { return document.getElementById(id); }

  function selectedPaymentMethodId() {
    var radio = document.querySelector(
      'input[type="radio"][name*="paymentMethod"]:checked,' +
      'input[type="radio"][name*="selectedPaymentMethod"]:checked,' +
      'input[type="radio"][name*="paymentMethods"]:checked'
    );

    if (radio && radio.value) {
      return String(radio.value);
    }

    return null;
  }

  function isSupportedMethod() {
    var methodId = selectedPaymentMethodId();
    return methodId === METHOD_IDS.checkoutSdk || methodId === METHOD_IDS.direct;
  }

  function setConsent(val) {
    var c = el('awpSaveCardConsent');
    if (c) c.value = val ? 'true' : '';
  }

  function setCheckbox(val) {
    var cb = el('awpSaveCard');
    if (cb) cb.checked = !!val;
  }

  function hideIfUsingSavedCard() {
    var useSaved = el('awpUseSavedCard');
    var wrap = document.querySelector('.awp-save-card');
    if (!wrap) return;

    if (!isSupportedMethod() || (useSaved && useSaved.checked)) {
      wrap.classList.add('d-none');
      setCheckbox(false);
      setConsent(false);
    } else {
      wrap.classList.remove('d-none');
    }
  }

  function bind() {
    var cb = el('awpSaveCard');
    if (!cb) return;

    cb.addEventListener('change', function () {
      setConsent(cb.checked);
    });

    document.addEventListener('change', function (e) {
      if (e.target && (
        e.target.id === 'awpUseSavedCard' ||
        e.target.id === 'awpUseNewCard' ||
        (e.target.matches && e.target.matches('input.payment-method-radio[name="dwfrm_billing_paymentMethod"]'))
      )) {
        hideIfUsingSavedCard();
      }
    });

    document.addEventListener('click', function () {
      setTimeout(hideIfUsingSavedCard, 0);
    }, true);

    hideIfUsingSavedCard();
    setConsent(cb.checked);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})();
