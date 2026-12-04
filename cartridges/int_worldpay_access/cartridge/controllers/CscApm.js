'use strict';

var server = require('server');
var Resource = require('dw/web/Resource');
const cscHelpers = require('*/cartridge/scripts/helpers/cscHelpers');

/**
 * Renders the standard CSC error template.
 * @param {Object} res - SFRA response.
 * @param {string} orderNo - SFCC order number.
 * @param {string} messageKey - Resource message key.
 */
function renderError(res, orderNo, messageKey) {
    res.render('/csc/error', {
        orderID: orderNo,
        errorMessage: Resource.msg(messageKey, 'worldpaybm', null)
    });
}

/**
 * Gets an order's currency code.
 * @param {dw.order.Order} order - SFCC order.
 * @returns {string} ISO currency code.
 */
function getCurrency(order) {
    const total = order && order.getTotalGrossPrice ? order.getTotalGrossPrice() : null;
    return total && total.getCurrencyCode ? String(total.getCurrencyCode()) : '';
}

server.get('Manage', cscHelpers.validateRequest, function (req, res, next) {
    const orderNo = req.httpParameterMap.order_no.stringValue;
    const order = cscHelpers.getValidatedOrder(orderNo, true);
    const apmCscHelper = require('*/cartridge/scripts/helpers/apmCscHelper');

    if (!order) {
        renderError(res, orderNo, 'csc.error.order.notfound');
        return next();
    }
    if (!apmCscHelper.isApmOrder(order)) {
        renderError(res, orderNo, 'csc.apm.error.not.apm.order');
        return next();
    }

    const queryResult = apmCscHelper.queryPayment(order);
    if (queryResult.error) {
        renderError(res, orderNo, queryResult.reason === 'missing-payment-id'
            ? 'csc.apm.error.missing.payment.id'
            : 'csc.apm.error.query');
        return next();
    }

    res.render('/csc/manageApmPayment', {
        orderID: orderNo,
        paymentId: queryResult.paymentId,
        lastEvent: queryResult.lastEvent,
        actions: {
            settle: !!queryResult.actions.settle,
            reverse: !!queryResult.actions.reverse,
            partialReverse: !!queryResult.actions.partialReverse
        },
        currency: getCurrency(order)
    });
    return next();
});

server.post('Execute', cscHelpers.validateFinancialRequest, function (req, res, next) {
    const params = req.httpParameterMap;
    const orderNo = params.order_no && params.order_no.stringValue;
    const actionName = params.action && params.action.stringValue;
    const order = cscHelpers.getValidatedOrder(orderNo, true);
    const apmCscHelper = require('*/cartridge/scripts/helpers/apmCscHelper');

    if (!order) {
        renderError(res, orderNo, 'csc.error.order.notfound');
        return next();
    }
    if (!apmCscHelper.isApmOrder(order)) {
        renderError(res, orderNo, 'csc.apm.error.not.apm.order');
        return next();
    }
    if (['settle', 'reverse', 'partialReverse'].indexOf(actionName) < 0) {
        renderError(res, orderNo, 'csc.apm.error.invalid.action');
        return next();
    }

    // Query again immediately before execution so Worldpay remains the source of truth.
    const queryResult = apmCscHelper.queryPayment(order);
    if (queryResult.error) {
        renderError(res, orderNo, 'csc.apm.error.query');
        return next();
    }

    const action = queryResult.actions[actionName];
    if (!action || !action.href) {
        renderError(res, orderNo, 'csc.apm.error.action.unavailable');
        return next();
    }

    let requestBody = null;
    if (actionName === 'partialReverse') {
        const amount = params.amount && params.amount.stringValue;
        const currency = getCurrency(order);
        const exponent = apmCscHelper.getCurrencyExponent(currency);
        const amountMinor = apmCscHelper.toMinorUnits(amount, exponent);
        const total = order.getTotalGrossPrice();
        const totalMinor = apmCscHelper.toMinorUnits(String(total.value), exponent);

        if (!amountMinor || !totalMinor || amountMinor > totalMinor) {
            renderError(res, orderNo, 'csc.apm.error.invalid.amount');
            return next();
        }

        requestBody = {
            reference: apmCscHelper.getReference(order),
            value: {
                amount: amountMinor,
                currency: currency
            }
        };
    }

    const result = require('*/cartridge/scripts/service/apmPaymentManagement').postAction({
        paymentHrefPath: action.href,
        paymentId: queryResult.paymentId,
        requestBody: requestBody,
        orderNo: orderNo,
        actionType: actionName
    });

    if (result.error) {
        renderError(res, orderNo, 'csc.apm.error.action.failed');
        return next();
    }

    res.render('/csc/successNotification', {
        message: Resource.msg('csc.apm.success.' + actionName.toLowerCase(), 'worldpaybm', null)
    });
    return next();
});

module.exports = server.exports();
