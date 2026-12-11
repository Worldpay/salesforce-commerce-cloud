'use strict';

/**
 * Removes the domain portion from a Worldpay payment URL, returning only the path
 * 
 * Examples:
 * - "https://try.access.worldpay.com/payments/settlements/full/abc123" → "/payments/settlements/full/abc123"
 * - "/payments/settlements/full/abc123" → "/payments/settlements/full/abc123" (already a path)
 * - "payments/settlements/full/abc123" → "/payments/settlements/full/abc123" (adds leading slash)
 * 
 * @param {string} url - The full URL or path string
 * @returns {string} The path portion starting with "/" or "/" if invalid input
 */
function getUrlPath(url) {
    // Handle invalid input - return root path as fallback
    if (!url || typeof url !== 'string') {
        return '/';
    }

    // Check if the input is already a path (doesn't start with http/https)
    const isFullUrl = /^https?:\/\//i.test(url);
    if (!isFullUrl) {
        // Ensure the path starts with a forward slash
        return url.charAt(0) === '/' ? url : '/' + url;
    }

    // Extract the path from a full URL using regex
    // Pattern: protocol://domain/path → capture the /path part
    const urlPattern = /^https?:\/\/[^/]+(\/.*)?$/i;
    const urlMatch = url.match(urlPattern);
    
    // Return the captured path or root path if no path found
    const extractedPath = urlMatch && urlMatch[1] ? urlMatch[1] : '/';
    return extractedPath;
}

/**
 * Validates a CSC resource before credentials are attached. Opaque link data is not rebuilt.
 * @param {string} baseURL - Selected service credential URL.
 * @param {string} href - Server-returned href or resource path.
 * @param {string} operation - Expected operation.
 * @param {string} [paymentId] - Expected APM payment ID.
 * @returns {string|null} Validated absolute URL, or null.
 */
function getCscURL(baseURL, href, operation, paymentId) {
    const base = String(baseURL || '').match(/^https:\/\/(try\.access\.worldpay\.com|access\.worldpay\.com)(?::443)?\/?$/i);
    if (!base || typeof href !== 'string' || !href || /[\s\\#]/.test(href)) return null;
    const origin = 'https://' + base[1].toLowerCase();
    let path = href;
    if (/^https:\/\//i.test(path)) {
        const absolute = path.match(/^https:\/\/([^/]+)(\/.*)$/i);
        if (!absolute || !new RegExp('^' + base[1].replace(/\./g, '\\.') + '(?::443)?$', 'i').test(absolute[1])) return null;
        path = absolute[2];
    }
    if (path.charAt(0) !== '/' || path.indexOf('//') >= 0) return null;

    const patterns = {
        settle: /^\/(?:api\/payments\/[^/]+\/settlements|payments\/settlements\/full\/[^/]+)$/,
        partialSettle: /^\/(?:api\/payments\/[^/]+\/partialSettlements|payments\/settlements\/partials\/[^/]+)$/,
        refund: /^\/(?:api\/payments\/[^/]+\/refunds|payments\/settlements\/refunds\/full\/[^/]+)$/,
        partialRefund: /^\/(?:api\/payments\/[^/]+\/partialRefunds|payments\/settlements\/refunds\/partials\/[^/]+)$/,
        cancel: /^\/(?:api\/payments\/[^/]+\/cancellations|payments\/authorizations\/cancellations\/[^/]+)$/,
        partialCancel: /^\/(?:api\/payments\/[^/]+\/partialCancellations|payments\/authorizations\/cancellations\/partials\/[^/]+)$/,
        queryDetail: /^\/paymentQueries\/payments\/[^/]+$/,
        apmQuery: /^\/apmPayments\/[^/]+$/,
        apmSettle: /^\/apmPayments\/[^/]+\/settlements$/,
        apmReverse: /^\/apmPayments\/[^/]+\/reversals$/,
        apmPartialReverse: /^\/apmPayments\/[^/]+\/(?:reversals|partialReversals)$/
    };
    if (operation === 'queryList') {
        if (!/^\/paymentQueries\/payments\?transactionReference=[^&]+(?:&entityReference=[^&]+)?$/.test(path)) {
            return null;
        }
    } else {
        if (!Object.prototype.hasOwnProperty.call(patterns, operation)
            || !patterns[operation].test(path)) {
            return null;
        }

        const segments = path.substring(1).split('/');

        try {
            if (segments.some(function (segment) {
                const decoded = decodeURIComponent(segment);

                return !/^[A-Za-z0-9._~%+=:-]+$/.test(segment)
                    || !/^[A-Za-z0-9._~+=:-]+$/.test(decoded)
                    || decoded === '.'
                    || decoded === '..';
            })) {
                return null;
            }

            if (operation.indexOf('apm') === 0) {
                if (!paymentId || decodeURIComponent(segments[1]) !== String(paymentId)) {
                    return null;
                }
            }
        } catch (e) {
            return null;
        }
    }

    return origin + path;
}

module.exports = {
    getUrlPath: getUrlPath,
    getCscURL: getCscURL
};