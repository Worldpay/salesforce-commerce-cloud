'use strict';

/**
 * Validates the Worldpay Event-Signature against the original request body.
 * The controller returns the HTTP response so this middleware remains reusable.
 * @param {Object} req - SFRA request.
 * @param {Object} res - SFRA response.
 * @param {Function} next - Next middleware.
 * @returns {*} Next middleware result.
 */
function validateEventSignatureMiddleware(req, res, next) {
    const signatureHelper = require('*/cartridge/scripts/helpers/notifications/eventSignatureHelper');
    var signatureHeader = req.httpHeaders.get('event-signature') || '';
    var validation = signatureHelper.validate(req.body || '', signatureHeader);

    res.setViewData({ worldpayEventSignatureValidation: validation });
    return next();
}

module.exports = validateEventSignatureMiddleware;
