'use strict';

const server = require('server');
const Logger = require('dw/system/Logger').getLogger('awp');
const validateEventSignatureMiddleware = require('*/cartridge/scripts/middleware/validateEventSignatureMiddleware');

/**
 * Creates the accessOrderNotifyUpdate custom object from the request body.
 * @function createAccessOrderNotifyUpdateFromRequest
 * @param {SfraRequest} req - The request object.
 * @returns {dw.object.CustomObject|null} The created custom object or null if failed.
 */
function createAccessOrderNotifyUpdateFromRequest(req) {
    const {
        create,
        get
    } = require('*/cartridge/scripts/helpers/notifications/coHelper');
    var body = req.body || '';

    var payload;
    try {
        payload = JSON.parse(body);
    } catch (e) {
        return null;
    }
    var eventId = payload && payload.eventId;
    var eventDetails = payload && payload.eventDetails;
    var transactionReference =
        eventDetails && eventDetails.transactionReference;
    if (!eventId || !transactionReference || !eventDetails.type) return null;

    var utils = require('*/cartridge/scripts/common/utils');
    var orderNo = utils.extractOrderNoFromTransactionReference(
        transactionReference
    );
    if (!orderNo) return null;

    var result;
    try {
        result = create(String(eventId), orderNo, body);
    } catch (e) {
        // Concurrent duplicate deliveries can race on the unique CO key.
        var existing = get(String(eventId));
        if (!existing) throw e;
        result = { customObject: existing, duplicate: true };
    }

    Logger.info(
        'Worldpay-Notify eventId={0}, type={1}, transactionReference={2}, orderNo={3}, duplicate={4}',
        eventId,
        eventDetails.type,
        transactionReference,
        orderNo,
        result.duplicate
    );

    return result;
}

server.post(
    'Notify',
    server.middleware.https,
    validateEventSignatureMiddleware,
    function (req, res, next) {
        let validationData = res.getViewData();
        let signatureValidation =
            validationData.worldpayEventSignatureValidation;

        if (!signatureValidation || signatureValidation.valid !== true) {
            let reason = signatureValidation
                ? signatureValidation.reason
                : 'missing-validation-result';

            Logger.warn(
                'Worldpay-Notify rejected Event-Signature: {0}',
                reason
            );

            let configurationError =
                reason === 'missing-credentials' ||
                reason === 'validation-error' ||
                reason === 'missing-validation-result';

            res.setStatusCode(configurationError ? 500 : 400);
            res.json({
                error: true,
                message: 'Event-Signature validation failed.'
            });

            return next();
        }

        let eventResult;

        try {
            eventResult = createAccessOrderNotifyUpdateFromRequest(req);
        } catch (e) {
            Logger.error(
                'Worldpay-Notify : Failed to store notification event.'
            );

            res.setStatusCode(500);
            res.json({
                error: true,
                message: 'Failed to store notification event.'
            });

            return next();
        }

        if (!eventResult) {
            Logger.error(
                'Worldpay-Notify : Malformed notification event.'
            );

            res.setStatusCode(400);
            res.json({
                error: true,
                message: 'Malformed notification event.'
            });

            return next();
        }

        res.setStatusCode(200);
        res.json({
            error: false,
            success: true
        });

        return next();
    }
);

module.exports = server.exports();
