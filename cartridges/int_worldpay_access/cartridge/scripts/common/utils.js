/* eslint-disable no-underscore-dangle */

'use strict';

const Logger = require('dw/system/Logger');
const Site = require('dw/system/Site');
const ServiceRegistry = require('dw/svc/LocalServiceRegistry');
const Encoding = require('dw/crypto/Encoding');
const Bytes = require('dw/util/Bytes');
const UUIDUtils = require('dw/util/UUIDUtils');

const LOG_REDACTIONS = [
    {
        regex: /"(cardHolderName|cardholderName|nameOnCard|firstName|lastName|email|phone|address1|address2|postalCode|city|state|countryCode|sessionHref|href|tokenId|jwt|collectionReference|tmxSessionId|ipAddress)"\s*:\s*"([^"\\]|\\.)*"/gi,
        replacement: '"$1":"***"'
    },
    {
        regex: /"(cardNumber|number|pan|cvc|cvv|securityCode)"\s*:\s*"([^"\\]|\\.)*"/gi,
        replacement: '"$1":"***"'
    },
    {
        regex: /"(month|year|expiryMonth|expiryYear)"\s*:\s*\d+/gi,
        replacement: '"$1":0'
    },
    {
        regex: /"expiryDate"\s*:\s*\{[^}]+\}/gi,
        replacement: '"expiryDate":{"month":0,"year":0}'
    },
    {
        regex: /"(token|paymentInstrument)"\s*:\s*\{[^{}]*"href"\s*:\s*"([^"\\]|\\.)*"[^{}]*\}/gi,
        replacement: '"$1":{"href":"***"}'
    }
];

/**
 * Builds a Basic Authentication header from credentials
 * @param {Object} cred - Service credential object
 * @returns {string} Basic auth header string
 */
function buildBasicAuthHeader(cred) {
    const rawAuth = cred.getUser() + ':' + cred.getPassword();
    const encodedAuth = Encoding.toBase64(new Bytes(rawAuth, 'UTF-8'));
    return 'Basic ' + encodedAuth;
}

/**
 * Safely parses JSON text without throwing errors
 * @param {string} text - The JSON string to parse
 * @returns {Object|null} Parsed object or null if parsing fails
 */
function safeJsonParse(text) {
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch (e) {
        return null;
    }
}

/**
 * Converts an error to a safe message string.
 * @param {*} error - Error-like object.
 * @returns {string} Safe message.
 */
function safeErrorMessage(error) {
    if (!error) return 'Unknown error';
    if (error.message) return String(error.message);
    return String(error);
}

/**
 * Sanitizes log text to avoid leaking PCI-relevant or payment-adjacent data.
 * @param {*} msg - Raw log payload.
 * @returns {string} Sanitized text.
 */
function sanitizeLogMessage(msg) {
    if (!msg) return msg;

    let str;
    try {
        str = typeof msg === 'string' ? msg : JSON.stringify(msg);
    } catch (e) {
        return '[unserializable log message]';
    }

    LOG_REDACTIONS.forEach(function (item) {
        str = str.replace(item.regex, item.replacement);
    });

    return str;
}

/**
 * Builds a safe response summary for logging.
 * @param {number|string|null} statusCode - HTTP status code.
 * @param {Object|null} body - Parsed response body.
 * @returns {string} Safe response summary.
 */
function buildSafeResponseSummary(statusCode, body) {
    const outcome = body && body.outcome
        ? (body.outcome.paymentStatus || body.outcome.status || body.outcome)
        : '';
    const actions = body && body._actions ? Object.keys(body._actions) : [];

    return JSON.stringify({
        statusCode: statusCode || null,
        outcome: outcome ? String(outcome) : '',
        status: body && body.status ? String(body.status) : '',
        lastEvent: body && body.lastEvent ? String(body.lastEvent) : '',
        hasBody: !!body,
        hasToken: !!(body && (body.token || (body.paymentInstrument && body.paymentInstrument.token))),
        hasThreeDS: !!(body && (body.threeDS || body.challenge || body.deviceDataCollection)),
        hasFraud: !!(body && body.fraud),
        exemption: body && body.exemption ? body.exemption : null,
        actionCount: actions.length,
        actionKeys: actions,
        errorName: body && body.errorName ? String(body.errorName) : ''
    });
}

/**
 * Extracts a user-safe error message from a Worldpay API response body.
 * @param {Object|null} body - Parsed response body.
 * @param {string} fallback - Fallback error message.
 * @returns {string} Error message.
 */
function extractServiceErrorMessage(body, fallback) {
    if (body && body.validationErrors && body.validationErrors.length && body.validationErrors[0].message) {
        return String(body.validationErrors[0].message);
    }

    if (body && body.message) {
        return String(body.message);
    }

    if (body && body.errorName) {
        return String(body.errorName);
    }

    return fallback;
}

/**
 * Calls the Worldpay payment pages service (HPP)
 * @param {Object} payload - The payment request payload
 * @returns {Object} Response object containing error status, redirectUrl, response body and statusCode
 */
function serviceCall(payload) {
    const wpApiVersion = Site.getCurrent().getCustomPreferenceValue('WPApiVersion');

    try {
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.payment.post', {
            createRequest: function (svc, args) {
                svc.setRequestMethod('POST');

                const cred = svc.getConfiguration().getCredential();
                const baseUrl = cred.getURL().replace(/\/+$/, '');
                svc.setURL(baseUrl + '/payment_pages');

                const userAgent = require('*/cartridge/scripts/helpers/serviceHelper').getUserAgentHeader(svc.getURL());

                svc.addHeader('Authorization', buildBasicAuthHeader(cred));
                svc.addHeader('Content-Type', 'application/vnd.worldpay.payment_pages-v1.hal+json');
                svc.addHeader('Accept', 'application/vnd.worldpay.payment_pages-v1.hal+json');
                svc.addHeader('User-Agent', userAgent);
                svc.addHeader('WP-Api-Version', String(wpApiVersion));

                return JSON.stringify(args);
            },

            parseResponse: function (svc, client) {
                const parsed = safeJsonParse(client.text);
                if (!parsed) {
                    Logger.getLogger('awp').error('HPP: Invalid JSON response. status={0}', client.statusCode);
                }
                return {
                    statusCode: client.statusCode,
                    body: parsed
                };
            },

            filterLogMessage: function (msg) {
                return sanitizeLogMessage(msg);
            }
        });

        const result = service.call(payload);

        if (!result || result.status === 'SERVICE_UNAVAILABLE') {
            Logger.getLogger('awp').error('HPP: Service unavailable. status={0}', result && result.status ? result.status : 'UNKNOWN');
            return { error: true, response: result };
        }

        const obj = result.object || {};
        const body = obj.body || null;

        const redirectUrl = (body && body.url) || (result.object && result.object.url) || null;

        return {
            error: !result.ok || !redirectUrl,
            redirectUrl: redirectUrl,
            response: body || result.object || null,
            statusCode: obj.statusCode || null
        };
    } catch (ex) {
        Logger.getLogger('awp').error('HPP exception: {0}', safeErrorMessage(ex));
        return { error: true };
    }
}

/**
 * Calls the Worldpay payments API service
 * @param {Object} payload - The payment request payload
 * @returns {Object} Response object containing error status, statusCode and parsed object body
 */
function serviceCallPayments(payload) {
    const wpApiVersion = Site.getCurrent().getCustomPreferenceValue('WPApiVersion');

    try {
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.payments.post', {
            createRequest: function (svc, args) {
                svc.setRequestMethod('POST');

                const cred = svc.getConfiguration().getCredential();
                const baseUrl = cred.getURL().replace(/\/+$/, '');
                svc.setURL(baseUrl + '/api/payments');

                const userAgent = require('*/cartridge/scripts/helpers/serviceHelper').getUserAgentHeader(svc.getURL());

                svc.addHeader('Authorization', buildBasicAuthHeader(cred));
                svc.addHeader('Content-Type', 'application/json');
                svc.addHeader('Accept', 'application/json');
                svc.addHeader('User-Agent', userAgent);
                svc.addHeader('WP-Api-Version', String(wpApiVersion));

                return JSON.stringify(args);
            },

            parseResponse: function (svc, client) {
                const parsed = safeJsonParse(client.text);

                return {
                    statusCode: client.statusCode,
                    body: parsed
                };
            },

            filterLogMessage: function (msg) {
                return sanitizeLogMessage(msg);
            }
        });

        const result = service.call(payload);

        if (!result || result.status === 'SERVICE_UNAVAILABLE') {
            Logger.getLogger('awp').error('PAYMENTS: Service unavailable. status={0}', result && result.status ? result.status : 'UNKNOWN');
            return { error: true, response: result };
        }

        const obj = result.object || {};
        const body = obj.body || null;

        const okHttp = obj.statusCode >= 200 && obj.statusCode < 300;
        const ok = !!result.ok && okHttp && body;

        if (!ok) {
            Logger.getLogger('awp').error(
                'PAYMENTS: call failed. ok={0} http={1} summary={2}',
                result.ok,
                okHttp,
                buildSafeResponseSummary(obj.statusCode, body)
            );
            return {
                error: true,
                statusCode: obj.statusCode,
                object: body,
                errorMessage: extractServiceErrorMessage(body, 'Payment authorization failed')
            };
        }

        return {
            error: false,
            statusCode: obj.statusCode,
            object: body
        };
    } catch (ex) {
        Logger.getLogger('awp').error('PAYMENTS exception: {0}', safeErrorMessage(ex));
        return { error: true };
    }
}

/**
 * Calls the Worldpay APM payments API service.
 * @param {Object} payload - The APM payment request payload.
 * @returns {Object} Response object containing error status, statusCode and parsed object body.
 */
function serviceCallApmPayments(payload) {
    const wpApiVersion = Site.getCurrent().getCustomPreferenceValue('APMsApiVersion');

    try {
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.apm.post', {
            createRequest: function (svc, args) {
                svc.setRequestMethod('POST');

                const cred = svc.getConfiguration().getCredential();
                const baseUrl = cred.getURL().replace(/\/+$/, '');
                svc.setURL(baseUrl + '/apmPayments');
                Logger.getLogger('awp').info('APM PAYMENTS: Calling service with URL={0}', svc.getURL());

                const userAgent = require('*/cartridge/scripts/helpers/serviceHelper').getUserAgentHeader(svc.getURL());

                svc.addHeader('Authorization', buildBasicAuthHeader(cred));
                svc.addHeader('Content-Type', 'application/json');
                svc.addHeader('Accept', 'application/json');
                svc.addHeader('User-Agent', userAgent);
                svc.addHeader('WP-Api-Version', String(wpApiVersion));

                return JSON.stringify(args);
            },

            parseResponse: function (svc, client) {
                const parsed = safeJsonParse(client.text);

                return {
                    statusCode: client.statusCode,
                    body: parsed
                };
            },

            filterLogMessage: function (msg) {
                return sanitizeLogMessage(msg);
            }
        });

        const result = service.call(payload);

        if (!result || result.status === 'SERVICE_UNAVAILABLE') {
            Logger.getLogger('awp').error('APM PAYMENTS: Service unavailable. status={0}', result && result.status ? result.status : 'UNKNOWN');
            return { error: true, response: result, errorMessage: 'Payment authorization failed' };
        }

        const obj = result.object || {};
        const body = obj.body || null;

        const okHttp = obj.statusCode >= 200 && obj.statusCode < 300;
        const ok = !!result.ok && okHttp && body;

        if (!ok) {
            Logger.getLogger('awp').error(
                'APM PAYMENTS: call failed. ok={0} http={1} summary={2}',
                result.ok,
                okHttp,
                buildSafeResponseSummary(obj.statusCode, body)
            );
            return {
                error: true,
                statusCode: obj.statusCode,
                object: body,
                errorMessage: extractServiceErrorMessage(body, 'Payment authorization failed')
            };
        }

        return {
            error: false,
            statusCode: obj.statusCode,
            object: body
        };
    } catch (ex) {
        Logger.getLogger('awp').error('APM PAYMENTS exception: {0}', safeErrorMessage(ex));
        return { error: true, errorMessage: 'Payment authorization failed' };
    }
}

/**
 * Calls the Worldpay card BIN API service.
 * @param {Object} payload - The card BIN lookup request payload.
 * @returns {Object} Response object containing error status, statusCode and parsed object body.
 */
function serviceCallCardBin(payload) {
    try {
        const service = ServiceRegistry.createService('worldpay_access.http.worldpay.cardbin.post', {
            createRequest: function (svc, args) {
                svc.setRequestMethod('POST');

                const cred = svc.getConfiguration().getCredential();
                const baseUrl = cred.getURL().replace(/\/+$/, '');
                svc.setURL(baseUrl + '/api/cardBin/panLookup');

                const userAgent = require('*/cartridge/scripts/helpers/serviceHelper').getUserAgentHeader(svc.getURL());

                svc.addHeader('Authorization', buildBasicAuthHeader(cred));
                svc.addHeader('Content-Type', 'application/json');
                svc.addHeader('Accept', 'application/json');
                svc.addHeader('User-Agent', userAgent);
                svc.addHeader('WP-Api-Version', '2');

                return JSON.stringify(args);
            },

            parseResponse: function (svc, client) {
                const parsed = safeJsonParse(client.text);

                return {
                    statusCode: client.statusCode,
                    body: parsed
                };
            },

            filterLogMessage: function (msg) {
                return sanitizeLogMessage(msg);
            }
        });

        const result = service.call(payload);

        if (!result || result.status === 'SERVICE_UNAVAILABLE') {
            Logger.getLogger('awp').error('CARD BIN: Service unavailable. status={0}', result && result.status ? result.status : 'UNKNOWN');
            return { error: true, response: result };
        }

        const obj = result.object || {};
        const body = obj.body || null;
        const okHttp = obj.statusCode >= 200 && obj.statusCode < 300;
        const ok = !!result.ok && okHttp && body;

        if (!ok) {
            Logger.getLogger('awp').error(
                'CARD BIN: call failed. ok={0} http={1} summary={2}',
                result.ok,
                okHttp,
                buildSafeResponseSummary(obj.statusCode, body)
            );
            return {
                error: true,
                statusCode: obj.statusCode,
                object: body
            };
        }

        return {
            error: false,
            statusCode: obj.statusCode,
            object: body
        };
    } catch (ex) {
        Logger.getLogger('awp').error('CARD BIN exception: {0}', safeErrorMessage(ex));
        return { error: true };
    }
}

/**
 * Builds a unique transaction reference using UUID-orderNo format
 * @param {string} orderNo - Order number
 * @param {Object} [opts] - Optional config
 * @param {string} [opts.prefix] - Optional prefix (e.g., recurring)
 * @param {string|number} [opts.suffix] - Optional suffix
 * @returns {string} Transaction reference
 */
function buildTransactionReference(orderNo, opts) {
    var uuid = UUIDUtils.createUUID();
    var base = uuid + '-' + String(orderNo || '');
    if (opts && opts.prefix) {
        base = String(opts.prefix) + '-' + base;
    }
    if (opts && opts.suffix !== undefined && opts.suffix !== null && String(opts.suffix)) {
        base = base + '-' + String(opts.suffix);
    }
    return base;
}

/**
 * Extracts orderNo from transaction reference formatted as UUID-orderNo
 * Supports compact SFCC UUIDs and standard hyphenated UUIDs.
 * Supports optional prefix (e.g., recurring-) and suffix.
 * @param {string} transactionReference - Reference from Worldpay
 * @returns {string|null} orderNo if resolved
 */
function extractOrderNoFromTransactionReference(transactionReference) {
    if (!transactionReference) return null;
    var ref = String(transactionReference);
    if (ref.indexOf('recurring-') === 0) {
        ref = ref.substring('recurring-'.length);
    }
    var uuidRe = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]+)-(.+)$/;
    var match = ref.match(uuidRe);
    if (match && match[2]) {
        return String(match[2]).split('-')[0] || null;
    }
    return ref || null;
}

module.exports = {
    serviceCall: serviceCall,
    serviceCallPayments: serviceCallPayments,
    serviceCallApmPayments: serviceCallApmPayments,
    serviceCallCardBin: serviceCallCardBin,
    buildTransactionReference: buildTransactionReference,
    extractOrderNoFromTransactionReference: extractOrderNoFromTransactionReference,
    sanitizeLogMessage: sanitizeLogMessage,
    buildSafeResponseSummary: buildSafeResponseSummary,
    extractServiceErrorMessage: extractServiceErrorMessage,
    safeErrorMessage: safeErrorMessage
};