'use strict';

const ServiceRegistry = require('dw/svc/LocalServiceRegistry');
const cscURL = require('*/cartridge/scripts/util/url');

/**
 * Creates a non-redirecting HTTP client for CSC credentials.
 * @returns {dw.net.HTTPClient} Client.
 */
function initCscClient() {
    const client = new (require('dw/net/HTTPClient'))();
    client.setAllowRedirect(false);
    return client;
}

/**
 * Queries one payment using only a validated order's persisted reference and merchant entity.
 * @param {dw.order.Order} order - Validated order.
 * @returns {Object} Payment details or error.
 */
function queryCscPayment(order) {
    try {
        const entity = require('dw/system/Site').getCurrent().getCustomPreferenceValue('MerchantEntity');
        if (!order || !entity) return { error: true };
        const validatedOrder = require('*/cartridge/scripts/helpers/cscHelpers').getValidatedOrder(String(order.orderNo));
        if (!validatedOrder) return { error: true };
        const reference = String(validatedOrder.custom.latestTransactionReference || validatedOrder.orderNo);
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.paymentQueries.get', {
            initServiceClient: initCscClient,
            createRequest: function (svc, args) {
                const credential = svc.getConfiguration().getCredential();
                const url = cscURL.getCscURL(credential.getURL(), args.href, args.operation);
                if (!url) throw new Error('Invalid CSC query URL');
                svc.setURL(url);
                svc.setRequestMethod('GET');
                const Encoding = require('dw/crypto/Encoding');
                const Bytes = require('dw/util/Bytes');
                svc.addHeader('Authorization', 'Basic ' + Encoding.toBase64(new Bytes(credential.getUser() + ':' + credential.getPassword(), 'UTF-8')));
                svc.addHeader('Accept', 'application/vnd.worldpay.payment-queries-v1.hal+json');
                svc.addHeader('WP-Api-Version', '2024-06-01');
                return null;
            },
            parseResponse: function (svc, client) {
                if (client.statusCode < 200 || client.statusCode >= 300) return null;
                return client.text ? JSON.parse(client.text) : null;
            }
        });
        const result = service.call({
            href: '/paymentQueries/payments?transactionReference=' + encodeURIComponent(reference) + '&entityReference=' + encodeURIComponent(String(entity)),
            operation: 'queryList'
        });
        const list = result.ok && result.object && result.object._embedded && result.object._embedded.payments;
        if (!list || list.length !== 1) return { error: true };
        const payment = list[0];
        if (String(payment.transactionReference || '') !== reference || String(payment.entity || '') !== String(entity)) return { error: true };
        const self = payment._links && payment._links.self && payment._links.self.href;
        const queryURL = service.getConfiguration().getCredential().getURL();
        if (!payment.paymentId || cscURL.getCscURL(queryURL, self, 'queryDetail') !== cscURL.getCscURL(queryURL, '/paymentQueries/payments/' + encodeURIComponent(String(payment.paymentId)), 'queryDetail')) return { error: true };
        const detail = service.call({ href: self, operation: 'queryDetail' });
        const body = detail.ok && detail.object;
        if (!body || String(body.transactionReference || '') !== reference || String(body.entity || '') !== String(entity)) return { error: true };
        if (!payment.paymentId || String(body.paymentId || '') !== String(payment.paymentId)) return { error: true };
        return {
            error: false,
            raw: body,
            status: (body.outcome && (body.outcome.paymentStatus || body.outcome.status)) || body.paymentStatus || body.status || body.lastEvent || null
        };
    } catch (e) {
        return { error: true };
    }
}

/**
 * Creates a configurable payment queries service
 * @param {Object} config - Service configuration object
 * @param {string} [config.method] - HTTP method (GET, POST, PUT, DELETE, etc.) - defaults to 'GET'
 * @param {string} config.path - URL path for the service endpoint
 * @param {string} config.operation - Expected CSC payment operation
 * @param {Object} [config.headers] - Additional headers to include in the request
 * @returns {Object} - Configured service instance
 */
const createPaymentQueriesService = (config) => {
    const serviceId = 'worldpay_access.http.worldpay.payment.post';

    return ServiceRegistry.createService(serviceId, {
        initServiceClient: initCscClient,
        createRequest: function (svc, params) {
            const credential = svc.getConfiguration().getCredential();
            const url = cscURL.getCscURL(credential.getURL(), config.path, config.operation);
            if (!url) throw new Error('Invalid CSC payment URL');
            svc.setRequestMethod(config.method || 'GET');
            svc.setURL(url);

            svc.addHeader(
                'Content-Type',
                'application/vnd.worldpay.payments-v6+json'
            );
            svc.addHeader('Accept', 'application/json');

            if (config.headers) {
                Object.keys(config.headers).forEach(function (key) {
                    svc.addHeader(key, config.headers[key]);
                });
            }

            return params ? JSON.stringify(params) : null;
        },

        parseResponse: function (svc, httpClient) {
            if (httpClient.statusCode < 200 || httpClient.statusCode >= 300) throw new Error('CSC payment HTTP failure');
            const body = httpClient.text ? JSON.parse(httpClient.text) : {};
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid CSC payment response');
            return body;
        }
    });
};
/**
 * Posts a manage payment request to the specified URL
 * @param {Object} params - The parameters for the request
 * @param {string} params.paymentHrefPath - The URL path for the payment request
 * @param {string} params.actionType - Expected server-selected card operation
 * @param {Object | null} params.requestBody - The body of the request
 * @returns {Object} - The result of the service call
 */
const postManagePayment = ({paymentHrefPath, requestBody, actionType}) => {
    const service = createPaymentQueriesService({
        method: 'POST',
        path: paymentHrefPath,
        operation: actionType,
        headers: {
            'WP-Api-Version': '2024-06-01'
        }
    });

    const result = service.call(requestBody);

    if (result.ok) {
        return { error: false, response: result.object };
    }
    return { error: true };
};

const postCancelRequest = (cancelHrefUrlPath) => {
    const service = createPaymentQueriesService({
        method: 'POST',
        path: cancelHrefUrlPath,
        operation: 'cancel',
        headers: {
            'WP-Api-Version': '2024-06-01'
        }
    });

    const result = service.call();

    if (result.ok) {
        return { error: false, response: result.object };
    }
    return { error: true };
};

const postPartialCancelRequest = (partialCancelHrefUrlPath, amountMinor, currency, reference) => {
    const payload = {
        reference: reference || 'partial-cancel-' + new Date().getTime(),
        value: {
            amount: amountMinor,
            currency: currency
        }
    };

    const service = createPaymentQueriesService({
        method: 'POST',
        path: partialCancelHrefUrlPath,
        operation: 'partialCancel',
        headers: {
            'Content-Type': 'application/vnd.worldpay.payments-v7+json',
            'Accept': 'application/vnd.worldpay.payments-v7+json',
            'WP-Api-Version': '2024-06-01'
        }
    });

    const result = service.call(payload);

    if (result.ok) {
        return { error: false, response: result.object };
    }
    return {
        error: true,
        statusCode: result.error,
        errorMessage: result.errorMessage
    };
};

module.exports = {
    queryCscPayment,
    postCancelRequest,
    postPartialCancelRequest,
    postManagePayment
};
