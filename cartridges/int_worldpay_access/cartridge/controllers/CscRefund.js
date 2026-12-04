'use strict';

var server = require('server');
var Resource = require('dw/web/Resource');
const cscHelpers = require('*/cartridge/scripts/helpers/cscHelpers');

server.post('PartialRefundOrder', cscHelpers.validateFinancialRequest, function (req, res, next) {
    const {
        postManagePayment
    } = require('*/cartridge/scripts/service/paymentQueries');
    const { checkPartialAmountValue, updatePendingPartialAmount, toMinorUnits } = require('*/cartridge/scripts/helpers/cscHelpers');
    const params = req.httpParameterMap;
    const refundAmountStr = params.refundAmount.stringValue;
    const orderNo = params.order_no && params.order_no.stringValue;
    const order = cscHelpers.getValidatedOrder(orderNo, false);
    if (!order) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.order.notfound', 'worldpaybm', null)
        });
        next();
        return;
    }
    const currency = order.getTotalGrossPrice().getCurrencyCode();

    const exponent = 2;
    const refundAmountMinor = toMinorUnits(refundAmountStr, exponent);

    const checkAmountValid = checkPartialAmountValue(orderNo, refundAmountMinor, 'refund');

    if (!checkAmountValid) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.partial.settle.invalid', 'worldpaybm', null)
        });
        next();
        return;
    }

    if (order && order.custom.partialPending) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.partial.pending', 'worldpaybm', null)
        });
        next();
        return;
    }

    const action = cscHelpers.resolveCardAction(order, 'partialRefund');
    if (action.error || !action.href) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.query.payment.status', 'worldpaybm', null)
        });
        next();
        return;
    }

    const refundRequest = postManagePayment({
        paymentHrefPath: action.href,
        actionType: 'partialRefund',
        requestBody: {
            "value": {
                "amount": refundAmountMinor,
                "currency": currency
            },
            "reference": "partial-refund-reference-1"
        }
    });

    if (refundRequest.error) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.partial.refund.order', 'worldpaybm', null)
        });
        next();
        return;
    }

    // Add the refunded amount to pending partial refunded amount after successful refund
    updatePendingPartialAmount(orderNo, refundAmountMinor, 'refund');

    res.render('/csc/successNotification', {
        message: Resource.msg('csc.success.partial.refund.order', 'worldpaybm', null)
    });
    next();
});


server.post('RefundOrder', cscHelpers.validateFinancialRequest, function (req, res, next) {
    const { postManagePayment } = require('*/cartridge/scripts/service/paymentQueries');
    const params = req.httpParameterMap;
    const orderNo = params.order_no && params.order_no.stringValue;

    const Transaction = require('dw/system/Transaction');
    const order = cscHelpers.getValidatedOrder(orderNo, false);

    if (!order) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.order.notfound', 'worldpaybm', null)
        });
        next();
        return;
    }

    if (order.custom.partialPending) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.partial.pending', 'worldpaybm', null)
        });
        next();
        return;
    }

    const partialSettled = Number(order.custom.pendingPartialSettledAmount) || 0;
    const partialRefunded = Number(order.custom.pendingPartialRefundedAmount) || 0;

    if (partialSettled > 0 || partialRefunded > 0) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.refund.use.partial', 'worldpaybm', null)
        });
        next();
        return;
    }

    const action = cscHelpers.resolveCardAction(order, 'refund');
    if (action.error || !action.href) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.query.payment.status', 'worldpaybm', null)
        });
        next();
        return;
    }

    const refundRequest = postManagePayment({ paymentHrefPath: action.href, actionType: 'refund', requestBody: null });

    if (refundRequest.error) {
        res.render('/csc/error', {
            errorMessage: Resource.msg('csc.error.refund.order', 'worldpaybm', null)
        });
        next();
        return;
    }

    Transaction.wrap(function () {
        order.custom.partialPending = true;
    });

    res.render('/csc/successNotification', {
        message: Resource.msg('csc.success.refund.order', 'worldpaybm', null)
    });
    next();
});

module.exports = server.exports();
