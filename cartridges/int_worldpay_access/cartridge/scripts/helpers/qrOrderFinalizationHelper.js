'use strict';

var Order = require('dw/order/Order');
var Transaction = require('dw/system/Transaction');
var checkoutHelpers = require('*/cartridge/scripts/checkout/checkoutHelpers');
var awpConstants = require('*/cartridge/scripts/common/awpConstants');

/**
 * Determines whether an order uses the Worldpay APM payment instrument.
 * @param {dw.order.Order} order - Order to inspect.
 * @returns {boolean} Whether this is a Worldpay APM order.
 */
function isApmOrder(order) {
    return !!(order && !order.getPaymentInstruments(awpConstants.WORLDPAY_APM).empty);
}

/**
 * Idempotently moves a trusted-paid QR order from CREATED to placed. A failed
 * placement remains CREATED so polling, notifications, or the recovery job can
 * retry without recreating or reauthorizing the payment.
 * @param {dw.order.Order} order - Paid QR order.
 * @returns {{error: boolean, alreadyPlaced: boolean}} Finalization result.
 */
function finalizePaidOrder(order) {
    if (!isApmOrder(order)) return { error: true, alreadyPlaced: false };

    var orderRef = order;
    var placement = checkoutHelpers.placeOrder(order, true);
    if (placement.error) {
        Transaction.wrap(function () {
            orderRef.custom.awpApmFinalizationError = true;
        });
        return { error: true, alreadyPlaced: !!placement.alreadyPlaced };
    }

    Transaction.wrap(function () {
        orderRef.custom.awpApmFinalizationError = false;
        if (orderRef.status.value !== Order.ORDER_STATUS_CREATED) {
            orderRef.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
        }
    });
    return { error: false, alreadyPlaced: !!placement.alreadyPlaced };
}

module.exports = {
    isApmOrder: isApmOrder,
    finalizePaidOrder: finalizePaidOrder
};
