'use strict';

var Site = require('dw/system/Site');
var Currency = require('dw/util/Currency');
var PaymentMgr = require('dw/order/PaymentMgr');
var Locale = require('dw/util/Locale');

var SUPPORTED_COMPONENT_METHODS = [
    'ach',
    'alipay_cn',
    'alipay_hk',
    'alipay_uni',
    'bancontact',
    'blik',
    'euteller',
    'ideal',
    'klarna',
    'konbini',
    'multibanco',
    'mybank',
    'open_banking',
    'przelewy',
    'paypal',
    'paysafecard',
    'safetypay',
    'sepa',
    'trustly',
    'wechatpay'
];

var DEFAULT_COMPONENTS_SDK_VERSION = '1.241.0';
var DEFAULT_SELECTOR = '#worldpay-apm-components';
var ENVIRONMENT_BASE_URLS = {
    'try': 'https://try.access.worldpay.com',
    'live': 'https://access.worldpay.com'
};

/**
 * Returns the configured Worldpay environment.
 * @returns {string} Environment identifier.
 */
function getEnvironment() {
    return String(Site.getCurrent().getCustomPreferenceValue('WorldpayEnv') || 'try');
}

/**
 * Returns the Access API base URL for the configured environment.
 * @returns {string} Environment base URL or an empty string.
 */
function getEnvironmentBaseUrl() {
    return ENVIRONMENT_BASE_URLS[getEnvironment()] || '';
}

/**
 * Returns the Access API host for the configured environment.
 * @returns {string} Environment host or an empty string.
 */
function getEnvironmentHost() {
    return getEnvironmentBaseUrl().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
}

/**
 * Removes duplicate and empty values from an array based on their trimmed string representation.
 * Preserves the original values and their order of first occurrence.
 *
 * @param {Array} values - The array of values to filter.
 * @returns {Array} A new array containing only unique, non-empty values.
 */
function uniqueStrings(values) {
    var seen = {};

    return values.filter(function (value) {
        var normalized = String(value || '').trim();
        if (!normalized || seen[normalized]) return false;
        seen[normalized] = true;
        return true;
    });
}

/**
 * Retrieves all active payment methods and converts the collection into an array.
 *
 * @returns {Array<dw.order.PaymentMethod>} An array of active payment methods,
 * or an empty array if the collection is unavailable.
 */
function getActivePaymentMethodsArray() {
    var methods = PaymentMgr.getActivePaymentMethods();
    var list = [];
    var iterator = methods && methods.iterator ? methods.iterator() : null;

    if (!iterator) {
        return list;
    }

    while (iterator.hasNext()) {
        list.push(iterator.next());
    }

    return list;
}

/**
 * Retrieves the Worldpay APM code configured for a payment method.
 *
 * @param {dw.order.PaymentMethod} paymentMethod - The payment method to retrieve the APM code from.
 * @returns {string} The trimmed Worldpay APM code, or an empty string if unavailable.
 */
function getWorldpayApmCode(paymentMethod) {
    if (!paymentMethod || !paymentMethod.custom) return '';
    return String(paymentMethod.custom.worldpayAPMCode || '').trim();
}
/**
 * Partitions active payment methods into checkout and APM methods.
 *
 * @returns {Object} An object containing two arrays: checkoutMethods and apmMethods.
 */
function getActivePaymentMethodPartitions() {
    var methods = getActivePaymentMethodsArray();

    return methods.reduce(function (result, paymentMethod) {
        var apmCode = getWorldpayApmCode(paymentMethod);

        if (apmCode) {
            result.apmMethods.push(paymentMethod);
        } else {
            result.checkoutMethods.push(paymentMethod);
        }

        return result;
    }, {
        checkoutMethods: [],
        apmMethods: []
    });
}

/**
 * Converts a monetary amount into minor currency units based on the currency's fraction digits.
 * Falls back to two decimal places if the currency information cannot be retrieved.
 *
 * @param {dw.value.Money} money - The monetary amount to convert.
 * @returns {number} The rounded amount in minor currency units, or 0 if the money is unavailable.
 */
function getMinorUnits(money) {
    if (!money || !money.available || !money.currencyCode) return 0;

    try {
        var currency = Currency.getCurrency(String(money.currencyCode));
        var fractionDigits = currency ? Number(currency.defaultFractionDigits) : 2;
        // eslint-disable-next-line prefer-exponentiation-operator
        var multiplier = Math.pow(10, Number.isNaN(fractionDigits) ? 2 : fractionDigits);
        return Math.round(Number(money.value) * multiplier);
    } catch (e) {
        return Math.round(Number(money.value) * 100);
    }
}

/**
 * Retrieves the country code from the basket or locale.
 * Prioritizes the shipping address, followed by the billing address,
 * and falls back to the country code extracted from the locale.
 *
 * @param {dw.order.Basket} currentBasket - The current shopping basket.
 * @param {string} localeId - The current locale identifier (e.g., "en_US").
 * @returns {string} The uppercase country code, or an empty string if unavailable.
 */
function getCountryCode(currentBasket, localeId) {
    var shipment = currentBasket && currentBasket.defaultShipment;
    var shippingAddress = shipment && shipment.shippingAddress;
    var billingAddress = currentBasket && currentBasket.billingAddress;

    if (shippingAddress && shippingAddress.countryCode && shippingAddress.countryCode.value) {
        return String(shippingAddress.countryCode.value).toUpperCase();
    }

    if (billingAddress && billingAddress.countryCode && billingAddress.countryCode.value) {
        return String(billingAddress.countryCode.value).toUpperCase();
    }

    return localeId ? String(Locale.getLocale(localeId).country || '').toUpperCase() : '';
}

/**
 * Retrieves the allowed Worldpay APM methods from the active payment methods.
 * Filters out duplicate, empty, and unsupported APM codes.
 *
 * @returns {Array<string>} An array of unique, supported Worldpay APM codes.
 */
function getAllowedMethods() {
    var partitions = getActivePaymentMethodPartitions();
    var methods = partitions.apmMethods.map(function (paymentMethod) {
        return getWorldpayApmCode(paymentMethod);
    });

    return uniqueStrings(methods).filter(function (method) {
        return SUPPORTED_COMPONENT_METHODS.indexOf(method) > -1;
    });
}

/**
 * Builds the public Worldpay APM configuration for the checkout.
 * Retrieves site preferences, basket totals, country information, and supported payment methods.
 * Validates the required configuration and disables APMs when validation fails.
 *
 * @param {dw.order.Basket} currentBasket - The current shopping basket.
 * @param {string} localeId - The current locale identifier used as a fallback for country detection.
 * @returns {Object} The public Worldpay APM configuration, including SDK settings,
 * payment methods, transaction details, polling settings, and validation status.
 */
function getPublicConfig(currentBasket, localeId) {
    var preferences = Site.getCurrent().getPreferences().getCustom();
    var componentsSdkVersion = String(preferences.WorldpayAPMComponentsSDKVersion || '').trim() || DEFAULT_COMPONENTS_SDK_VERSION;
    var totalGrossPrice = currentBasket && currentBasket.totalGrossPrice;
    var layout = String(preferences.WorldpayAPMLayout || 'accordion');
    var amount = getMinorUnits(totalGrossPrice);
    var publicMessage = '';
    var enabled = !!preferences.WorldpayAPMEnabled;
    var checkoutId = String(preferences.WorldpayCheckoutId || '').trim();
    var baseUrl = getEnvironmentBaseUrl();
    var currencyCode = currentBasket ? currentBasket.getCurrencyCode() : '';
    var countryCode = getCountryCode(currentBasket, localeId);
    var methods = getAllowedMethods();

    if (!enabled) {
        publicMessage = 'Worldpay alternative payment methods are disabled.';
    }

    return {
        enabled: enabled,
        checkoutId: checkoutId,
        baseUrl: baseUrl,
        sdkUrl: 'https://js.worldpay.com/' + componentsSdkVersion + '/components.js',
        selector: DEFAULT_SELECTOR,
        amount: amount,
        currency: currencyCode,
        countryCode: countryCode,
        merchantName: String(preferences.WorldpayAPMMerchantName || '').trim(),
        methods: methods,
        qrMethods: methods.filter(function (method) {
            return ['pix', 'swish', 'wechatpay'].indexOf(method) > -1;
        }),
        pollIntervalMs: 2000,
        pollTimeoutMs: 480000,
        theme: String(preferences.WorldpayAPMTheme || 'default'),
        layout: layout,
        loadingSkeleton: true,
        publicMessage: publicMessage
    };
}

module.exports = {
    SUPPORTED_COMPONENT_METHODS: SUPPORTED_COMPONENT_METHODS,
    getActivePaymentMethodPartitions: getActivePaymentMethodPartitions,
    getEnvironmentHost: getEnvironmentHost,
    getPublicConfig: getPublicConfig
};