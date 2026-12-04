'use strict';



/**
 * Default Account Funds Trasfer mapping
 */
const aftDefaultMapping = {
    type: 'purchase',
    purpose: 'crypto',
    accountType: 'wallet'
};

/**
 * Return AFT object
 * @param {dw.order.Order} order - Order
 * @returns {Object} Account Fund Transaction object
 */
exports.getFundsTransferData = function (order) {
    return {
        type: order.custom.aftType ? order.custom.aftType : aftDefaultMapping.type,
        purpose: order.custom.aftPurpose ? order.custom.aftPurpose : aftDefaultMapping.purpose,
        recipient: {
            account: {
                type: aftDefaultMapping.accountType,
                walletReference: order.orderNo
            }
        }
    };
};
