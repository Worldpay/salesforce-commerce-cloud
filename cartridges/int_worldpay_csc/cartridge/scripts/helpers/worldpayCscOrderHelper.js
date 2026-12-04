'use strict';

/* global request, session */
var OrderMgr = require('dw/order/OrderMgr');
var Transaction = require('dw/system/Transaction');
var serviceFacade = require('*/cartridge/scripts/service/serviceFacade');
var worldpayConstants = require('*/cartridge/scripts/common/worldpayConstants');

/**
 * Validate the same primary instrument used by the unchanged WPG CSC services.
 * Gift certificates must never establish a Worldpay payment association.
 * @param {dw.order.Order} order - Order to check
 * @returns {dw.order.PaymentMethod|null} Associated Worldpay payment method
 */
function getWorldpayPaymentMethod(order) {
    var PaymentMgr = require('dw/order/PaymentMgr');
    var PaymentInstrument = require('dw/order/PaymentInstrument');
    var instrument = order && order.getPaymentInstrument();
    if (!instrument || instrument.getPaymentMethod() === PaymentInstrument.METHOD_GIFT_CERTIFICATE) {
        return null;
    }
    var method = PaymentMgr.getPaymentMethod(instrument.getPaymentMethod());
    var processor = method && method.getPaymentProcessor();
    return processor && String(processor.getID()).toLowerCase() === String(worldpayConstants.WORLDPAY).toLowerCase() ? method : null;
}

/**
 * Resolve an order only when the payment used by the WPG services is associated.
 * This is not an operation/site permission check; native enforcement needs runtime verification.
 * @param {string} orderID - Request-scoped order number
 * @returns {dw.order.Order|null} Validated order, or null on any lookup failure
 */
function getValidatedOrder(orderID) {
    try {
        var order = orderID ? OrderMgr.getOrder(orderID) : null;
        return getWorldpayPaymentMethod(order) ? order : null;
    } catch (e) {
        return null;
    }
}

/**
 * CSC-only preflight of the credential selected by the actual preference builder.
 * No call is made and no shared service configuration is changed. The unchanged
 * core transport's redirect behavior cannot be constrained by this preflight.
 * @param {dw.order.Order} order - Validated order
 * @returns {boolean} Whether the selected URL is an approved WPG XML endpoint
 */
function isServiceURLAllowed(order) {
    try {
        var method = getWorldpayPaymentMethod(order);
        if (!method) {
            return false;
        }
        var WorldpayPreferences = require('*/cartridge/scripts/object/worldpayPreferences');
        var preferences = new WorldpayPreferences().worldPayPreferencesInit(method, order);
        if (!preferences.merchantCode) {
            return false;
        }
        var LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');
        var service = LocalServiceRegistry.createService(worldpayConstants.SERVICE_ID, {
            createRequest: function () { throw new Error('CSC preflight must not call the service'); },
            parseResponse: function () { return null; }
        });
        service.setCredentialID(preferences.merchantCode);
        return /^https:\/\/secure(?:-test)?\.worldpay\.com(?::443)?\/jsp\/merchant\/xml\/paymentService\.jsp$/.test(String(service.getURL()));
    } catch (e) {
        return false;
    }
}

/**
 * Complete a rejected route without advancing to its financial handler.
 * @param {Object} req - SFRA request
 * @param {Object} res - SFRA response
 * @param {number} status - HTTP error status
 */
function rejectRequest(req, res, status) {
    res.setStatusCode(status);
    res.json({ error: true, message: 'CSC request rejected' });
    this.emit('route:Complete', req, res);
}

/**
 * Shared fail-closed CSC guard. Session.isUserAuthenticated() documents agent
 * authentication, not shopper authentication or operation/site authorization.
 * Generate a token for every render, including financial response/retry forms.
 * @param {Object} req - SFRA request
 * @param {Object} res - SFRA response
 * @param {Function} next - Continue only after all checks succeed
 * @param {boolean} financial - Require POST, CSRF and endpoint preflight
 */
function guardRequest(req, res, next, financial) {
    try {
        if (request.isHttpSecure() !== true || session.isUserAuthenticated() !== true) {
            rejectRequest.call(this, req, res, 403);
            return;
        }
        var CSRFProtection = require('dw/web/CSRFProtection');
        if (financial && (request.httpMethod !== 'POST' || CSRFProtection.validateRequest() !== true)) {
            rejectRequest.call(this, req, res, 403);
            return;
        }
        var params = request.httpParameterMap;
        var order = getValidatedOrder(financial ? params.order_id.stringValue : params.order_no.stringValue);
        if (!order) {
            rejectRequest.call(this, req, res, 404);
            return;
        }
        if (financial && !isServiceURLAllowed(order)) {
            rejectRequest.call(this, req, res, 403);
            return;
        }
        var csrf = { tokenName: CSRFProtection.getTokenName(), token: CSRFProtection.generateToken() };
        if (!csrf.tokenName || !csrf.token) {
            rejectRequest.call(this, req, res, 403);
            return;
        }
        res.setViewData({ cscOrder: order, csrf: csrf });
    } catch (e) {
        rejectRequest.call(this, req, res, 403);
        return;
    }
    next();
}

/**
 * Guard a CSC display route.
 * @param {Object} req - SFRA request
 * @param {Object} res - SFRA response
 * @param {Function} next - Next middleware
 */
function validateRequest(req, res, next) {
    guardRequest.call(this, req, res, next, false);
}

/**
 * Guard a CSC financial route.
 * @param {Object} req - SFRA request
 * @param {Object} res - SFRA response
 * @param {Function} next - Next middleware
 */
function validateFinancialRequest(req, res, next) {
    guardRequest.call(this, req, res, next, true);
}

/**
* Helper function for partial settling order
* @param {string} orderID - order number
* @param {integer} settleAmount - settleAmount
* @param {integer} partialSettleAmount - partialSettleAmount
* @param {string} currency - currency
* @param {string} trackingID - trackingID
* @param {string} shipmentNo - shipmentNo
* @return {Object} returns an result object
*/
function partialCapture(orderID, settleAmount, partialSettleAmount, currency, trackingID, shipmentNo) {
    var order = getValidatedOrder(orderID);
    if (!order) {
        return { error: true, success: false };
    }
    var result;
    result = serviceFacade.cscPartialCapture(orderID, settleAmount, partialSettleAmount, currency, trackingID, shipmentNo);
    if (result.success) {
        Transaction.wrap(function () {
            order.custom.wpgPartialSettleAmount = (partialSettleAmount + settleAmount) / 100;
            order.custom.WorldpayLastEvent = worldpayConstants.PARTIAL;
        });
    }
    return result;
}

/**
* Helper function for partial settling order
* @param {string} orderID - order number
* @param {integer} settleAmount - settleAmount
* @param {integer} partialRefundAmount - partialRefundAmount
* @param {string} currency - currency
* @param {string} shipmentNo - shipmentNo
* @return {Object} returns an result object
*/
function partialRefund(orderID, settleAmount, partialRefundAmount, currency, shipmentNo) {
    var order = getValidatedOrder(orderID);
    if (!order) {
        return { error: true, success: false };
    }
    var result;
    result = serviceFacade.cscPartialRefund(orderID, settleAmount, currency, shipmentNo);
    if (result.success) {
        Transaction.wrap(function () {
            order.custom.wpgPartialRefundAmount = (partialRefundAmount + settleAmount) / 100;
            order.custom.WorldpayLastEvent = worldpayConstants.REFUND;
            order.custom.refundedInCsc = true;
        });
    }
    return result;
}

/**
* Helper function for Cancelling order
* @param {string} orderNumber - order number
* @return {Object} returns an result object
*/
function cancelOrder(orderNumber) {
    var order = getValidatedOrder(orderNumber);
    if (!order) {
        return { error: true, success: false };
    }
    var result;
    result = serviceFacade.cscCancel(orderNumber);
    if (result.success) {
        Transaction.wrap(function () {
            order.custom.WorldpayLastEvent = 'cancelled';
        });
    }
    return result;
}

/**
* Helper function for void sale request
* @param {string} orderNumber - order number
* @return {Object} returns an result object
*/
function voidSale(orderNumber) {
    var checkoutHelper = require('*/cartridge/scripts/checkout/checkoutHelpers');
    var result;
    var order = getValidatedOrder(orderNumber);
    if (!order) {
        var Logger = require('dw/system/Logger');
        Logger.getLogger('worldpay').error('authorize : Invalid Order');
        return result;
    }
    var piObject = checkoutHelper.getPaypaymentInstruments(order);
    result = serviceFacade.voidSaleService(order, piObject.paymentMthd);
    if (order.custom.WorldpayLastEvent && result.response.lastEvent === worldpayConstants.VOIDED) {
        Transaction.wrap(function () {
            order.custom.WorldpayLastEvent = worldpayConstants.VOIDED;
        });
    }
    return result;
}
/**
* Helper function for finding the hour difference between order creation time and current time
* @param {string} orderNumber - order number
* @return {Object} returns an hourDifference object
*/
function getHourDifference(orderNumber) {
    var order = getValidatedOrder(orderNumber);
    if (!order) {
        return null;
    }
    var orderCreationDate = order.creationDate;
    var orderCreationHour = new Date(orderCreationDate).getTime();
    var currentHour = new Date().getTime();
    var hourDifference = (currentHour - orderCreationHour) / 1000;
    hourDifference /= (60 * 60);
    return hourDifference;
}
/**
 * provide a partial capture only for few payment method.
 * @param{string} paymentMethod - selected payment payment
 *  @return {boolean} returns an boolean
 */
function partialCaptureAllowedMethods(paymentMethod) {
    switch (paymentMethod) {
        case 'CREDIT_CARD':
        case 'KLARNA_PAYNOW-SSL':
        case 'KLARNA_SLICEIT-SSL':
        case 'KLARNA_PAYLATER-SSL':
        case 'Worldpay':
        case 'PAYPAL-EXPRESS':
        case 'PAYPAL-SSL':
        case 'PAYWITHGOOGLE-SSL':
        case 'DW_APPLE_PAY':
            return true;
        default:
            return false;
    }
}
/**
 * return true if payment method doesnot support partial capture.
 * @param{string} paymentMethod - selected payment payment
 *  @return {boolean} returns an boolean
 */
function isCaptureAllowed(paymentMethod) {
    switch (paymentMethod) {
        case 'ALIPAYMOBILE-SSL':
        case 'ALIPAY-SSL':
        case 'ACH_DIRECT_DEBIT-SSL':
        case 'SEPA_DIRECT_DEBIT-SSL':
            return false;
        default:
            return true;
    }
}
/**
 * return true if payment method doesnot support refund.
 * @param{string} paymentMethod - selected payment payment
 *  @return {boolean} returns an boolean
 */
function isRefundAllowed(paymentMethod) {
    switch (paymentMethod) {
        case 'KONBINI-SSL':
        case 'MISTERCASH-SSL':
            return false;
        default:
            return true;
    }
}


module.exports = {
    validateRequest: validateRequest,
    validateFinancialRequest: validateFinancialRequest,
    getValidatedOrder: getValidatedOrder,
    isServiceURLAllowed: isServiceURLAllowed,
    voidSale: voidSale,
    getHourDifference: getHourDifference,
    partialCapture: partialCapture,
    partialRefund: partialRefund,
    cancelOrder: cancelOrder,
    partialCaptureAllowedMethods: partialCaptureAllowedMethods,
    isCaptureAllowed: isCaptureAllowed,
    isRefundAllowed: isRefundAllowed
};
