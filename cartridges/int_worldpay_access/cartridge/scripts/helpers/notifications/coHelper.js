'use strict';

const CustomObjectMgr = require('dw/object/CustomObjectMgr');
const NOTIFICATION_CO_TYPE = 'accessOrderNotifyUpdate';
const Logger = require('dw/system/Logger').getLogger('awp');

/**
 *
 * Fetches all notification records, including the legacy processed backlog.
 * @returns {dw.util.SeekableIterator|null} Iterator of custom objects or null if none found.
 */
function getAll() {
    const searchResultIterator = CustomObjectMgr.getAllCustomObjects(NOTIFICATION_CO_TYPE);
    return searchResultIterator || null;
}

/**
 * Creates an immutable accessOrderNotifyUpdate event custom object.
 * Existing event IDs are accepted as duplicate deliveries without modification.
 * @param {string} eventId - The Worldpay event ID.
 * @param {string} orderNo - The order number.
 * @param {string} payload - The payload received from Worldpay-Notify webhook.
 * @returns {{customObject: dw.object.CustomObject, duplicate: boolean}} Creation result.
 */
function create(eventId, orderNo, payload) {
    const Transaction = require('dw/system/Transaction');

    return Transaction.wrap(function () {
        var existing = CustomObjectMgr.getCustomObject(
            NOTIFICATION_CO_TYPE,
            eventId
        );
        if (existing) {
            return { customObject: existing, duplicate: true };
        }

        var co = CustomObjectMgr.createCustomObject(
            NOTIFICATION_CO_TYPE,
            eventId
        );
        co.custom.orderNo = orderNo;
        co.custom.payload = payload;
        co.custom.processed = false;
        return { customObject: co, duplicate: false };
    });
}

/**
 * Retrieves an accessOrderNotifyUpdate custom object by eventId.
 * @param {string} eventId - The Worldpay event ID.
 * @returns {dw.object.CustomObject|null} The custom object or null if not found.
 */
function get(eventId) {
    return CustomObjectMgr.getCustomObject(NOTIFICATION_CO_TYPE, eventId);
}

/**
 * Removes a consumed notification event. The caller controls the transaction.
 * @param {dw.object.CustomObject} customObject - The event custom object.
 * @returns {void}
 */
function remove(customObject) {
    if (customObject) {
        CustomObjectMgr.remove(customObject);
    }
}

/**
 * Reads the body of a custom object.
 * @param {Object} notifyCustomObject - The custom object to read.
 * @returns {Object|null} The parsed payload or null if not found.
 */
function readCustomObjectBody(notifyCustomObject) {
    if (
        !notifyCustomObject ||
        !notifyCustomObject.custom ||
        !notifyCustomObject.custom.payload
    ) {
        Logger.error(
            'Invalid accessOrderNotifyUpdate custom object provided.'
        );
        return null;
    }

    const payload = notifyCustomObject.custom.payload;
    let parsedPayload;
    try {
        parsedPayload = JSON.parse(payload);
    } catch (e) {
        Logger.error(
            `Failed to parse payload for accessOrderNotifyUpdate CO with ID: ${notifyCustomObject.custom.ID}`
        );
        return null;
    }
    return parsedPayload;
}

module.exports = {
    getAll,
    create,
    get,
    remove,
    readCustomObjectBody
};
