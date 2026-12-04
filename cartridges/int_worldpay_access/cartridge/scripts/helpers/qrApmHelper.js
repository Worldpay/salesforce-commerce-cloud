'use strict';

var QR_METHODS = ['pix', 'swish', 'wechatpay'];
var PAID_STATUSES = ['AUTHORIZED', 'SETTLEMENT_PENDING', 'SETTLED'];
var FAILED_STATUSES = ['CANCELLED', 'REFUSED', 'FAILED'];

/**
 * Determines whether a Components method uses a QR or phone-notification journey.
 * @param {string} method - Worldpay Components method.
 * @returns {boolean} Whether this is a supported QR APM.
 */
function isQrMethod(method) {
    return QR_METHODS.indexOf(String(method || '').toLowerCase()) > -1;
}

/**
 * Maps a trusted Access lifecycle result to the checkout state.
 * @param {string} status - Status normalized by serviceFacade.
 * @param {Object} [raw] - Raw Access payment resource.
 * @returns {string} pending, paid, failed, or expired.
 */
function getCheckoutState(status, raw) {
    var normalized = String(status || '').toUpperCase();
    var lastEvent = String(raw && raw.lastEvent || '').toLowerCase();

    if (lastEvent === 'expired' || lastEvent === 'requestexpired' || lastEvent === 'refundexpired') {
        return 'expired';
    }
    if (PAID_STATUSES.indexOf(normalized) > -1) return 'paid';
    if (FAILED_STATUSES.indexOf(normalized) > -1) return 'failed';
    return 'pending';
}

/**
 * Normalizes the initial Access response for Components. HTTPS redirects are
 * provider/Try journeys; non-empty non-URL values are Base64 QR data. Swish is
 * the only method for which an empty redirect is a valid continuation.
 * @param {string} method - Worldpay Components method.
 * @param {Object} response - Raw Access payment response.
 * @returns {Object} Safe continuation result.
 */
function normalizeContinuation(method, response) {
    var normalizedMethod = String(method || '').toLowerCase();
    var redirect = String(response && response.redirect || '').trim();
    var transactionCode = String(response && response.transactionCode || '').trim();

    if (!isQrMethod(normalizedMethod)) {
        return { valid: false, type: 'invalid' };
    }

    if (/^https:\/\//i.test(redirect)) {
        return {
            valid: true,
            type: 'external',
            redirectUrl: redirect
        };
    }

    if (redirect) {
        var data = { qrCode: redirect };
        if (normalizedMethod === 'pix' && transactionCode) {
            data.transactionCode = transactionCode;
        }
        return {
            valid: true,
            type: 'qr',
            data: data
        };
    }

    if (normalizedMethod === 'swish') {
        return {
            valid: true,
            type: 'phone',
            data: null
        };
    }

    return { valid: false, type: 'invalid' };
}

module.exports = {
    QR_METHODS: QR_METHODS,
    isQrMethod: isQrMethod,
    getCheckoutState: getCheckoutState,
    normalizeContinuation: normalizeContinuation
};
