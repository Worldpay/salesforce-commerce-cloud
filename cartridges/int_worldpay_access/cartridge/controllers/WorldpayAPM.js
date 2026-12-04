/* global session */
/* eslint-disable no-underscore-dangle, require-jsdoc, no-param-reassign */

'use strict';

const server = require('server');
const BasketMgr = require('dw/order/BasketMgr');
const OrderMgr = require('dw/order/OrderMgr');
const Order = require('dw/order/Order');
const PaymentMgr = require('dw/order/PaymentMgr');
const Resource = require('dw/web/Resource');
const Transaction = require('dw/system/Transaction');
const URLUtils = require('dw/web/URLUtils');
const Logger = require('dw/system/Logger');
const Site = require('dw/system/Site');

const csrfProtection = require('*/cartridge/scripts/middleware/csrf');
const awpConstants = require('*/cartridge/scripts/common/awpConstants');
const checkoutHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
const serviceFacade = require('*/cartridge/scripts/service/serviceFacade');
const qrApmHelper = require('*/cartridge/scripts/helpers/qrApmHelper');
const qrOrderFinalizationHelper = require('*/cartridge/scripts/helpers/qrOrderFinalizationHelper');

function requestValue(req, name) {
    if (req.form && req.form[name] !== undefined) return String(req.form[name] || '').trim();
    if (req.httpParameterMap && req.httpParameterMap[name] && req.httpParameterMap[name].value) {
        return String(req.httpParameterMap[name].stringValue || '').trim();
    }
    return '';
}

function getApmInstrument(container) {
    if (!container) return null;
    try {
        const iterator = container.getPaymentInstruments(awpConstants.WORLDPAY_APM).iterator();
        return iterator.hasNext() ? iterator.next() : null;
    } catch (e) {
        return null;
    }
}

function ensureApmInstrument(basket, sessionHref) {
    let instrument = getApmInstrument(basket);

    Transaction.wrap(function () {
        if (!instrument) {
            basket.removeAllPaymentInstruments();
            instrument = basket.createPaymentInstrument(
                awpConstants.WORLDPAY_APM,
                basket.totalGrossPrice
            );
        }

        instrument.custom.awpSessionHref = sessionHref;
    });

    return instrument;
}

function getAllowedQrMethods() {
    const config = require('*/cartridge/scripts/worldpay/apm/apmConfig');
    return config.getActivePaymentMethodPartitions().apmMethods.map(function (paymentMethod) {
        return paymentMethod && paymentMethod.custom && paymentMethod.custom.worldpayAPMCode
            ? String(paymentMethod.custom.worldpayAPMCode).toLowerCase()
            : '';
    }).filter(function (method, index, methods) {
        return qrApmHelper.isQrMethod(method) && methods.indexOf(method) === index;
    });
}

function isValidSessionHref(sessionHref) {
    const match = String(sessionHref || '').match(/^https:\/\/([^/?#]+)\/sessions\/[^/?#]+/i);
    const apmConfig = require('*/cartridge/scripts/worldpay/apm/apmConfig');
    const expectedHost = apmConfig.getEnvironmentHost();

    return !!match && !!expectedHost && match[1].toLowerCase() === expectedHost;
}

function validateBasket(basket) {
    if (!basket || basket.productLineItems.empty || !basket.billingAddress) return false;
    const shipments = basket.getShipments().iterator();
    while (shipments.hasNext()) {
        const shipment = shipments.next();
        if (!shipment.shippingAddress || !shipment.shippingMethod) return false;
    }
    return true;
}

function statusUrl(order) {
    return URLUtils.url(
        'WorldpayAPM-GetQrPaymentStatus',
        'orderNo', order.orderNo,
        'token', order.orderToken
    ).toString();
}

function confirmationUrl(order) {
    return URLUtils.url(
        'Order-AWPConfirm',
        'orderID', order.orderNo,
        'orderToken', order.orderToken
    ).toString();
}

function persistPayment(order, values) {
    Transaction.wrap(function () {
        if (values.paymentId !== undefined) order.custom.awpPaymentId = values.paymentId;
        if (values.finalizationError !== undefined) order.custom.awpApmFinalizationError = values.finalizationError;
    });
}

function resumedStartResponse(order) {
    const response = {
        success: true,
        resumed: true,
        orderNo: order.orderNo,
        statusUrl: statusUrl(order),
        status: order.status.value === Order.ORDER_STATUS_CREATED ? 'pending' : 'paid'
    };
    const continuationRaw = session.privacy.awpQrContinuation
        ? String(session.privacy.awpQrContinuation)
        : '';
    if (continuationRaw && String(session.privacy.awpQrOrderNo || '') === String(order.orderNo)) {
        try {
            response.continuation = JSON.parse(continuationRaw);
        } catch (e) {
            response.continuation = null;
        }
    }
    return response;
}

function getSessionOrder() {
    const orderNo = session.privacy.currentOrderNo ? String(session.privacy.currentOrderNo) : '';
    return orderNo ? OrderMgr.getOrder(orderNo) : null;
}

function finalizePaidQrOrder(order, req) {
    const wasCreated = order.status.value === Order.ORDER_STATUS_CREATED;
    const placement = qrOrderFinalizationHelper.finalizePaidOrder(order);
    if (placement.error) {
        return false;
    }

    if (wasCreated && !placement.alreadyPlaced) {
        checkoutHelpers.sendConfirmationEmail(order, req.locale.id);
    }
    return true;
}

server.post(
    'StartQrPayment',
    server.middleware.https,
    csrfProtection.validateAjaxRequest,
    function (req, res, next) {
        const method = requestValue(req, 'method').toLowerCase();
        const sessionHref = requestValue(req, 'sessionHref');
        const existingOrder = getSessionOrder();

        if (existingOrder && getApmInstrument(existingOrder)
            && String(session.privacy.awpQrOrderNo || '') === String(existingOrder.orderNo)
            && existingOrder.status.value !== Order.ORDER_STATUS_FAILED
            && existingOrder.status.value !== Order.ORDER_STATUS_CANCELLED) {
            res.json(resumedStartResponse(existingOrder));
            return next();
        }

        const basket = BasketMgr.getCurrentBasket();
        const paymentMethod = PaymentMgr.getPaymentMethod(awpConstants.WORLDPAY_APM);
        const processor = paymentMethod && paymentMethod.getPaymentProcessor
            ? paymentMethod.getPaymentProcessor()
            : null;

        if (!Site.getCurrent().getCustomPreferenceValue('WorldpayAPMEnabled')
            || !validateBasket(basket)
            || !processor
            || !qrApmHelper.isQrMethod(method)
            || getAllowedQrMethods().indexOf(method) === -1
            || !isValidSessionHref(sessionHref)) {
            res.json({
                success: false,
                terminal: true,
                message: Resource.msg('checkout.apm.submit.error', 'worldpay', null)
            });
            return next();
        }

        let instrument;
        try {
            instrument = ensureApmInstrument(basket, sessionHref);
        } catch (e) {
            Logger.getLogger('awp').error('StartQrPayment: payment instrument creation failed: {0}', e);
            res.json({
                success: false,
                terminal: true,
                message: Resource.msg('error.technical', 'checkout', null)
            });
            return next();
        }

        let order;
        try {
            Transaction.wrap(function () {
                instrument.custom.awpSessionHref = sessionHref;
                order = OrderMgr.createOrder(basket);
                const orderInstrument = getApmInstrument(order);
                const paymentTransaction = orderInstrument.getPaymentTransaction();
                orderInstrument.custom.awpSessionHref = sessionHref;
                paymentTransaction.setPaymentProcessor(processor);
                paymentTransaction.setTransactionID(order.orderNo);
                order.custom.awpApmFinalizationError = false;
            });
        } catch (e) {
            Logger.getLogger('awp').error('StartQrPayment: order creation failed: {0}', e);
            res.json({ success: false, terminal: true, message: Resource.msg('error.technical', 'checkout', null) });
            return next();
        }

        session.privacy.currentOrderNo = order.orderNo;
        session.privacy.awpQrOrderNo = order.orderNo;
        session.privacy.awpQrContinuation = '';
        const paymentResult = serviceFacade.authorizeApmPayment(order, {
            sessionHref: sessionHref,
            method: method
        });
        const body = paymentResult && paymentResult.object ? paymentResult.object : {};
        const checkoutState = qrApmHelper.getCheckoutState(paymentResult.normalizedStatus, body);
        const continuation = qrApmHelper.normalizeContinuation(method, body);

        persistPayment(order, {
            paymentId: body.paymentId ? String(body.paymentId) : '',
            finalizationError: false
        });

        if (paymentResult.error) {
            // A transport error can be ambiguous. Keep the CREATED order and
            // transaction reference for webhook/job reconciliation.
            res.json({
                success: false,
                retryable: true,
                orderNo: order.orderNo,
                statusUrl: statusUrl(order),
                message: Resource.msg('awp.error', 'worldpay', null)
            });
            return next();
        }

        if (checkoutState === 'failed' || checkoutState === 'expired') {
            Transaction.wrap(function () {
                OrderMgr.failOrder(order, true);
            });
            res.json({ success: false, terminal: true, status: checkoutState });
            return next();
        }

        if (checkoutState === 'paid') {
            if (!finalizePaidQrOrder(order, req)) {
                res.json({
                    success: false,
                    retryable: true,
                    orderNo: order.orderNo,
                    statusUrl: statusUrl(order)
                });
                return next();
            }
            res.json({
                success: true,
                status: 'paid',
                continueUrl: confirmationUrl(order),
                statusUrl: statusUrl(order)
            });
            return next();
        }

        if (checkoutState === 'pending' && !continuation.valid) {
            res.json({
                success: false,
                retryable: true,
                orderNo: order.orderNo,
                statusUrl: statusUrl(order),
                message: Resource.msg('checkout.apm.submit.error', 'worldpay', null)
            });
            return next();
        }

        session.privacy.awpQrOrderNo = order.orderNo;
        session.privacy.awpQrContinuation = JSON.stringify(continuation);

        res.json({
            success: true,
            orderNo: order.orderNo,
            status: checkoutState,
            continuation: continuation,
            statusUrl: statusUrl(order)
        });
        return next();
    }
);

server.get('GetQrPaymentStatus', server.middleware.https, function (req, res, next) {
    const orderNo = req.querystring.orderNo ? String(req.querystring.orderNo) : '';
    const token = req.querystring.token ? String(req.querystring.token) : '';
    const order = orderNo && token ? OrderMgr.getOrder(orderNo, token) : null;

    if (!order || !getApmInstrument(order)) {
        res.json({ success: false, terminal: true, status: 'invalid' });
        return next();
    }

    if ((order.status.value === Order.ORDER_STATUS_NEW
        || order.status.value === Order.ORDER_STATUS_OPEN
        || order.status.value === Order.ORDER_STATUS_COMPLETED)
        && order.paymentStatus.value === Order.PAYMENT_STATUS_PAID) {
        res.json({ success: true, terminal: true, status: 'paid', continueUrl: confirmationUrl(order) });
        return next();
    }

    const paymentId = order.custom.awpPaymentId ? String(order.custom.awpPaymentId) : '';
    if (!paymentId) {
        res.json({ success: true, terminal: false, retryable: true, status: 'unknown' });
        return next();
    }

    const query = serviceFacade.queryApmPayment(paymentId);
    if (!query || query.error || query.retryable) {
        res.json({ success: true, terminal: false, retryable: true, status: 'unknown' });
        return next();
    }

    const checkoutState = qrApmHelper.getCheckoutState(query.normalizedStatus, query.object);

    if (checkoutState === 'paid') {
        if (!finalizePaidQrOrder(order, req)) {
            res.json({ success: true, terminal: false, retryable: true, status: 'finalization_failed' });
            return next();
        }
        session.privacy.awpQrContinuation = '';
        session.privacy.awpQrOrderNo = '';
        res.json({ success: true, terminal: true, status: 'paid', continueUrl: confirmationUrl(order) });
        return next();
    }

    if (checkoutState === 'failed' || checkoutState === 'expired') {
        if (order.status.value === Order.ORDER_STATUS_CREATED) {
            Transaction.wrap(function () {
                OrderMgr.failOrder(order, true);
            });
        }
        session.privacy.awpQrContinuation = '';
        session.privacy.awpQrOrderNo = '';
        res.json({
            success: true,
            terminal: true,
            status: checkoutState,
            continueUrl: URLUtils.url('Checkout-Begin', 'stage', 'payment', 'placeerror',
                Resource.msg(checkoutState === 'expired' ? 'awp.expired' : 'awp.failed', 'worldpay', null)).toString()
        });
        return next();
    }

    res.json({ success: true, terminal: false, status: 'pending' });
    return next();
});

module.exports = server.exports();
