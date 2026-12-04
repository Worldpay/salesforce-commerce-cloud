/* global session, empty */

'use strict';

const server = require('server');
const page = module.superModule;
server.extend(page);

const csrfProtection = require('*/cartridge/scripts/middleware/csrf');
const consentTracking = require('*/cartridge/scripts/middleware/consentTracking');
const URLUtils = require('dw/web/URLUtils');
const Transaction = require('dw/system/Transaction');
const OrderMgr = require('dw/order/OrderMgr');
const awpConstants = require('*/cartridge/scripts/common/awpConstants');

/**
 * Determines whether an order has an initiated Worldpay APM payment.
 * @param {dw.order.Order} order - Order to inspect.
 * @returns {boolean} True when status polling should resume.
 */
function isPendingApmOrder(order) {
    if (!order || !order.custom || !order.custom.awpPaymentId) return false;
    try {
        return order.getPaymentInstruments(awpConstants.WORLDPAY_APM).iterator().hasNext();
    } catch (e) {
        return false;
    }
}

server.prepend(
    'Show',
    server.middleware.https,
    consentTracking.consent,
    csrfProtection.generateToken,
    function (req, res, next) {
        const errorMessage = req.querystring.placeerror || null;

        if (errorMessage) {
            let viewData = res.getViewData();

            viewData.valid = {
                error: true,
                message: errorMessage
            }

            return next();
        }

        if (!empty(session.privacy.currentOrderNo)) {
            const order = OrderMgr.getOrder(session.privacy.currentOrderNo);
            if (isPendingApmOrder(order) && order.status.value !== 8 /* FAILED */) {
                res.redirect(URLUtils.url(
                    'AWPResult-Pending',
                    'orderNo', order.orderNo,
                    'token', order.orderToken
                ));
                return next();
            }

            Transaction.wrap(function () {
                OrderMgr.failOrder(order, true);
            });

            if (errorMessage) {
                res.redirect(URLUtils.url('Cart-Show', 'placeerror', errorMessage));
            } else {
                res.redirect(URLUtils.url('Cart-Show'));
            }

            delete session.privacy.currentOrderNo;
            return next();
        }
        return next();
    }
);

module.exports = server.exports();
