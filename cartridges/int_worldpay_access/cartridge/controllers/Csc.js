'use strict';

const server = require('server');
const cscHelpers = require('*/cartridge/scripts/helpers/cscHelpers');
const OrderMgr = require('dw/order/OrderMgr');

/**
 * CancelOrder - Business Manager menu action for canceling orders
 * This method handles the order cancel functionality called from Business Manager
*/
server.get('QueryOrderLinkCancel', cscHelpers.validateRequest, function (req, res, next) {
    const params = req.httpParameterMap;
    const orderID = params.order_no.stringValue;
    const order = cscHelpers.getValidatedOrder(orderID, false);
    if (!order) {
        res.render('/csc/error', { orderID: orderID, errorMessage: 'Order not found' });
        next();
        return;
    }

    const paymentStatusResult = cscHelpers.resolveCardAction(order, 'cancel');
    if (paymentStatusResult.error || !paymentStatusResult.href) {
        res.render('/csc/error', {
            orderID: orderID,
            errorMessage: 'Failed to query payment status'
        });
        next();
        return;
    }

    if (paymentStatusResult.status === 'authorizationRequested' ||
        paymentStatusResult.status === 'authorizationSucceeded'
    ) {
        res.render('/csc/cancelOrder', {
            success: true,
            orderID: orderID,
            paymentStatus: paymentStatusResult.status,
            message: 'Payment status retrieved successfully'
        });
    } else {
        res.render('/csc/cancelOrder', {
            success: false,
            orderID: orderID,
            paymentStatus: paymentStatusResult.status,
            message: 'Payment cannot be canceled in its current state'
        });
    }

    next();
});

/**
 * PartialCancelOrder - Business Manager menu action for partially canceling orders
 * This method handles the order partial cancel functionality called from Business Manager
*/
server.get('QueryOrderLinkPartialCancel', cscHelpers.validateRequest, function (req, res, next) {
    const params = req.httpParameterMap;
    const orderID = params.order_no.stringValue;
    const order = cscHelpers.getValidatedOrder(orderID, false);
    if (!order) {
        res.render('/csc/error', { orderID: orderID, errorMessage: 'Order not found' });
        return next();
    }

    const paymentStatusResult = cscHelpers.resolveCardAction(order, 'partialCancel');
    if (paymentStatusResult.error || !paymentStatusResult.href) {
        res.render('/csc/error', {
            orderID: orderID,
            errorMessage: 'Failed to query payment status'
        });
        return next();
    }

    const paymentDetails = paymentStatusResult.raw || {};
    const value = paymentDetails.value || {};
    let currency = value.currency || null;
    const amountMinor = value.amount;
    const amountMajor = typeof amountMinor === 'number'
        ? (amountMinor / 100).toFixed(2)
        : null;

    if (!currency && order && order.getTotalGrossPrice()) {
        currency = order.getTotalGrossPrice().getCurrencyCode();
    }

    const canPartialCancel =
        paymentStatusResult.status === 'authorizationRequested' ||
        paymentStatusResult.status === 'authorizationSucceeded';

    let lineItems = [];
    if (order) {
        const plis = order.getProductLineItems().toArray();
        lineItems = plis.map(function (pli) {
            const product = pli.product;
            let imageURL = null;
            if (product) {
                const img = product.getImage('small', 0) || product.getImage('medium', 0);
                if (img) {
                    imageURL = img.getAbsURL().toString();
                }
            }

            const money = pli.getAdjustedGrossPrice() || pli.getGrossPrice();
            const lineTotalMajor = money ? money.value.toFixed(2) : null;

            return {
                uuid: pli.UUID,
                productID: pli.productID,
                name: pli.productName,
                quantity: pli.quantity && pli.quantity.value,
                lineTotalMajor: lineTotalMajor,
                imageURL: imageURL
            };
        });
    }

    res.render('/csc/partialCancelOrder', {
        success: canPartialCancel,
        orderID: orderID,
        paymentStatus: paymentStatusResult.status,
        message: canPartialCancel
            ? 'Payment status retrieved successfully'
            : 'Payment cannot be partially canceled in its current state',
        currency: currency,
        totalAmount: amountMajor,
        lineItems: lineItems
    });

    return next();
});

server.post('CancelOrder', cscHelpers.validateFinancialRequest, function (req, res, next) {
    const Transaction = require('dw/system/Transaction');

    const { postCancelRequest } = require('*/cartridge/scripts/service/paymentQueries');
    const params = req.httpParameterMap;
    const orderNo = params.order_no && params.order_no.stringValue;
    const order = cscHelpers.getValidatedOrder(orderNo, false);
    if (!order) {
        res.render('/csc/error', { errorMessage: 'Order not found' });
        return next();
    }
    const action = cscHelpers.resolveCardAction(order, 'cancel');
    if (action.error || !action.href) {
        res.render('/csc/error', { errorMessage: 'Failed to query cancel action' });
        return next();
    }

    const cancelRequest = postCancelRequest(action.href);
    if (cancelRequest.error) {
        res.render('/csc/error', { errorMessage: 'Failed to cancel the payment' });
        return next();
    }

    try {
        if (order) {
            var status = Transaction.wrap(function () {
                return OrderMgr.cancelOrder(order);
            });
            if (!status || status.isError()) {
                res.render('/csc/error', { errorMessage: 'Payment canceled, but order cancel failed' });
                return next();
            }
        }
    } catch (e) {
        return next();
    }

    res.json({ success: true });
    return next();
});

server.post('PartialCancelOrder', cscHelpers.validateFinancialRequest, function (req, res, next) {
    const paymentQueries = require('*/cartridge/scripts/service/paymentQueries');
    const AwpPartialCancel = require('*/cartridge/scripts/helpers/csc/partialCancelHelper');

    let params = req.httpParameterMap;

    let orderNo = params.order_no && params.order_no.stringValue;
    let order = cscHelpers.getValidatedOrder(orderNo, false);
    if (!order) {
        res.json({ success: false, message: 'Order not found' });
        return next();
    }
    const action = cscHelpers.resolveCardAction(order, 'partialCancel');
    if (action.error || !action.href) {
        res.json({ success: false, message: 'Failed to query partial cancel action' });
        return next();
    }
    const currency = order.getTotalGrossPrice().getCurrencyCode();

    /**
     * Calls the partial cancel request service with the provided parameters.
     * @param {string} hrefPath - The partial cancel endpoint path.
     * @param {number} amountMinor - The amount to cancel in minor units.
     * @param {string} curr - The currency code.
     * @param {string} reference - The reference for the partial cancel.
     * @returns {Object} The result of the partial cancel request.
     */
    function partialCancelFn(hrefPath, amountMinor, curr, reference) {
        return paymentQueries.postPartialCancelRequest(hrefPath, amountMinor, curr, reference);
    }

    let result = AwpPartialCancel.handlePartialCancel(
        order,
        params,
        action.href,
        currency,
        partialCancelFn
    );

    res.json({
        success: result.success,
        message: result.message
    });
    return next();
});


module.exports = server.exports();
