'use strict';

/**
 * Batch job for reading Custom Objects of Order Notifications,
 * updating Order Statuses and notifying about errors
 */
function orderNotificationUpdateJobAccess() {
    const Logger = require('dw/system/Logger').getLogger('awp');
    const Site = require('dw/system/Site');

    const jobHelper = require('*/cartridge/scripts/helpers/notifications/jobHelper');
    const processNotificationEvent = jobHelper.processNotificationEvent;
    const getValidNotificationCustomObjects = jobHelper.getValidNotificationCustomObjects;
    const JobResult = require('*/cartridge/scripts/helpers/notifications/mailerHelper').JobResult;

    JobResult.reset();
    const validCustomObjects = getValidNotificationCustomObjects();

    var blockedOrders = {};
    validCustomObjects.forEach(({ customObject, payload, order }) => {
        if (blockedOrders[order.orderNo]) return;

        let transactionReference =
            payload && payload.eventDetails
                ? payload.eventDetails.transactionReference
                : null;

        const isEventProcessed = processNotificationEvent(
            customObject,
            payload,
            order
        );
        if (!isEventProcessed) {
            blockedOrders[order.orderNo] = true;
            JobResult.addError(
                `Failed to process event ID: ${customObject.custom.ID}`,
                order.orderNo,
                null
            );
            Logger.error(
                `Failed to process eventId=${customObject.custom.ID}, transactionReference=${transactionReference}; event retained for retry.`
            );
        }
    });
    const enableJobMailerService = Site.getCurrent().getCustomPreferenceValue(
        'EnableJobMailerService'
    );
    const fromAddress = Site.getCurrent().getCustomPreferenceValue(
        'NotifyJobMailFrom'
    );
    const toAddress =
        Site.getCurrent().getCustomPreferenceValue('NotifyJobMailTo');


    if (enableJobMailerService && fromAddress && toAddress) {
        const jobMailService = require('*/cartridge/scripts/helpers/notifications/mailerHelper').jobMailService;

        let jobResult = JobResult.getInstance();
        jobMailService({
            errorList: jobResult.errorList,
            totalCount: jobResult.totalCount,
            errorCount: jobResult.errorCount
        });
    } else {
        Logger.warn("Job mail service disabled or not configured, please check configuration");
    }
}

module.exports = {
    orderNotificationUpdateJobAccess: orderNotificationUpdateJobAccess
};
