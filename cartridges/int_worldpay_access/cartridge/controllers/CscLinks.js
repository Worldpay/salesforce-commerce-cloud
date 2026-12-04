'use strict';

var server = require('server');
var Resource = require('dw/web/Resource');

const {
    getAccessRequestTypeFromRequestId,
    getFormTemplate,
    validateRequest,
    getValidatedOrder,
    resolveCardAction
} = require('*/cartridge/scripts/helpers/cscHelpers');

/**
 * Retrieves payment details and action-specific href for processing payment actions
 * @param {Object} req - The request object
 * @param {'refund' | 'settle' | 'partialSettle' | 'partialRefund'} actionType - The action type ('refund' or 'settle')
 * @returns {Object} Object containing success status, data, or error information
 */
function getPaymentActionsDetails(req, actionType) {
    const params = req.httpParameterMap;
    const orderID = params.order_no.stringValue;
    const order = getValidatedOrder(orderID, false);
    if (!order) {
        return {
            success: false,
            errorMessage: Resource.msg('csc.error.order.notfound', 'worldpaybm', null),
            orderID: orderID
        };
    }

    const paymentStatusResult = resolveCardAction(order, actionType);
    if (paymentStatusResult.error || !paymentStatusResult.href) {
        return {
            success: false,
            errorMessage: Resource.msg('csc.error.query.payment.status', 'worldpaybm', null),
            orderID: orderID
        };
    }

    if (order && order.custom.partialPending) {
        return {
            success: false,
            errorMessage: Resource.msgf('csc.error.partial.pending', 'worldpaybm', null, actionType.charAt(0).toUpperCase() + actionType.slice(1)),
            orderID: orderID
        };
    }

    return {
        success: true,
        orderID: orderID,
        paymentStatus: paymentStatusResult.status,
        actionType: actionType,
        currency: order.getTotalGrossPrice().getCurrencyCode()
    };
}

server.get('Get', validateRequest, function (req, res, next) {
    const params = req.httpParameterMap;
    const accessRequestType = params.accessReqType ? params.accessReqType.intValue : null;
    const requestType = getAccessRequestTypeFromRequestId(
        accessRequestType
    );

    if (!requestType) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.invalid.access.request.type', 'worldpaybm', null)
        });
        next();
        return;
    }

    const result = getPaymentActionsDetails(req, requestType);

    if (!result.success) {
        res.render('/csc/error', {
            orderID: result.orderID,
            errorMessage: result.errorMessage
        });
        next();
        return;
    }
    const template = getFormTemplate(requestType);
    res.render(template, {
        success: true,
        orderID: result.orderID,
        paymentStatus: result.paymentStatus,
        message: Resource.msg('csc.success.payment.status.retrieved', 'worldpaybm', null),
        currency: result.currency
    });

    next();
});

module.exports = server.exports();
