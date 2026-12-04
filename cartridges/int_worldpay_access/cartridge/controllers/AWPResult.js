/* global session */
/* eslint-disable no-underscore-dangle */

'use strict';

const server = require('server');
const URLUtils = require('dw/web/URLUtils');
const OrderMgr = require('dw/order/OrderMgr');
const Order = require('dw/order/Order');
const Resource = require('dw/web/Resource');
const Logger = require('dw/system/Logger');
const Transaction = require('dw/system/Transaction');

const facade = require('*/cartridge/scripts/service/serviceFacade');
const qrApmHelper = require('*/cartridge/scripts/helpers/qrApmHelper');

/**
 * Extracts the HPP payment status from payment-query details.
 * @param {Object|null} details - Worldpay payment-query resource.
 * @returns {string|null} Uppercase payment status, or null when unavailable.
 */
function extractWPStatus(details) {
    if (!details) return null;

    const outcomeStatus = details.outcome && (details.outcome.paymentStatus || details.outcome.status);
    if (outcomeStatus) return String(outcomeStatus).toUpperCase();

    const flatStatus = details.paymentStatus || details.status;
    if (flatStatus) return String(flatStatus).toUpperCase();

    const eventStatuses = {
        authorizationsucceeded: 'AUTHORIZED',
        authorizationcompleted: 'AUTHORIZED',
        settlementrequested: 'CAPTURE_REQUESTED',
        settlementrequestsubmitted: 'CAPTURE_REQUESTED',
        settlementapproved: 'CAPTURED',
        settlementprocessed: 'SETTLED'
    };
    const lastStatus = eventStatuses[String(details.lastEvent || '').toLowerCase()];
    if (lastStatus) return lastStatus;

    const weights = { AUTHORIZED: 1, CAPTURE_REQUESTED: 2, CAPTURED: 3, SETTLED: 3 };
    let bestStatus = null;
    let bestWeight = 0;
    if (Array.isArray(details.events)) {
        details.events.forEach(function (event) {
            const status = eventStatuses[String(event && event.eventName || '').toLowerCase()];
            const weight = weights[status] || 0;
            if (weight > bestWeight) {
                bestStatus = status;
                bestWeight = weight;
            }
        });
    }
    if (bestStatus) return bestStatus;

    return details.issuer && details.issuer.authorizationCode ? 'AUTHORIZED' : null;
}


/**
 * Retrieves an order object from the request querystring parameters.
 * @param {dw.system.Request} req - The request object containing querystring parameters.
 * @returns {{order: (dw.order.Order|null), orderNo: string, token: string}} The order, order number, and token.
 */
function getOrderFromQuery(req) {
    const orderNo = req.querystring.orderNo;
    const token = req.querystring.token;
    if (!orderNo || !token) return { order: null, orderNo: orderNo, token: token };
    const order = OrderMgr.getOrder(orderNo, token);
    return { order: order, orderNo: orderNo, token: token };
}

server.get('Success', server.middleware.https, function (req, res, next) {
    const ord = getOrderFromQuery(req);
    if (!ord.order) {
        res.redirect(URLUtils.url('Cart-Show', 'placeerror', 'Order not found'));
        return next();
    }
    res.render('checkout/confirmation/processing', {
        orderNo: ord.orderNo,
        token: ord.token,
        isPending: true,
        checkUrl: URLUtils.url('AWPResult-Check').toString()
    });
    return next();
});

server.get('Pending', server.middleware.https, function (req, res, next) {
    const ord = getOrderFromQuery(req);
    if (!ord.order) {
        res.redirect(URLUtils.url('Cart-Show', 'placeerror', 'Order not found'));
        return next();
    }
    res.render('checkout/confirmation/processing', {
        orderNo: ord.orderNo,
        token: ord.token,
        isPending: true,
        checkUrl: String(session.privacy.awpQrOrderNo || '') === String(ord.order.orderNo)
            ? URLUtils.url('WorldpayAPM-GetQrPaymentStatus').toString()
            : URLUtils.url('AWPResult-Check').toString()
    });
    return next();
});

/**
 * Handles negative payment result scenarios by failing the order and redirecting to the appropriate error page.
 * @param {Object} req - The request object.
 * @param {Object} res - The response object.
 * @param {Function} next - The next middleware function.
 * @param {string} message - The error message to display.
 * @returns {void} Returns nothing.
 */
function handleNegativeResult(req, res, next, message) {
    const ord = getOrderFromQuery(req);
    if (!ord.order) {
        res.redirect(URLUtils.url('Cart-Show', 'placeerror', 'Order not found'));
        return next();
    }

    const querystringParams = req.querystring;
    Logger.getLogger('awp').error('Failed HPP payment {0}', JSON.stringify(querystringParams));

    if (ord.order.status.value !== Order.ORDER_STATUS_FAILED && ord.order.status.value !== Order.ORDER_STATUS_CANCELLED) {
        try {
            Transaction.wrap(function () {
                OrderMgr.failOrder(ord.order, true);
            });
        } catch (e) {
            Logger.getLogger('awp').warn('Fail order on negative result failed: {0}', e);
        }
    }

    res.redirect(URLUtils.url('Checkout-Begin', 'stage', 'placeOrder', 'placeerror', message));
    return next();
}

server.get('Cancel', server.middleware.https, function (req, res, next) {
    return handleNegativeResult(req, res, next, Resource.msg('awp.cancelled', 'worldpay', null));
});

server.get('Error', server.middleware.https, function (req, res, next) {
    return handleNegativeResult(req, res, next, Resource.msg('awp.error', 'worldpay', null));
});

server.get('Expiry', server.middleware.https, function (req, res, next) {
    return handleNegativeResult(req, res, next, Resource.msg('awp.expired', 'worldpay', null));
});

server.get('Failure', server.middleware.https, function (req, res, next) {
    
    return handleNegativeResult(req, res, next, Resource.msg('awp.failed', 'worldpay', null));
});

/**
 * Checks whether an order contains a Worldpay APM payment instrument.
 * @param {dw.order.Order|null} order - The order to inspect.
 * @returns {boolean} True if the order has at least one Worldpay APM instrument;
 * false if the order is absent or the lookup fails.
 */
function isApmOrder(order) {
    if (!order) return false;

    try {
        const instruments = order.getPaymentInstruments('WORLDPAY_APM');
        return !!instruments && !instruments.empty;
    } catch (e) {
        Logger.getLogger('awp').error('Error checking if order is APM: {0}', e);
        return false;
    }
}

server.get('Check', server.middleware.https, function (req, res, next) {
    const ord = getOrderFromQuery(req);
    const orderNo = ord.orderNo;
    const order = ord.order;

    if (!order) { res.json({ error: true, reason: 'order' }); return next(); }

    const apmOrder = isApmOrder(order);
    const paymentId = order.custom && order.custom.awpPaymentId
        ? String(order.custom.awpPaymentId)
        : '';
    if (!paymentId && apmOrder) {
        Logger.getLogger('awp').error('AWPResult.Check: missing payment ID for APM order {0}', orderNo);
        res.json({ error: true, reason: 'payment' });
        return next();
    }

    let q;
    try {
        if (apmOrder) {
            q = facade.queryApmPayment(paymentId);
        } else {
            const transactionReference = order.custom && order.custom.latestTransactionReference
                ? String(order.custom.latestTransactionReference)
                : orderNo;
            q = facade.queryPaymentStatus(transactionReference);
        }
    } catch (e) {
        Logger.getLogger('awp').error('AWPResult.Check: exception querying payment for order {0} (APM={1}): {2}', orderNo, apmOrder, e);
        res.json({ error: true, reason: 'service' });
        return next();
    }

    if (!q || q.error) {
        res.json({ error: false, ready: false, retryable: true, reason: 'service' });
        return next();
    }

    if (q.retryable) {
        res.json({ error: false, ready: false, retryable: true });
        return next();
    }

    let checkoutState;
    if (apmOrder) {
        checkoutState = qrApmHelper.getCheckoutState(q.normalizedStatus, q.object);
    } else {
        const status = extractWPStatus(q.raw) || String(q.status || '').toUpperCase();
        const approvedStatuses = ['AUTHORIZED', 'AUTHORISED', 'CAPTURE_REQUESTED', 'CAPTURED', 'SETTLED', 'SUCCESS', 'APPROVED'];
        checkoutState = approvedStatuses.indexOf(status) > -1 ? 'paid' : 'pending';
    }

    if (checkoutState === 'failed' || checkoutState === 'expired') {
        res.json({
            error: true,
            ready: false,
            continueUrl: URLUtils.url(
                checkoutState === 'expired' ? 'AWPResult-Expiry' : 'AWPResult-Failure',
                'orderNo', order.orderNo,
                'token', order.orderToken
            ).toString()
        });
        return next();
    }

    if (checkoutState !== 'paid') {
        res.json({ error: false, ready: false });
        return next();
    }

    const confirmUrl = URLUtils.url('Order-AWPConfirm',
        'orderID', order.orderNo,
        'orderToken', order.orderToken
    ).toString();

    res.json({
        error: false,
        ready: true,
        approved: true, 
        orderID: order.orderNo,
        orderToken: order.orderToken,
        continueUrl: confirmUrl
    });
    return next();
});

server.get('ApmResult', server.middleware.https, function (req, res, next) {
    const ord = getOrderFromQuery(req);
    const result = String(req.querystring.result || '').toLowerCase();

    session.privacy.awpApmRedirectUrl = '';
    session.privacy.awpApmRedirectOrderNo = '';

    if (!ord.order) {
        res.redirect(URLUtils.url('Cart-Show', 'placeerror', 'Order not found'));
        return next();
    }

    if (result === 'cancel') {
        return handleNegativeResult(req, res, next, Resource.msg('awp.cancelled', 'worldpay', null));
    }

    if (result === 'failure') {
        return handleNegativeResult(req, res, next, Resource.msg('awp.failed', 'worldpay', null));
    }

    if (result !== 'success' && result !== 'pending') {
        return handleNegativeResult(req, res, next, Resource.msg('awp.error', 'worldpay', null));
    }

    res.redirect(URLUtils.url(
        'Order-AWPConfirm',
        'orderID', ord.order.orderNo,
        'orderToken', ord.order.orderToken
    ));
    return next();
});

module.exports = server.exports();
