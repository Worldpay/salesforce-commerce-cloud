'use strict';

/* global request, session */
const OrderMgr = require('dw/order/OrderMgr');
const Transaction = require('dw/system/Transaction');

/**
 * Requires an authenticated agent and HTTPS; native BM operation/site permissions still apply.
 * @this {Object}
 * @param {Object} req - Request.
 * @param {Object} res - Response.
 * @param {Function} next - Next middleware.
 */
function validateRequest(req, res, next) {
    try {
        if (request.isHttpSecure() !== true || session.isUserAuthenticated() !== true) throw new Error('Agent required');
        const csrf = require('dw/web/CSRFProtection');
        const token = { tokenName: csrf.getTokenName(), token: csrf.generateToken() };
        if (!token.tokenName || !token.token) throw new Error('CSRF token unavailable');
        res.setViewData({ csrf: token });
    } catch (e) {
        res.setStatusCode(403);
        res.json({ error: true, message: 'CSC access denied' });
        this.emit('route:Complete', req, res);
        return;
    }
    next();
}

/**
 * Rejects invalid or unavailable CSRF validation before any financial processing.
 * @this {Object}
 * @param {Object} req - Request.
 * @param {Object} res - Response.
 * @param {Function} next - Next middleware.
 */
function validateFinancialRequest(req, res, next) {
    try {
        if (request.httpMethod !== 'POST' || require('dw/web/CSRFProtection').validateRequest() !== true) throw new Error('Invalid CSRF');
    } catch (e) {
        res.setStatusCode(403);
        res.json({ error: true, message: 'Invalid CSRF token' });
        this.emit('route:Complete', req, res);
        return;
    }
    validateRequest.call(this, req, res, next);
}

/**
 * Gets an existing order with a single applicable Worldpay payment, excluding gift certificates.
 * @param {string} orderNo - Order number.
 * @param {boolean} [apm] - Whether an APM instrument is required.
 * @returns {dw.order.Order|null} Validated order.
 */
function getValidatedOrder(orderNo, apm) {
    try {
        const order = orderNo ? OrderMgr.getOrder(orderNo) : null;
        if (!order) return null;
        const instruments = order.getPaymentInstruments().toArray().filter(function (pi) {
            return pi.paymentMethod !== 'GIFT_CERTIFICATE';
        });
        if (instruments.length !== 1) return null;
        const pi = instruments[0];
        const processor = pi.getPaymentTransaction().getPaymentProcessor();
        if (!processor || String(processor.ID).toLowerCase() !== 'worldpay') return null;
        if (apm ? pi.paymentMethod !== 'WORLDPAY_APM' : pi.paymentMethod === 'WORLDPAY_APM') return null;
        return order;
    } catch (e) {
        return null;
    }
}

/**
 * Resolves the selected card action from a fresh query bound to the validated order.
 * @param {dw.order.Order} order - Validated order.
 * @param {'refund'|'settle'|'partialSettle'|'partialRefund'|'cancel'|'partialCancel'} operation - Expected card operation.
 * @returns {Object} Resolution result.
 */
function resolveCardAction(order, operation) {
    try {
        const validatedOrder = order && getValidatedOrder(String(order.orderNo));
        if (!validatedOrder) return { error: true };
        const query = require('*/cartridge/scripts/service/paymentQueries').queryCscPayment(validatedOrder);
        if (query.error) return query;
        const href = module.exports.getCardPaymentsHref(query.raw, operation);
        const services = require('dw/svc/LocalServiceRegistry');
        const svc = services.createService('worldpay_access.http.worldpay.payment.post', {
            createRequest: function () { throw new Error('CSC URL preflight only'); },
            parseResponse: function () { return null; }
        });
        const base = svc.getConfiguration().getCredential().getURL();
        if (!require('*/cartridge/scripts/util/url').getCscURL(base, href, operation)) return { error: true };
        return { error: false, href: href, raw: query.raw, status: query.status };
    } catch (e) {
        return { error: true };
    }
}

/**
 * Helper function to map accessReqType parameter to action type string
 * @param {number | null} accessReqTypeParam - The accessReqType parameter from the request
 * @returns {'refund' | 'settle' | 'partialSettle' | 'partialRefund' | null} The corresponding action type string or null if not found
 */
function getAccessRequestTypeFromRequestId(accessReqTypeParam) {
    if (!accessReqTypeParam) {
        return null;
    }
    switch (accessReqTypeParam) {
        case 1:
            return 'settle';
        case 2:
            return 'refund';
        case 3:
            return 'partialSettle';
        case 4:
            return 'partialRefund';
        default:
            return null;
    }
}

/**
 * Helper function to get the form template path based on action type
 * @param {'refund' | 'settle' | 'partialSettle' | 'partialRefund'} actionType - The action type
 * @returns {string} The form template path
 */
function getFormTemplate(actionType) {
    switch (actionType) {
        case 'settle':
            return '/csc/forms/settle';
        case 'refund':
            return '/csc/forms/refund';
        case 'partialSettle':
            return '/csc/forms/partialSettle';
        case 'partialRefund':
            return '/csc/forms/partialRefund';
        default:
            return '/csc/error';
    }
}

/**
 * Helper function to extract the href value from cardPayments based on action type
 * @param {Object} paymentDetailsResult - The payment details result object
 * @param {'refund' | 'settle' | 'partialSettle' | 'partialRefund' | 'cancel' | 'partialCancel'} actionType - The action type
 * @returns {*} The href value from _links['payments:actionType'] or _links['cardPayments:actionType'], or null if not found
 */
function getCardPaymentsHref(paymentDetailsResult, actionType) {
    if (!paymentDetailsResult || !paymentDetailsResult._links) {
        return null;
    }

    // Try 'payments:' prefix first
    const paymentsLinkKey = 'payments:' + actionType;
    if (
        paymentDetailsResult._links[paymentsLinkKey] &&
        paymentDetailsResult._links[paymentsLinkKey].href !== undefined
    ) {
        return paymentDetailsResult._links[paymentsLinkKey].href;
    }

    // Try 'cardPayments:' prefix as fallback
    const cardPaymentsLinkKey = 'cardPayments:' + actionType;
    if (
        paymentDetailsResult._links[cardPaymentsLinkKey] &&
        paymentDetailsResult._links[cardPaymentsLinkKey].href !== undefined
    ) {
        return paymentDetailsResult._links[cardPaymentsLinkKey].href;
    }
    
    return null;
}

/**
 * Converts an amount string to minor units (e.g., dollars to cents)
 * @param {string} amountStr - The amount as a string
 * @param {number} exponent - The exponent to use for conversion
 * @returns {number|null} The amount in minor units or null if invalid
 */
function toMinorUnits(amountStr, exponent) {
    const n = Number(amountStr);
    if (!Number.isFinite(n)) return null;
    // eslint-disable-next-line prefer-exponentiation-operator
    return Math.round(n * Math.pow(10, exponent));
}

/**
 * Checks if the partial amount to settle is valid
 * @param {string | null } orderId - The ID of the order
 * @param {number | null} partialAmount - The amount to partially settle
 * @param {'refund' | 'settle'} actionType - The type of action being performed
 * @returns {boolean} - True if the partial amount is valid, false otherwise
 */
function checkPartialAmountValue(orderId, partialAmount, actionType) {
    if (!orderId) {
        return false;
    }

    const order = OrderMgr.getOrder(orderId);
    if (!order || !partialAmount) {
        return false;
    }

    const exponent = 2;
    const totalAmount = toMinorUnits(String(order.totalGrossPrice.value), exponent) || 0;

    const settledAlready = Number(order.custom.pendingPartialSettledAmount) || 0;
    const refundedAlready = Number(order.custom.pendingPartialRefundedAmount) || 0;

    if (settledAlready < 0 || refundedAlready < 0 || settledAlready > totalAmount || refundedAlready > settledAlready) {
        return false;
    }

    if (actionType === 'settle') {
        return partialAmount > 0 && partialAmount <= (totalAmount - settledAlready);
    }

    if (actionType === 'refund') {
        return partialAmount > 0 && partialAmount <= (settledAlready - refundedAlready);
    }

    return false;
}


/**
 * Updates the pending partial amount for an order by adding to existing amount
 * @param {string} orderId - The ID of the order
 * @param {number} amountToAdd - The amount to add to existing pending amount
 * @param {'settle' | 'refund'} actionType - The type of action being performed
 * @returns {boolean} - True if the update was successful, false otherwise
 */
function updatePendingPartialAmount(orderId, amountToAdd, actionType) {
    if (!orderId || !actionType) {
        return false;
    }
    
    const order = OrderMgr.getOrder(orderId);
    if (!order) {
        return false;
    }
    
    const attributeName = actionType === 'settle' 
        ? 'pendingPartialSettledAmount' 
        : 'pendingPartialRefundedAmount';
    
    try {
        Transaction.wrap(function () {
            order.custom.partialPending = true;

            const currentPendingAmount = Number(order.custom[attributeName]) || 0;
            order.custom[attributeName] = currentPendingAmount + (amountToAdd || 0);
        });
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Resets the pending partial amount for an order to zero
 * @param {string} orderId - The ID of the order
 * @param {'settle' | 'refund'} actionType - The type of action being performed
 * @returns {boolean} - True if the reset was successful, false otherwise
 */
function resetPendingPartialAmount(orderId, actionType) {
    if (!orderId || !actionType) {
        return false;
    }
    
    const order = OrderMgr.getOrder(orderId);
    if (!order) {
        return false;
    }
    
    const attributeName = actionType === 'settle' 
        ? 'pendingPartialSettledAmount' 
        : 'pendingPartialRefundedAmount';
    
    try {
        Transaction.wrap(function () {
            order.custom[attributeName] = 0;
        });
        return true;
    } catch (e) {
        return false;
    }
}

module.exports = {
    validateRequest: validateRequest,
    validateFinancialRequest: validateFinancialRequest,
    getValidatedOrder: getValidatedOrder,
    resolveCardAction: resolveCardAction,
    getAccessRequestTypeFromRequestId: getAccessRequestTypeFromRequestId,
    getFormTemplate: getFormTemplate,
    getCardPaymentsHref: getCardPaymentsHref,
    toMinorUnits: toMinorUnits,
    checkPartialAmountValue: checkPartialAmountValue,
    updatePendingPartialAmount: updatePendingPartialAmount,
    resetPendingPartialAmount: resetPendingPartialAmount
};
