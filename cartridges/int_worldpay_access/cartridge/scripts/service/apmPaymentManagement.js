'use strict';

const ServiceRegistry = require('dw/svc/LocalServiceRegistry');
const Logger = require('dw/system/Logger').getLogger('awp');
const Encoding = require('dw/crypto/Encoding');
const Bytes = require('dw/util/Bytes');
const Site = require('dw/system/Site');
const ACTION_OPERATIONS = {
    settle: 'apmSettle',
    reverse: 'apmReverse',
    partialReverse: 'apmPartialReverse'
};

/**
 * Calls an order-bound APM resource without following redirects.
 * @param {Object} params - Server-derived resource and optional action payload.
 * @param {string} operation - Validated CSC operation.
 * @returns {Object} Normalized service result.
 */
function callPayment(params, operation) {
    let statusCode = 0;
    try {
        if (!params || typeof params.paymentId !== 'string' || !params.paymentId) {
            return { error: true, statusCode: 0, response: null };
        }
        const query = operation === 'apmQuery';
        const apiVersion = Site.getCurrent().getCustomPreferenceValue('APMsApiVersion') || '2024-07-01';
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.apm.post', {
            initServiceClient: function () {
                const client = new (require('dw/net/HTTPClient'))();
                client.setAllowRedirect(false);
                return client;
            },
            createRequest: function (svc, payload) {
                const credential = svc.getConfiguration().getCredential();
                const cscURL = require('*/cartridge/scripts/util/url');
                const href = query ? '/apmPayments/' + encodeURIComponent(params.paymentId) : params.paymentHrefPath;
                const url = cscURL.getCscURL(credential.getURL(), href, operation, params.paymentId);
                if (!url) throw new Error('Invalid CSC APM URL');

                const rawAuth = credential.getUser() + ':' + credential.getPassword();
                const encoded = Encoding.toBase64(new Bytes(rawAuth, 'UTF-8'));
                svc.setRequestMethod(query ? 'GET' : 'POST');
                svc.setURL(url);
                svc.addHeader('Authorization', 'Basic ' + encoded);
                if (!query) svc.addHeader('Content-Type', 'application/json');
                svc.addHeader('Accept', 'application/json');
                svc.addHeader('WP-Api-Version', String(apiVersion));
                return !query && payload ? JSON.stringify(payload) : null;
            },
            parseResponse: function (svc, client) {
                statusCode = client.statusCode;
                if (statusCode < 200 || statusCode >= 300) throw new Error('CSC APM HTTP failure');
                const emptyBody = query ? null : {};
                const body = client.text ? JSON.parse(client.text) : emptyBody;
                if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid CSC APM response');
                return { statusCode: statusCode, body: body };
            }
        });

        const result = service.call(params.requestBody);
        const response = result && result.object;
        if (!result || !result.ok || !response || !(response.statusCode >= 200 && response.statusCode < 300)
            || !response.body || typeof response.body !== 'object' || Array.isArray(response.body)) {
            return { error: true, statusCode: statusCode, response: null };
        }
        return { error: false, statusCode: response.statusCode, response: response.body };
    } catch (e) {
        Logger.error('CSC APM: service failed. status={0}', statusCode);
        return { error: true, statusCode: statusCode, response: null };
    }
}

/**
 * Queries a persisted APM payment ID using the secured CSC transport.
 * @param {string} paymentId - Server-derived Worldpay payment ID.
 * @returns {Object} Query result with the lifecycle body in object.
 */
function queryPayment(paymentId) {
    const result = callPayment({ paymentId: paymentId }, 'apmQuery');
    return { object: result.response, error: result.error, statusCode: result.statusCode };
}

/**
 * Posts an APM lifecycle action using the configured Access APM service.
 * @param {Object} params - Action parameters.
 * @param {string} params.paymentHrefPath - Worldpay-provided action path.
 * @param {string} params.paymentId - Server-derived persisted payment ID.
 * @param {Object|null} params.requestBody - Optional partial reversal payload.
 * @param {string} params.orderNo - SFCC order number for safe diagnostics.
 * @param {string} params.actionType - Exact supported APM action name.
 * @returns {Object} Service result.
 */
function postAction(params) {
    if (!params || typeof params.actionType !== 'string'
        || !Object.prototype.hasOwnProperty.call(ACTION_OPERATIONS, params.actionType)) {
        return { error: true, statusCode: 0, response: null };
    }
    const result = callPayment(params, ACTION_OPERATIONS[params.actionType]);
    if (result.error) {
        Logger.error(
            'CSC APM ACTION: failed. order={0} action={1} status={2}',
            params.orderNo || '',
            params.actionType,
            result.statusCode
        );
        return result;
    }
    Logger.info(
        'CSC APM ACTION: accepted. order={0} action={1} status={2}',
        params.orderNo || '',
        params.actionType,
        result.statusCode
    );
    return result;
}

module.exports = {
    queryPayment: queryPayment,
    postAction: postAction
};
