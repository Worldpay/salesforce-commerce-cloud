'use strict';

const HookMgr = require('dw/system/HookMgr');
const Site = require('dw/system/Site');
const Logger = require('dw/system/Logger');

/**
 * Get AFT object
 * @param {dw.order.Order} order - Order
 * @returns {Object} - AFT object
 */
function getFundsTransferData(order) {
    const aftEnabled = Site.getCurrent().getCustomPreferenceValue('EnabledWorldpayAFT');

    if (!aftEnabled) {
        Logger.getLogger('AFT').debug('Account Funding Transaction Disabled');

        return null;
    }

    if (HookMgr.hasHook('app.worldpay.aft')) {
        return HookMgr.callHook('app.worldpay.aft', 'getFundsTransferData', order);
    }

    return null;

}

module.exports = { getFundsTransferData };
