'use strict';

const Transaction = require('dw/system/Transaction');
const PaymentMgr = require('dw/order/PaymentMgr');
const Logger = require('dw/system/Logger').getLogger('awp');

/**
 * Removes a consumed or malformed persisted event in its own transaction.
 * @param {dw.object.CustomObject} customObject - Consumed event record.
 * @returns {void}
 */
function removeConsumedEvent(customObject) {
    const coHelper = require('*/cartridge/scripts/helpers/notifications/coHelper');
    Transaction.wrap(function () {
        coHelper.remove(customObject);
    });
}

/**
 * Checks if any payment instrument in the order uses Worldpay.
 * @param {dw.order.Order | null} orderObj - Current user's Order
 * @return {boolean} True if Worldpay is used, false otherwise.
 */
function checkWorldpayOrder(orderObj) {
    const WORLDPAY_ORDER_STATUS = require('*/cartridge/scripts/common/constants/index').WORLDPAY_ORDER_STATUS;

    if (!orderObj) return false;

    var paymentInstruments = orderObj.getPaymentInstruments();
    if (!paymentInstruments) return false;

    var paymentInstrumentsArray = paymentInstruments.toArray();
    if (!paymentInstrumentsArray.length) return false;

    return paymentInstrumentsArray.some(function (orderPaymentInstrument) {
        var paymentMethod = PaymentMgr.getPaymentMethod(
            orderPaymentInstrument.getPaymentMethod()
        );
        if (!paymentMethod || !paymentMethod.paymentProcessor) return false;

        Logger.debug(
            orderObj.orderNo +
                ' order token requested : ' +
                (orderPaymentInstrument.custom &&
                    orderPaymentInstrument.custom.wpTokenRequested)
        );
        return paymentMethod.paymentProcessor.ID.equalsIgnoreCase(
            WORLDPAY_ORDER_STATUS.WORLDPAY
        );
    });
}

/**
 * Returns unprocessed notification events in deterministic per-order chronology.
 * Previously processed and permanently malformed records are deleted.
 * @returns {Array} Array of processable notification events.
 */
function getValidNotificationCustomObjects() {
    const coHelper = require('*/cartridge/scripts/helpers/notifications/coHelper');
    const {
        JobResult
    } = require('*/cartridge/scripts/helpers/notifications/mailerHelper');
    const searchResultIterator = coHelper.getAll();
    if (!searchResultIterator) {
        return [];
    }

    var validCustomObjects = [];
    var OrderMgr = require('dw/order/OrderMgr');
    const utils = require('*/cartridge/scripts/common/utils');
    const jobResult = JobResult.getInstance();
    jobResult.totalCount = searchResultIterator.count;
    try {
        while (searchResultIterator.hasNext()) {
            var customObject = searchResultIterator.next();
            if (customObject.custom.processed) {
                removeConsumedEvent(customObject);
                continue; // eslint-disable-line
            }
            var payload = coHelper.readCustomObjectBody(customObject);
            var eventDetails = payload && payload.eventDetails;
            var transactionReference =
                eventDetails && eventDetails.transactionReference;
            var validStructure = payload && payload.eventId &&
                eventDetails && eventDetails.type && transactionReference;
            if (!validStructure || String(payload.eventId) !== String(customObject.custom.ID)) {
                Logger.error(
                    'Poison Worldpay notification event ID: {0}',
                    customObject.custom.ID
                );
                JobResult.addError(
                    'Malformed notification event ID: ' + customObject.custom.ID,
                    null,
                    null
                );
                removeConsumedEvent(customObject);
                continue; // eslint-disable-line
            }

            var orderNo = utils.extractOrderNoFromTransactionReference(
                transactionReference
            );
            Logger.warn(
                'Extracted orderNo={0} from transactionReference={1}',
                orderNo,
                transactionReference
            );
            var order = orderNo ? OrderMgr.getOrder(orderNo) : null;
            if (!order) {
                Logger.warn(
                    'Order not found for eventId={0}, transactionReference={1}; event retained for retry.',
                    payload.eventId,
                    transactionReference
                );
                JobResult.addError(
                    'Missing order for event ID: ' + payload.eventId,
                    orderNo,
                    null
                );
                continue; // eslint-disable-line
            }

            var eventTime = Date.parse(payload.eventTimestamp || '');
            if (Number.isNaN(eventTime)) {
                eventTime = customObject.creationDate.getTime();
            }
            validCustomObjects.push({
                customObject: customObject,
                payload: payload,
                order: order,
                orderNo: orderNo,
                eventTime: eventTime
            });
        }
    } finally {
        searchResultIterator.close();
    }

    validCustomObjects.sort(function (left, right) {
        if (left.orderNo !== right.orderNo) {
            return left.orderNo < right.orderNo ? -1 : 1;
        }
        if (left.eventTime !== right.eventTime) {
            return left.eventTime - right.eventTime;
        }
        return String(left.customObject.custom.ID).localeCompare(
            String(right.customObject.custom.ID)
        );
    });
    return validCustomObjects;
}

/**
 * Handles order amount updates for both refunds and settlements.
 * The caller must provide the surrounding transaction.
 * @param {dw.order.Order} order - The order to update.
 * @param {string} amount - The amount to update.
 * @param {'refund' | 'settle'} type - The type of update: 'refund' or 'settle'.
 * @returns {boolean} Whether the amount was valid and updated.
 */
function handleOrderAmountUpdate(order, amount, type) {
    var currentAmount;
    var attributeName;
    
    if (type === 'refund') {
        currentAmount = Number(order.custom.partialRefundedAmount) || 0;
        attributeName = 'partialRefundedAmount';
    } else if (type === 'settle') {
        currentAmount = Number(order.custom.partialSettledAmount) || 0;
        attributeName = 'partialSettledAmount';
    } else {
        Logger.error('Invalid type provided to handleOrderAmountUpdate: ' + type);
        return false;
    }

    var parsedAmount = parseFloat(amount);
    if (Number.isNaN(parsedAmount)) return false;
    // eslint-disable-next-line no-param-reassign
    order.custom[attributeName] = currentAmount + parsedAmount;
    return true;
}

/**
 * Returns whether an event predates the latest event already applied to an order.
 * @param {dw.order.Order} order - Order being updated.
 * @param {Object} payload - Worldpay event payload.
 * @returns {boolean} True for a stale event.
 */
function isStaleEvent(order, payload) {
    var eventTime = Date.parse(payload.eventTimestamp || '');
    var latestTime = Date.parse(String(order.custom.latestDate || ''));
    return !Number.isNaN(eventTime) && !Number.isNaN(latestTime) && eventTime < latestTime;
}

/**
 * Updates the order with the notification details.
 * @param {dw.order.Order} order - The CC order object to update.
 * @param {Object} notifyOrderBody - The notification body.
 * @returns {boolean} True if update is successful, false otherwise.
 */
function updateOrderWithNotification(order, notifyOrderBody) {
    const Order = require('dw/order/Order');
    const OrderMgr = require('dw/order/OrderMgr');
    const WORLDPAY_ORDER_STATUS = require('*/cartridge/scripts/common/constants/index').WORLDPAY_ORDER_STATUS;
    const updateNotificationOrderStatus = require('*/cartridge/scripts/order/updateNotificationOrderStatus').updateNotificationOrderStatus;
    const qrFinalizationHelper = require('*/cartridge/scripts/helpers/qrOrderFinalizationHelper');

    if (!order || !notifyOrderBody || !notifyOrderBody.eventDetails) return false;
    if (isStaleEvent(order, notifyOrderBody)) {
        Logger.warn(
            'Ignoring stale Worldpay eventId={0} for orderNo={1}',
            notifyOrderBody.eventId,
            order.orderNo
        );
        return true;
    }

    const orderStatusCode = order.status.value;
    const notifyOrderType = notifyOrderBody.eventDetails.type;
    let statusAfterUpdate;

    Logger.debug(
        'Update Order Status : ' +
            notifyOrderType +
            ' for Order Number : ' +
            order.orderNo +
            ' Current status: ' +
            order.status
    );

    if (WORLDPAY_ORDER_STATUS.AUTHORIZED.equalsIgnoreCase(notifyOrderType)) {
        if (orderStatusCode === Order.ORDER_STATUS_FAILED) {
            OrderMgr.undoFailOrder(order);
        }

        if (orderStatusCode === Order.ORDER_STATUS_CANCELLED) {
            OrderMgr.undoCancelOrder(order);
            order.setExportStatus(Order.EXPORT_STATUS_READY);
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
        }

        if (
            ![
                Order.ORDER_STATUS_OPEN.valueOf(),
                Order.ORDER_STATUS_COMPLETED.valueOf(),
                Order.ORDER_STATUS_NEW.valueOf(),
                Order.ORDER_STATUS_CANCELLED.valueOf()
            ].includes(orderStatusCode)
        ) {
            if (qrFinalizationHelper.isApmOrder(order)) {
                if (qrFinalizationHelper.finalizePaidOrder(order).error) return false;
            } else {
                statusAfterUpdate = OrderMgr.placeOrder(order);
                if (statusAfterUpdate.isError()) return false;
            }
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
        }
    }
    if (WORLDPAY_ORDER_STATUS.REFUSED.equalsIgnoreCase(notifyOrderType)) {
        if (
            ![
                Order.ORDER_STATUS_CANCELLED.valueOf(),
                Order.ORDER_STATUS_FAILED.valueOf()
            ].includes(orderStatusCode)
        ) {
            statusAfterUpdate = OrderMgr.failOrder(order, true);
            if (statusAfterUpdate.isError()) return false;
        }
    }

    if (
        WORLDPAY_ORDER_STATUS.CANCELLEDSTATUS.equalsIgnoreCase(notifyOrderType)
    ) {
        if (
            [
                Order.ORDER_STATUS_NEW.valueOf(),
                Order.ORDER_STATUS_OPEN.valueOf()
            ].includes(orderStatusCode)
        ) {
            statusAfterUpdate = OrderMgr.cancelOrder(order);
            if (statusAfterUpdate.isError()) return false;
        }

        if (orderStatusCode === Order.ORDER_STATUS_CREATED.valueOf()) {
            statusAfterUpdate = OrderMgr.failOrder(order, false);
            if (statusAfterUpdate.isError()) return false;
        }

        order.setExportStatus(Order.EXPORT_STATUS_NOTEXPORTED);
        order.setPaymentStatus(Order.PAYMENT_STATUS_NOTPAID);
        order.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
    }

    if (WORLDPAY_ORDER_STATUS.EXPIRED.equalsIgnoreCase(notifyOrderType)) {
        if (
            ![
                Order.ORDER_STATUS_CANCELLED.valueOf(),
                Order.ORDER_STATUS_FAILED.valueOf(),
                Order.ORDER_STATUS_COMPLETED.valueOf()
            ].includes(orderStatusCode)
        ) {
            statusAfterUpdate = OrderMgr.failOrder(order, true);
            if (statusAfterUpdate.isError()) return false;
        }
    }

    if (WORLDPAY_ORDER_STATUS.SETTLED.equalsIgnoreCase(notifyOrderType) || WORLDPAY_ORDER_STATUS.SENT_FOR_SETTLE.equalsIgnoreCase(notifyOrderType)) {
        if (orderStatusCode === Order.ORDER_STATUS_CREATED.valueOf()) {
            if (qrFinalizationHelper.isApmOrder(order)) {
                if (qrFinalizationHelper.finalizePaidOrder(order).error) return false;
            } else {
                statusAfterUpdate = OrderMgr.placeOrder(order);
                if (statusAfterUpdate.isError()) return false;
            }
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
        }

        if (!notifyOrderBody.eventDetails.amount || !handleOrderAmountUpdate(
            order,
            notifyOrderBody.eventDetails.amount.value,
            'settle'
        )) return false;

        order.setStatus(Order.ORDER_STATUS_COMPLETED);
        order.setPaymentStatus(Order.PAYMENT_STATUS_PAID);
        // eslint-disable-next-line no-param-reassign
        order.custom.partialPending = false;
    }

    if (
        WORLDPAY_ORDER_STATUS.SENT_FOR_REFUND.equalsIgnoreCase(notifyOrderType)
    ) {
        if (!notifyOrderBody.eventDetails.amount || !handleOrderAmountUpdate(
            order,
            notifyOrderBody.eventDetails.amount.value,
            'refund'
        )) return false;
        if (order.custom.partialPending) {
            // eslint-disable-next-line no-param-reassign
            order.custom.partialPending = false;
        }
    }

    var notificationStatusResult = updateNotificationOrderStatus(
        order,
        notifyOrderBody
    );
    return notificationStatusResult.success;
}

/**
 * Atomically applies an event and deletes its Custom Object.
 * A failure rolls back both the order changes and deletion for safe replay.
 * @param {dw.object.CustomObject} customObject - Notification event record.
 * @param {Object} payload - Parsed Worldpay payload.
 * @param {dw.order.Order} order - Correlated order.
 * @returns {boolean} True when committed successfully.
 */
function processNotificationEvent(customObject, payload, order) {
    const coHelper = require('*/cartridge/scripts/helpers/notifications/coHelper');
    try {
        return Transaction.wrap(function () {
            if (!updateOrderWithNotification(order, payload)) {
                throw new Error('Worldpay notification order update failed');
            }
            coHelper.remove(customObject);
            return true;
        });
    } catch (e) {
        Logger.error(
            'Worldpay notification eventId={0} failed and remains retryable: {1}',
            customObject && customObject.custom.ID,
            String(e)
        );
        return false;
    }
}

module.exports = {
    checkWorldpayOrder,
    updateOrderWithNotification,
    processNotificationEvent,
    getValidNotificationCustomObjects,
    handleOrderAmountUpdate
};
