'use strict';

const SERVICE_ID = 'worldpay_access.http.worldpay.events.signature';

/**
 * Parses Worldpay Event-Signature entries.
 * @param {string} headerValue - Raw Event-Signature header value.
 * @returns {Object[]} Parsed signature entries.
 */
function parseSignatures(headerValue) {
    if (!headerValue) {
        return [];
    }

    return String(headerValue).split(',').map(function (entry) {
        let parts = entry.trim().split('/');

        if (parts.length !== 3) {
            return null;
        }

        return {
            keyId: parts[0].trim(),
            algorithm: parts[1].trim(),
            signature: parts[2].trim()
        };
    }).filter(function (signature) {
        return signature &&
            /^\d+$/.test(signature.keyId) &&
            signature.algorithm === 'SHA256' &&
            /^[a-f0-9]{64}$/i.test(signature.signature);
    });
}

/**
 * Compares two strings without early exit on character mismatch.
 * @param {string} left - First value.
 * @param {string} right - Second value.
 * @returns {boolean} Whether values match.
 */
function secureEquals(left, right) {
    let leftValue = String(left || '');
    let rightValue = String(right || '');

    if (leftValue.length !== rightValue.length) {
        return false;
    }

    let difference = 0;

    for (let i = 0; i < leftValue.length; i++) {
        // eslint-disable-next-line no-bitwise
        difference |= leftValue.charCodeAt(i) ^
            rightValue.charCodeAt(i);
    }

    return difference === 0;
}

/**
 * Retrieves the signature credential.
 * The user contains the key ID and the password contains
 * the HMAC shared secret.
 * @returns {dw.svc.ServiceCredential|null} Configured credential.
 */
function getSignatureCredential() {
    try {
        const LocalServiceRegistry = require('dw/svc/LocalServiceRegistry');

        let service = LocalServiceRegistry.createService(SERVICE_ID, {
            createRequest: function () {},
            parseResponse: function () {}
        });

        let configuration = service && service.getConfiguration();

        return configuration && configuration.getCredential();
    } catch (e) {
        return null;
    }
}

/**
 * Validates the raw request body against Worldpay Event-Signature values.
 * Missing credentials or invalid signatures cause validation to fail.
 * @param {string} rawBody - Original request body.
 * @param {string} headerValue - Event-Signature header value.
 * @returns {Object} Signature validation result.
 */
function validate(rawBody, headerValue) {
    const Logger = require('dw/system/Logger').getLogger('awp');

    let credential = getSignatureCredential();
    let keyId = credential && credential.getUser();
    let secret = credential && credential.getPassword();

    if (!keyId || !secret) {
        Logger.error('Worldpay event signature credentials missing.');

        return {
            configured: false,
            valid: false,
            reason: 'missing-credentials'
        };
    }

    if (!rawBody) {
        return {
            configured: true,
            valid: false,
            reason: 'missing-body'
        };
    }

    let signatures = parseSignatures(headerValue);

    if (!signatures.length) {
        Logger.warn('Worldpay event signature missing or malformed.');

        return {
            configured: true,
            valid: false,
            reason: 'missing-or-malformed'
        };
    }

    try {
        const Mac = require('dw/crypto/Mac');
        const Encoding = require('dw/crypto/Encoding');
        const Bytes = require('dw/util/Bytes');

        let expected = Encoding.toHex(
            new Mac(Mac.HMAC_SHA_256).digest(
                new Bytes(String(rawBody), 'UTF-8'),
                new Bytes(String(secret), 'UTF-8')
            )
        ).toLowerCase();

        let valid = signatures.some(function (signature) {
            return signature.keyId === String(keyId) &&
                secureEquals(
                    signature.signature.toLowerCase(),
                    expected
                );
        });

        return {
            configured: true,
            valid: valid,
            reason: valid ? null : 'invalid'
        };
    } catch (e) {
        Logger.error('Worldpay event signature calculation failed.');

        return {
            configured: true,
            valid: false,
            reason: 'validation-error'
        };
    }
}

module.exports = {
    parseSignatures: parseSignatures,
    validate: validate
};