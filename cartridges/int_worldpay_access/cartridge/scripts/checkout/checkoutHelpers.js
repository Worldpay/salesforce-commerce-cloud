'use strict';

const base = module.superModule;

const OrderMgr = require('dw/order/OrderMgr');
const Order = require('dw/order/Order');
const Status = require('dw/system/Status');
const Transaction = require('dw/system/Transaction');

/**
 * Attempts to create an order from the current basket
 * @param {dw.order.Basket} currentBasket - The current basket
 * @returns {dw.order.Order} The order object created from the current basket
 */
function createOrder(currentBasket) {
    let order;
    order = base.createOrder(currentBasket);
    // eslint-disable-next-line no-undef
    session.privacy.currentOrderNo = order.orderNo;

    return order;
}

/**
 * Places an order and handles the transaction.
 * @param {dw.order.Order} order - The order object to be placed
 * @param {boolean} [preserveOnError] - Keep a paid asynchronous order CREATED for reconciliation.
 * @returns {Object} result - An object containing the error status
 */
function placeOrder(order, preserveOnError) {
    let result = {
        error: false
    };

    if (!order) {
        return { error: true };
    }

    if (order.status.value !== Order.ORDER_STATUS_CREATED) {
        return {
            error: [
                Order.ORDER_STATUS_NEW,
                Order.ORDER_STATUS_OPEN,
                Order.ORDER_STATUS_COMPLETED
            ].indexOf(order.status.value) === -1,
            alreadyPlaced: true
        };
    }

    try {
        Transaction.wrap(function () {
            const placeOrderStatus = OrderMgr.placeOrder(order);
            if (placeOrderStatus === Status.ERROR
                || (placeOrderStatus && placeOrderStatus.isError && placeOrderStatus.isError())) {
                throw new Error('Order placement failed');
            }
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
        });
    } catch (e) {
        if (!preserveOnError && order.status.value === Order.ORDER_STATUS_CREATED) {
            Transaction.wrap(function () {
                OrderMgr.failOrder(order, true);
            });
        }
        result.error = true;
    }
    return result;
}

module.exports = {
    getFirstNonDefaultShipmentWithProductLineItems: base.getFirstNonDefaultShipmentWithProductLineItems,
    ensureNoEmptyShipments: base.ensureNoEmptyShipments,
    getProductLineItem: base.getProductLineItem,
    isShippingAddressInitialized: base.isShippingAddressInitialized,
    prepareCustomerForm: base.prepareCustomerForm,
    prepareShippingForm: base.prepareShippingForm,
    prepareBillingForm: base.prepareBillingForm,
    copyCustomerAddressToShipment: base.copyCustomerAddressToShipment,
    copyCustomerAddressToBilling: base.copyCustomerAddressToBilling,
    copyShippingAddressToShipment: base.copyShippingAddressToShipment,
    copyBillingAddressToBasket: base.copyBillingAddressToBasket,
    validateFields: base.validateFields,
    validateShippingForm: base.validateShippingForm,
    validateBillingForm: base.validateBillingForm,
    validateCreditCard: base.validateCreditCard,
    calculatePaymentTransaction: base.calculatePaymentTransaction,
    recalculateBasket: base.recalculateBasket,
    createOrder: createOrder,
    placeOrder: placeOrder,
    savePaymentInstrumentToWallet: base.savePaymentInstrumentToWallet,
    getRenderedPaymentInstruments: base.getRenderedPaymentInstruments,
    ensureValidShipments: base.ensureValidShipments,
    setGift: base.setGift,
    validateCustomerForm: base.validateCustomerForm,
    validatePayment: base.validatePayment,
    sendConfirmationEmail: base.sendConfirmationEmail
};