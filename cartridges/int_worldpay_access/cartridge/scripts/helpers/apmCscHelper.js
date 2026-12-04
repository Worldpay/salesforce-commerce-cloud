'use strict';

const APM_PAYMENT_METHOD = 'WORLDPAY_APM';
const SUPPORTED_ACTIONS = ['settle', 'reverse', 'partialReverse'];

/**
 * Determines whether an order was paid through the Access APMs API.
 * @param {dw.order.Order} order - Order to inspect.
 * @returns {boolean} Whether the order has the APM payment instrument.
 */
function isApmOrder(order) {
    try {
        return !!order && order.getPaymentInstruments(APM_PAYMENT_METHOD).iterator().hasNext();
    } catch (e) {
        return false;
    }
}

/**
 * Returns a supported POST action from an APM lifecycle response.
 * Current responses use `_actions`; `_links` remains as a compatibility fallback.
 * @param {Object} body - APM lifecycle response.
 * @param {string} actionName - Worldpay action relation.
 * @returns {Object|null} Normalized action or null.
 */
function getAction(body, actionName) {
    if (SUPPORTED_ACTIONS.indexOf(actionName) < 0) return null;

    const action = (body && body._actions && body._actions[actionName])
        || (body && body._links && body._links[actionName]);
    if (!action || !action.href) return null;

    const method = action.method ? String(action.method).toUpperCase() : 'POST';
    if (method !== 'POST') return null;

    return {
        href: String(action.href),
        method: method
    };
}

/**
 * Queries an order's APM lifecycle resource and returns available actions.
 * @param {dw.order.Order} order - SFCC order.
 * @returns {Object} APM query result.
 */
function queryPayment(order) {
    const Logger = require('dw/system/Logger').getLogger('awp');
    const orderNo = order && order.orderNo ? String(order.orderNo) : '';

    const validatedOrder = require('*/cartridge/scripts/helpers/cscHelpers').getValidatedOrder(orderNo, true);
    if (!validatedOrder || validatedOrder !== order || !isApmOrder(validatedOrder)) {
        return { error: true, reason: 'not-apm-order' };
    }

    const paymentId = validatedOrder.custom && validatedOrder.custom.awpPaymentId
        ? String(validatedOrder.custom.awpPaymentId)
        : '';
    if (!paymentId) {
        Logger.error('CSC APM QUERY: missing payment id. order={0}', orderNo);
        return { error: true, reason: 'missing-payment-id' };
    }

    const result = require('*/cartridge/scripts/service/apmPaymentManagement').queryPayment(paymentId);
    const body = result && result.object;
    if (!result || result.error || !body || body.paymentId !== paymentId || !body.lastEvent) {
        Logger.error(
            'CSC APM QUERY: failed. order={0} paymentId={1} status={2}',
            orderNo,
            paymentId,
            result && result.statusCode ? result.statusCode : 0
        );
        return {
            error: true,
            reason: 'query-failed',
            statusCode: result && result.statusCode ? result.statusCode : 0
        };
    }

    const actions = {};
    SUPPORTED_ACTIONS.forEach(function (actionName) {
        const action = getAction(body, actionName);
        if (action) actions[actionName] = action;
    });

    return {
        error: false,
        paymentId: paymentId,
        lastEvent: String(body.lastEvent),
        actions: actions
    };
}

/**
 * Converts a decimal amount string to minor units without floating-point arithmetic.
 * @param {string} amount - Amount in major units.
 * @param {number} exponent - Currency fraction digits.
 * @returns {number|null} Amount in minor units or null.
 */
function toMinorUnits(amount, exponent) {
    const value = String(amount || '').trim();
    const match = value.match(/^(\d+)(?:\.(\d+))?$/);
    if (!match || exponent < 0) return null;

    const fraction = match[2] || '';
    if (fraction.length > exponent) return null;
    const paddedFraction = (fraction + new Array(exponent + 1).join('0')).substring(0, exponent);
    return parseInt(match[1] + paddedFraction, 10);
}

/**
 * Gets the configured fraction digits for a currency.
 * @param {string} currencyCode - ISO 4217 currency code.
 * @returns {number} Currency fraction digits.
 */
function getCurrencyExponent(currencyCode) {
    try {
        const Currency = require('dw/util/Currency');
        const currency = Currency.getCurrency(String(currencyCode || ''));
        return currency ? currency.getDefaultFractionDigits() : 2;
    } catch (e) {
        return 2;
    }
}

/**
 * Gets the partial-reversal reference requested by the integration.
 * @param {dw.order.Order} order - SFCC order.
 * @returns {string} Reference, limited to the API maximum length.
 */
function getReference(order) {
    const reference = order && order.custom && order.custom.latestTransactionReference
        ? String(order.custom.latestTransactionReference)
        : String(order && order.orderNo ? order.orderNo : '');
    return reference.substring(0, 128);
}

module.exports = {
    isApmOrder: isApmOrder,
    getAction: getAction,
    queryPayment: queryPayment,
    toMinorUnits: toMinorUnits,
    getCurrencyExponent: getCurrencyExponent,
    getReference: getReference
};