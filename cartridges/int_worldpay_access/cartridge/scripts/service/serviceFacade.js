/* eslint-disable no-underscore-dangle */

'use strict';

const Logger = require('dw/system/Logger');
const ServiceRegistry = require('dw/svc/LocalServiceRegistry');
const Encoding = require('dw/crypto/Encoding');
const Bytes = require('dw/util/Bytes');
const Site = require('dw/system/Site');
const Transaction = require('dw/system/Transaction');

/**
 * Lazily loads shared payment utilities.
 * @returns {Object} Utility module.
 */
function getUtils() {
    return require('*/cartridge/scripts/common/utils');
}

/**
 * Builds a safe log summary for payment requests.
 * @param {Object} payload - Payments payload.
 * @returns {string} Safe summary string.
 */
function buildSafePayloadSummary(payload) {
    const instruction = payload && payload.instruction ? payload.instruction : {};
    const paymentInstrument = instruction.paymentInstrument || {};

    return JSON.stringify({
        transactionReference: payload && payload.transactionReference ? payload.transactionReference : '',
        paymentInstrumentType: paymentInstrument.type || '',
        hasToken: !!paymentInstrument.href,
        hasCheckoutSession: !!paymentInstrument.sessionHref,
        hasRoutingPreference: !!(paymentInstrument.routing && paymentInstrument.routing.preferredCardBrand),
        hasThreeDS: !!instruction.threeDS,
        hasFraud: !!instruction.fraud,
        customerAgreementType: instruction.customerAgreement && instruction.customerAgreement.type
            ? String(instruction.customerAgreement.type)
            : '',
        hasTokenCreation: !!instruction.tokenCreation
    });
}

/**
 * Clears direct card fields once they are no longer needed.
 * @param {Object} opts - Payment options.
 */
function clearPlainCardData(opts) {
    const plainCard = opts && opts.plainCard ? opts.plainCard : null;
    if (!plainCard) return;

    Object.keys(plainCard).forEach(function (key) {
        plainCard[key] = '';
    });
}

/**
 * Authorizes an order using the Worldpay HPP service
 * @param {dw.order.Order} order - The order to authorize
 * @param {Object} billingData - Billing data for the payment
 * @param {string} token - Payment token
 * @returns {Object} - Returns result object with error flag and redirectUrl or response
 */
function authorizeOrderService(order, billingData, token) {
    const utils = getUtils();
    const buildPayload = require('*/cartridge/scripts/common/buildPayload');

    try {
        if (!order) {
            Logger.getLogger('awp').error('authorizeOrderService: Missing order');
            return { error: true };
        }

        const payload = buildPayload.build(order, billingData, token);
        if (payload && payload.transactionReference && order.custom) {
            var orderRef = order;
            Transaction.wrap(function () {
                orderRef.custom.latestTransactionReference = String(payload.transactionReference);
            });
        }
        Logger.getLogger('awp').info('HPP request prepared: {0}', buildSafePayloadSummary(payload));

        const result = utils.serviceCall(payload);

        if (!result || result.error || !result.redirectUrl) {
            Logger.getLogger('awp').error('authorizeOrderService: Invalid or missing response');
            return { error: true, response: result && result.object };
        }

        return result;
    } catch (e) {
        Logger.getLogger('awp').error('authorizeOrderService Exception: {0}', utils.safeErrorMessage(e));
        return { error: true };
    }
}

/**
 * Authorizes a payment using the Worldpay Checkout SDK
 * @param {dw.order.Order} order - The order to authorize
 * @param {Object} billingData - Billing data for the payment
 * @param {Object} opts - Options object containing sessionHref
 * @returns {Object} - Returns result object with error flag and response
 */
function authorizeCheckoutSdkPayment(order, billingData, opts) {
    const utils = getUtils();
    const buildPayload = require('*/cartridge/scripts/common/buildPayload');

    try {
        if (!order) {
            Logger.getLogger('awp').error('authorizeCheckoutSdkPayment: Missing order');
            return { error: true };
        }

        const sessionHref = opts && opts.sessionHref ? String(opts.sessionHref) : '';
        const tokenHref = opts && opts.tokenHref ? String(opts.tokenHref) : '';
        if (!sessionHref && !tokenHref) {
            Logger.getLogger('awp').error('authorizeCheckoutSdkPayment: Missing sessionHref/tokenHref for order {0}', order.orderNo);
            return { error: true };
        }

        const payload = buildPayload.build(order, billingData, null, Object.assign({
            flow: 'CHECKOUTSDK',
            sessionHref: sessionHref,
            tokenHref: tokenHref
        }, opts || {}));

        if (payload && payload.transactionReference && order.custom) {
            var orderRef = order;
            Transaction.wrap(function () {
                orderRef.custom.latestTransactionReference = String(payload.transactionReference);
            });
        }

        Logger.getLogger('awp').info('Payments API request prepared: {0}', buildSafePayloadSummary(payload));

        const result = utils.serviceCallPayments(payload);

        if (!result || result.error) {
            Logger.getLogger('awp').error('authorizeCheckoutSdkPayment: Invalid or error response');
            return {
                error: true,
                response: result && result.object,
                statusCode: result && result.statusCode,
                errorMessage: (result && result.errorMessage) || 'Payment authorization failed'
            };
        }

        return result;
    } catch (e) {
        Logger.getLogger('awp').error('authorizeCheckoutSdkPayment Exception: {0}', utils.safeErrorMessage(e));
        return {
            error: true,
            errorMessage: 'Payment authorization failed'
        };
    }
}

/**
 * Authorizes a payment using direct card data with the Payments API.
 * @param {dw.order.Order} order - The order to authorize.
 * @param {Object} billingData - Billing data for the payment.
 * @param {Object} opts - Options object containing plainCard or tokenHref.
 * @returns {Object} Result object.
 */
function authorizeDirectPayment(order, billingData, opts) {
    const utils = getUtils();
    const buildPayload = require('*/cartridge/scripts/common/buildPayload');

    try {
        if (!order) {
            Logger.getLogger('awp').error('authorizeDirectPayment: Missing order');
            return { error: true };
        }

        const hasPlainCard = opts && opts.plainCard && opts.plainCard.cardNumber && opts.plainCard.cvc;
        const hasToken = opts && opts.tokenHref;
        if (!hasPlainCard && !hasToken) {
            Logger.getLogger('awp').error('authorizeDirectPayment: Missing plain card or token for order {0}', order.orderNo);
            return { error: true };
        }

        const payload = buildPayload.build(order, billingData, null, Object.assign({
            flow: 'DIRECT'
        }, opts || {}));

        if (payload && payload.transactionReference && order.custom) {
            var orderRef = order;
            Transaction.wrap(function () {
                orderRef.custom.latestTransactionReference = String(payload.transactionReference);
            });
        }

        Logger.getLogger('awp').info('Direct Checkout request prepared: {0}', buildSafePayloadSummary(payload));

        const result = utils.serviceCallPayments(payload);

        if (!result || result.error) {
            Logger.getLogger('awp').error('authorizeDirectPayment: Invalid or error response');
            return {
                error: true,
                response: result && result.object,
                statusCode: result && result.statusCode,
                errorMessage: (result && result.errorMessage) || 'Payment authorization failed'
            };
        }

        return result;
    } catch (e) {
        Logger.getLogger('awp').error('authorizeDirectPayment Exception: {0}', utils.safeErrorMessage(e));
        return {
            error: true,
            errorMessage: 'Payment authorization failed'
        };
    } finally {
        clearPlainCardData(opts);
    }
}

/**
 * Normalizes a Worldpay APM last event into an internal status.
 * @param {string} rawStatus - Raw Worldpay status value.
 * @returns {string} Normalized status.
 */
function normalizeApmStatus(rawStatus) {
    const value = String(rawStatus || '').trim().toLowerCase();

    if (!value || value === 'pending' || value === 'sentforauthorization') return 'PENDING';
    if (value === 'authorized') return 'AUTHORIZED';
    if (value === 'sentforsettlement') return 'SETTLEMENT_PENDING';
    if (value === 'settled') return 'SETTLED';
    if (value === 'cancelled' || value === 'cancelledbycustomer' || value === 'cancelrequested') return 'CANCELLED';
    if (value === 'refused' || value === 'refusedbyissuer') return 'REFUSED';
    if (value === 'error' || value === 'expired' || value === 'requestexpired' || value === 'settlementfailed') return 'FAILED';
    if (value === 'sentforrefund') return 'REFUND_PENDING';
    if (value === 'refunded') return 'REFUNDED';
    if (value === 'refundfailed' || value === 'refundexpired' || value === 'refundreversed') return 'REFUND_FAILED';

    return 'UNKNOWN';
}

/**
 * Extracts a redirect URL from an APM response body.
 * @param {Object|null} body - APM response body.
 * @returns {string} Redirect URL or empty string.
 */
function getApmRedirectUrl(body) {
    const candidates = [
        body && body.redirectUrl,
        body && body.url,
        body && body.redirect,
        body && body.redirect && body.redirect.url,
        body && body.redirect && body.redirect.href,
        body && body._links && body._links.redirect && body._links.redirect.href
    ];

    for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i] ? String(candidates[i]).trim() : '';
        if (/^https:\/\//i.test(candidate)) {
            return candidate;
        }
    }

    return '';
}

/**
 * Extracts normalized action data from an APM response body.
 * @param {Object|null} body - APM response body.
 * @returns {{paymentId: string, lastEvent: string, normalizedStatus: string, redirectUrl: string, action: string, selfHref: string}} Normalized result.
 */
function classifyApmResponse(body) {
    const lastEvent = String(
        (body && body.lastEvent)
        || (body && body.outcome && (body.outcome.status || body.outcome.paymentStatus))
        || (body && body.status)
        || ''
    ).trim();
    const normalizedStatus = normalizeApmStatus(lastEvent);
    const redirectUrl = getApmRedirectUrl(body);
    const selfHref = body && body._links && body._links.self && body._links.self.href
        ? String(body._links.self.href)
        : '';
    let action = 'poll';

    if (redirectUrl) {
        action = 'redirect';
    } else if (normalizedStatus === 'AUTHORIZED' || normalizedStatus === 'SETTLEMENT_PENDING' || normalizedStatus === 'SETTLED') {
        action = 'complete';
    } else if (normalizedStatus === 'CANCELLED' || normalizedStatus === 'REFUSED' || normalizedStatus === 'FAILED') {
        action = 'fail';
    }

    return {
        paymentId: body && body.paymentId ? String(body.paymentId) : '',
        lastEvent: lastEvent,
        normalizedStatus: normalizedStatus,
        redirectUrl: redirectUrl,
        action: action,
        selfHref: selfHref
    };
}

/**
 * Authorizes an APM payment using the Worldpay APM Payments API.
 * @param {dw.order.Order} order - The order to authorize.
 * @param {Object} opts - Options object containing sessionHref, method and resultUrls.
 * @returns {Object} Result object.
 */
function authorizeApmPayment(order, opts) {
    const utils = getUtils();
    const buildPayload = require('*/cartridge/scripts/common/buildPayload');

    try {
        if (!order) {
            Logger.getLogger('awp').error('authorizeApmPayment: Missing order');
            return { error: true, errorMessage: 'Payment authorization failed' };
        }

        const sessionHref = opts && opts.sessionHref ? String(opts.sessionHref) : '';
        const method = opts && opts.method ? String(opts.method) : '';
        if (!sessionHref || !method) {
            Logger.getLogger('awp').error('authorizeApmPayment: Missing sessionHref/method for order {0}', order.orderNo);
            return { error: true, errorMessage: 'Payment authorization failed' };
        }

        const payload = buildPayload.build(order, null, null, Object.assign({
            flow: 'APM',
            sessionHref: sessionHref,
            method: method
        }, opts || {}));

        if (payload && payload.transactionReference && order.custom) {
            var orderRef = order;
            Transaction.wrap(function () {
                orderRef.custom.latestTransactionReference = String(payload.transactionReference);
            });
        }

        const result = utils.serviceCallApmPayments(payload);
        const responseBody = result && result.object ? result.object : null;
        const classified = classifyApmResponse(responseBody);

        if (!result || result.error) {
            Logger.getLogger('awp').error('authorizeApmPayment: Invalid or error response');
            return {
                error: true,
                response: responseBody,
                statusCode: result && result.statusCode,
                errorMessage: (result && result.errorMessage) || 'Payment authorization failed',
                action: classified.action,
                redirectUrl: classified.redirectUrl,
                normalizedStatus: classified.normalizedStatus,
                selfHref: classified.selfHref
            };
        }

        return {
            error: false,
            statusCode: result.statusCode,
            object: responseBody,
            action: classified.action,
            redirectUrl: classified.redirectUrl,
            normalizedStatus: classified.normalizedStatus,
            selfHref: classified.selfHref
        };
    } catch (e) {
        Logger.getLogger('awp').error('authorizeApmPayment Exception: {0}', utils.safeErrorMessage(e));
        return {
            error: true,
            errorMessage: 'Payment authorization failed'
        };
    }
}

/**
 * Gets the latest state of an APM payment from the APM payment lifecycle API.
 * @param {string} paymentId - Worldpay APM payment identifier.
 * @returns {Object} Query result.
 */
function queryApmPayment(paymentId) {
    const utils = getUtils();
    const wpApiVersion = Site.getCurrent().getCustomPreferenceValue('APMsApiVersion') || '2024-07-01';

    try {
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.apm.post', {
            createRequest: function (svc, id) {
                const cred = svc.getConfiguration().getCredential();
                const baseUrl = cred.getURL().replace(/\/+$/, '');
                const url = baseUrl + '/apmPayments/' + encodeURIComponent(String(id));
                const rawAuth = cred.getUser() + ':' + cred.getPassword();
                const encoded = Encoding.toBase64(new Bytes(rawAuth, 'UTF-8'));

                svc.setRequestMethod('GET');
                svc.setURL(url);
                svc.addHeader('Authorization', 'Basic ' + encoded);
                svc.addHeader('Accept', 'application/json');
                svc.addHeader('WP-Api-Version', String(wpApiVersion));

                return null;
            },
            parseResponse: function (svc, client) {
                let body = null;
                try {
                    body = client.text ? JSON.parse(client.text) : null;
                } catch (e) {
                    Logger.getLogger('awp').error('APM QUERY: Invalid JSON response. status={0}', client.statusCode);
                }
                return { statusCode: client.statusCode, body: body };
            },
            filterLogMessage: function (msg) {
                return utils.sanitizeLogMessage(msg);
            }
        });

        const result = service.call(paymentId);
        const response = result && result.object ? result.object : {};
        let body = response.body || null;
        if (!body && result && result.errorMessage) {
            try {
                body = JSON.parse(String(result.errorMessage));
            } catch (e) {
                body = null;
            }
        }
        const okHttp = response.statusCode >= 200 && response.statusCode < 300;
        const errorName = body && body.errorName ? String(body.errorName) : '';

        // A newly created APM payment may not yet be available to the lifecycle
        // resource. Worldpay returns orderNotReady until it can be queried.
        if (errorName.toLowerCase() === 'ordernotready') {
            return {
                error: false,
                retryable: true,
                statusCode: response.statusCode || 400,
                object: body,
                normalizedStatus: 'PENDING'
            };
        }

        if (!result || !result.ok || !okHttp || !body) {
            Logger.getLogger('awp').error(
                'APM QUERY: call failed. summary={0}',
                utils.buildSafeResponseSummary(response.statusCode, body)
            );
            return {
                error: true,
                statusCode: response.statusCode || 0,
                object: body,
                normalizedStatus: ''
            };
        }

        return {
            error: false,
            statusCode: response.statusCode,
            object: body,
            normalizedStatus: normalizeApmStatus(body.lastEvent)
        };
    } catch (e) {
        Logger.getLogger('awp').error('APM QUERY exception: {0}', utils.safeErrorMessage(e));
        return { error: true, statusCode: 0, object: null, normalizedStatus: '' };
    }
}

/**
 * Looks up available card brands for a card number.
 * @param {string} cardNumber - Raw card digits.
 * @returns {Object} Lookup result.
 */
function lookupCardBrands(cardNumber) {
    const utils = getUtils();
    try {
        const merchantEntity = Site.getCurrent().getCustomPreferenceValue('MerchantEntity');
        const payload = {
            merchant: {
                entity: String(merchantEntity || '')
            },
            paymentInstrument: {
                type: 'card',
                number: String(cardNumber || '')
            }
        };

        const result = utils.serviceCallCardBin(payload);
        if (!result || result.error) {
            return { error: true, brands: [] };
        }

        const body = result.object || {};
        const brands = Array.isArray(body.brand)
            ? body.brand.filter(function (brand, index, list) {
                return brand && list.indexOf(brand) === index;
            })
            : [];

        return {
            error: false,
            brands: brands
        };
    } catch (e) {
        Logger.getLogger('awp').error('lookupCardBrands Exception: {0}', utils.safeErrorMessage(e));
        return { error: true, brands: [] };
    }
}

/**
 * Posts to a Payments API action href
 * @param {string} href - The action href
 * @param {Object|null} payload - Optional payload
 * @returns {Object} Response object
 */
function postPaymentsAction(href, payload) {
    const utils = getUtils();
    const wpApiVersion = Site.getCurrent().getCustomPreferenceValue('WPApiVersion');
    try {
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.payments.post', {
            createRequest: function (svc, args) {
                svc.setRequestMethod('POST');

                const cred = svc.getConfiguration().getCredential();
                const rawAuth = cred.getUser() + ':' + cred.getPassword();
                const encoded = Encoding.toBase64(new Bytes(rawAuth, 'UTF-8'));
                svc.addHeader('Authorization', 'Basic ' + encoded);
                svc.addHeader('Content-Type', 'application/json');
                svc.addHeader('Accept', 'application/json');
                svc.addHeader('WP-Api-Version', String(wpApiVersion));

                svc.setURL(String(args.href));

                if (!args.payload || (typeof args.payload === 'object' && !Object.keys(args.payload).length)) {
                    return null;
                }
                return JSON.stringify(args.payload);
            },
            parseResponse: function (svc, client) {
                let parsed = null;
                try {
                    parsed = client.text ? JSON.parse(client.text) : null;
                } catch (e) {
                    Logger.getLogger('awp').error('postPaymentsAction parse error: {0}', utils.safeErrorMessage(e));
                }
                return {
                    statusCode: client.statusCode,
                    body: parsed
                };
            },
            filterLogMessage: function (msg) {
                return utils.sanitizeLogMessage(msg);
            }
        });

        const result = service.call({ href: href, payload: payload || null });

        if (!result || result.status === 'SERVICE_UNAVAILABLE') {
            Logger.getLogger('awp').error('PAYMENTS ACTION: Service unavailable. status={0}', result && result.status ? result.status : 'UNKNOWN');
            return {
                error: true,
                response: result,
                errorMessage: 'Payment service unavailable'
            };
        }

        const obj = result.object || {};
        const body = obj.body || null;
        const okHttp = obj.statusCode >= 200 && obj.statusCode < 300;
        const ok = !!result.ok && okHttp;

        if (!ok) {
            let errorMessage = 'Payment action failed';
            if (body && body.validationErrors && body.validationErrors.length && body.validationErrors[0].message) {
                errorMessage = String(body.validationErrors[0].message);
            } else if (body && body.message) {
                errorMessage = String(body.message);
            }

            Logger.getLogger('awp').error(
                'PAYMENTS ACTION: call failed. ok={0} http={1} summary={2}',
                result.ok,
                okHttp,
                utils.buildSafeResponseSummary(obj.statusCode, body)
            );
            return {
                error: true,
                statusCode: obj.statusCode,
                object: body,
                errorMessage: errorMessage
            };
        }

        return {
            error: false,
            statusCode: obj.statusCode,
            object: body
        };
    } catch (e) {
        Logger.getLogger('awp').error('PAYMENTS ACTION exception: {0}', utils.safeErrorMessage(e));
        return {
            error: true,
            errorMessage: 'Payment action failed'
        };
    }
}

/**
 * Supplies 3DS device data collection reference
 * @param {string} href - The action href
 * @param {Object} payload - Payload containing collectionReference
 * @returns {Object} Response object
 */
function supply3dsDeviceData(href, payload) {
    return postPaymentsAction(href, payload || null);
}

/**
 * Completes a 3DS challenge
 * @param {string} href - The action href
 * @returns {Object} Response object
 */
function complete3dsChallenge(href) {
    return postPaymentsAction(href, null);
}

// eslint-disable-next-line require-jsdoc
function createGetSvc(params) {
    return ServiceRegistry.createService(
        'worldpay_access.http.worldpay.paymentQueries.get',
        {
            createRequest: function (svc, args) {
                const cred = svc.getConfiguration().getCredential();

                const base = cred.getURL().replace(/\/+$/, '');

                let path = args && args.path ? String(args.path) : '';
                let url;

                if (/^https?:\/\//i.test(path)) {
                    url = path;
                } else {
                    if (path.charAt(0) !== '/') path = '/' + path;
                    url = base + path;
                }

                svc.setRequestMethod('GET');
                svc.setURL(url);

                const rawAuth = cred.getUser() + ':' + cred.getPassword();
                const encoded = Encoding.toBase64(new Bytes(rawAuth, 'UTF-8'));
                svc.addHeader('Authorization', 'Basic ' + encoded);

                svc.addHeader('Accept', 'application/vnd.worldpay.payment-queries-v1.hal+json');
                svc.addHeader('WP-Api-Version', '2024-06-01');

                return null;
            },
            parseResponse: function (svc, client) {
                let body = null;
                try {
                    body = client.text ? JSON.parse(client.text) : null;
                } catch (e) {
                    Logger.getLogger('awp').error('createGetSvc: error={0}', e);
                }
                return { code: client.statusCode, body: body };
            },
            mockCall: function () {
                return {
                    statusCode: 200,
                    statusMessage: 'OK',
                    text: params && params.mockResponse ? JSON.stringify(params.mockResponse) : null
                };
            }
        }
    );
}

// eslint-disable-next-line require-jsdoc
function queryPaymentStatus(transactionReference) {
    const entity = Site.getCurrent().getCustomPreferenceValue('MerchantEntity');
    const svc = createGetSvc();

    const txRef = transactionReference ? String(transactionReference) : '';
    const query = '/paymentQueries/payments?transactionReference=' + encodeURIComponent(txRef) +
        (entity ? '&entityReference=' + encodeURIComponent(entity) : '');
    const listRes = svc.call({ path: query });

    if (!listRes.ok) return { error: true };

    const list = listRes.object && listRes.object.body &&
        listRes.object.body._embedded && listRes.object.body._embedded.payments;

    if (!list || !list.length) {
        return { error: false, status: null, raw: listRes.object ? listRes.object.body : null };
    }

    const selfLink = list[0] && list[0]._links && list[0]._links.self && list[0]._links.self.href;
    if (!selfLink) {
        const fallback = (list[0].issuer && list[0].issuer.authorizationCode) ? 'AUTHORIZED' : null;
        return { error: false, status: fallback, raw: listRes.object ? listRes.object.body : null };
    }

    const detRes = svc.call({ path: selfLink });

    if (!detRes.ok) {
        const fb = (list[0].issuer && list[0].issuer.authorizationCode) ? 'AUTHORIZED' : null;
        return { error: false, status: fb, raw: listRes.object ? listRes.object.body : null };
    }

    const det = detRes.object && detRes.object.body;

    const status =
        (det && det.outcome && (det.outcome.paymentStatus || det.outcome.status)) ||
        (det && (det.paymentStatus || det.status || det.lastEvent)) ||
        (det && det.issuer && det.issuer.authorizationCode ? 'AUTHORIZED' : null);

    return { error: false, status: status, raw: det || null };
}

module.exports = {
    authorizeOrderService: authorizeOrderService,
    authorizeCheckoutSdkPayment: authorizeCheckoutSdkPayment,
    authorizeApmPayment: authorizeApmPayment,
    queryApmPayment: queryApmPayment,
    authorizeDirectPayment: authorizeDirectPayment,
    lookupCardBrands: lookupCardBrands,
    supply3dsDeviceData: supply3dsDeviceData,
    complete3dsChallenge: complete3dsChallenge,
    queryPaymentStatus: queryPaymentStatus,
    createGetSvc: createGetSvc
};