/* global session, empty */

'use strict';

const server = require('server');
const page = module.superModule;
server.extend(page);

const csrfProtection = require('*/cartridge/scripts/middleware/csrf');
const consentTracking = require('*/cartridge/scripts/middleware/consentTracking');
const validateSubscriptionBasket = require('*/cartridge/scripts/middleware/validateSubscriptionBasket');
const URLUtils = require('dw/web/URLUtils');
const ResourceBundle = require('*/cartridge/models/resources');
const Transaction = require('dw/system/Transaction');
const OrderMgr = require('dw/order/OrderMgr');
const BasketMgr = require('dw/order/BasketMgr');
const Site = require('dw/system/Site');

/**
 * Returns ThreatMetrix configuration values based on the Worldpay environment.
 *
 * @param {string} worldpayEnv - Worldpay environment name (e.g. "live" or "test").
 * @returns {{organisationId: string, profilingDomain: string}} ThreatMetrix configuration.
 */
function getThreatMetrixConfig(worldpayEnv) {
    const isLive = worldpayEnv === 'live';

    return {
        organisationId: isLive ? 'dzppsd1h' : 'afevfjm6',
        profilingDomain: isLive ? 'ddc.worldpay.com' : 'ddc-test.worldpay.com'
    };
}

/**
 * Escapes JSON text for safe embedding inside a script tag.
 * @param {string} jsonText - Raw JSON text.
 * @returns {string} Escaped JSON text.
 */
function escapeJsonForScriptTag(jsonText) {
    return String(jsonText || '{}')
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/**
 * Checkout-Begin : Handles cases where a payment session failed or was cancelled.
 * If a session variable indicates a pending order, it fails it and redirects the user back to placeOrder.
 */
server.prepend(
    'Begin',
    server.middleware.https,
    consentTracking.consent,
    csrfProtection.generateToken,
    validateSubscriptionBasket,
    function (req, res, next) {
        const Resources = new ResourceBundle();
        let viewData = res.getViewData();
        viewData.Resources = Resources;

        session.privacy.awpCheckoutSdkSessionHref = '';
        session.privacy.awpCheckoutSdkCardHolderName = '';
        session.privacy.awpSavedCardHolderName = '';

        const errorMessage = req.querystring.placeerror || null;

        if (!empty(session.privacy.currentOrderNo)) {
            const order = OrderMgr.getOrder(session.privacy.currentOrderNo);

            if (order && order.status.value !== 8 /* FAILED */) {
                Transaction.wrap(function () {
                    OrderMgr.failOrder(order, true);
                });
            }

            delete session.privacy.currentOrderNo;

            const redirectURL = errorMessage
                ? URLUtils.url('Checkout-Begin', 'stage', 'placeOrder', 'placeerror', errorMessage)
                : URLUtils.url('Checkout-Begin', 'stage', 'placeOrder');

            res.redirect(redirectURL);
            return next();
        }

        const worldpayCheckoutId = Site.getCurrent().getPreferences().getCustom().WorldpayCheckoutId;
        const worldpayEnv = Site.getCurrent().getPreferences().getCustom().WorldpayEnv;
        const awpProfilingDomain = getThreatMetrixConfig(worldpayEnv).profilingDomain;
        const awpOrgId = getThreatMetrixConfig(worldpayEnv).organisationId;
        const checkoutSdkStylePrefs = {
            CheckoutSdkInputColor: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputColor'),
            CheckoutSdkInputFontFamily: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputFontFamily'),
            CheckoutSdkInputFontSize: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputFontSize'),
            CheckoutSdkInputFontStyle: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputFontStyle'),
            CheckoutSdkInputLineHeight: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputLineHeight'),
            CheckoutSdkInputTextAlign: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputTextAlign'),
            CheckoutSdkInputFontWeight: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputFontWeight'),
            CheckoutSdkInputLetterSpacing: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputLetterSpacing'),
            CheckoutSdkInputTextTransform: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputTextTransform'),
            CheckoutSdkInputCaretColor: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInputCaretColor'),
            CheckoutSdkValidColor: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkValidColor'),
            CheckoutSdkInvalidColor: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInvalidColor'),
            CheckoutSdkOnFocusColor: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkOnFocusColor'),
            CheckoutSdkValidFontWeight: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkValidFontWeight'),
            CheckoutSdkInvalidFontWeight: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkInvalidFontWeight'),
            CheckoutSdkOnFocusFontWeight: Site.getCurrent().getCustomPreferenceValue('CheckoutSdkOnFocusFontWeight')
        };
        const checkoutSdkStylePrefsJSON = JSON.stringify(checkoutSdkStylePrefs) || '{}';
        const checkoutSdkStylePrefsJSONSafe = escapeJsonForScriptTag(checkoutSdkStylePrefsJSON);
        const apmConfig = require('*/cartridge/scripts/worldpay/apm/apmConfig');
        const partitions = apmConfig.getActivePaymentMethodPartitions();
        const list = partitions.checkoutMethods.map(function (method) {
            return {
                id: method.ID,
                displayName: (method.getName && method.getName()) || method.ID,
                processorId: method.paymentProcessor ? method.paymentProcessor.ID : null
            };
        });
        // Base checkout initializes basket addresses after this prepend middleware.
        this.on('route:BeforeComplete', function () {
            const worldpayApmConfig = apmConfig.getPublicConfig(BasketMgr.getCurrentBasket(), req.locale.id);
            res.setViewData({
                worldpayApmConfig: worldpayApmConfig,
                worldpayApmConfigJSONSafe: escapeJsonForScriptTag(JSON.stringify(worldpayApmConfig))
            });
        });

        viewData.paymentMethods = list;

        if (Site.getCurrent().getPreferences().getCustom().isRavelinJsEnabled && Site.getCurrent().getPreferences().getCustom().ravelinJsPublicKey) {
            viewData.ravelin = {
                publicKey: Site.getCurrent().getPreferences().getCustom().ravelinJsPublicKey,
                postUrl: URLUtils.https("AWPCheckoutServices-SaveRavelin")
            }
        }
        res.setViewData({
            worldpayCheckoutId: worldpayCheckoutId,
            worldpayEnv: worldpayEnv,
            awpProfilingDomain: awpProfilingDomain,
            awpOrgId: awpOrgId,
            worldpayCheckoutSdkStylesJSON: checkoutSdkStylePrefsJSON,
            worldpayCheckoutSdkStylesJSONSafe: checkoutSdkStylePrefsJSONSafe
        });

        return next();
    }
);

/**
 * Checkout-HandleBrowserBack : Fails the order if user presses the browser back button after placing the order
 * and restores the basket.
 */
server.get(
    'HandleBrowserBack',
    server.middleware.include,
    function (req, res, next) {
        session.privacy.awpCheckoutSdkSessionHref = '';
        session.privacy.awpCheckoutSdkCardHolderName = '';
        session.privacy.awpSavedCardHolderName = '';

        if (!empty(session.privacy.isInstantPurchaseBasket)) {
            delete session.privacy.isInstantPurchaseBasket;
        }

        if (!empty(session.privacy.currentOrderNo)) {
            const order = OrderMgr.getOrder(session.privacy.currentOrderNo);

            if (order && order.status.value !== 8 /* FAILED */) {
                Transaction.wrap(function () {
                    OrderMgr.failOrder(order, true);
                });
            }

            delete session.privacy.currentOrderNo;
        }

        res.render('checkout/browserBack');
        return next();
    }
);

module.exports = server.exports();
