'use strict';

const Site = require('dw/system/Site');
const URLUtils = require('dw/web/URLUtils');
const Logger = require('dw/system/Logger');

const riskDataHelper = require('*/cartridge/scripts/service/riskDataHelper');
const aftHelper = require('*/cartridge/scripts/helpers/aftHelper');

/**
 * Adds token creation configuration to the payload for logged-in customers
 * @param {dw.order.Order} order - The order object
 * @param {Object} payload - The payment payload object
 * @param {Object} token - The token object containing tokenHref if available
 * @returns {Object} Updated payload with token creation or tokenized payment instrument
 */
function addCreateTokenForLoggedIn(order, payload, token) {
    try {
        const customer = order.getCustomer && order.getCustomer();
        const profile = customer && customer.getProfile ? customer.getProfile() : null;
        if (!profile) return payload;

        const namespace = 'cust-' + profile.getCustomerNo();

        let updatedPayload = Object.assign({}, payload);

        updatedPayload.customerAgreement = {
            type: order.custom.isRecurring ? 'subscription' : 'cardOnFile',
            storedCardUsage: 'first'
        };

        updatedPayload.createToken = {
            type: 'worldpay',
            namespace: namespace,
            description: 'Default card ' + (profile.getEmail() || ''),
            optIn: order.custom.isRecurring ? 'Silent' : 'Ask'
        };

        if (token && token.tokenHref) {
            const href = token.tokenHref;
            updatedPayload.paymentInstrument = {
                type: 'card/tokenized',
                href: href
            };
            updatedPayload.customerAgreement = {
                type: 'cardOnFile',
                storedCardUsage: 'subsequent'
            };

            if (updatedPayload.createToken) delete updatedPayload.createToken;
        }

        return updatedPayload;
    } catch (e) {
        Logger.getLogger('awp').error('addCreateTokenForLoggedIn error: {0}', e);
    }
    return payload;
}

/**
 * Extracts the value property from an object if it exists, otherwise returns the object itself
 * @param {*} x - The input value or object
 * @returns {*} The extracted value or the original input
 */
function val(x) { return x && (x.value !== undefined ? x.value : x); }

/**
 * Builds the HPP (Hosted Payment Page) payload for Worldpay payment processing
 * @param {dw.order.Order} order - The order object
 * @param {Object} billingData - The billing data object containing address information
 * @param {Object} token - The token object for saved card payments
 * @returns {Object} The HPP payload object
 */
function buildHpp(order, billingData, token) {
    const utils = require('*/cartridge/scripts/common/utils');
    const merchantEntity = Site.getCurrent().getCustomPreferenceValue('MerchantEntity');
    const narrative = Site.getCurrent().getCustomPreferenceValue('Narrative');
    const showCardIcons = Site.getCurrent().getCustomPreferenceValue('HPPShowCardIcons');
    const showCardOwner = Site.getCurrent().getCustomPreferenceValue('HPPShowCardholderName');
    const showChangePayment = Site.getCurrent().getCustomPreferenceValue('HPPShowChangePaymentMethodButton');

    const threeDs = Site.getCurrent().getCustomPreferenceValue('EnableThreeDs');
    const enabledSaveCards = Site.getCurrent().getCustomPreferenceValue('EnableSaveCards');
    const enabledAutoCapture = Site.getCurrent().getCustomPreferenceValue('AutoCapture');
    const enabledFraudSight = Site.getCurrent().getCustomPreferenceValue('EnableFraudSight');
    const aftEnabled = Site.getCurrent().getCustomPreferenceValue('EnabledWorldpayAFT');

    let payload = {
        transactionReference: utils.buildTransactionReference(order.orderNo),
        description: 'SFCC Payment ' + order.orderNo,
        merchant: {
            entity: merchantEntity
        },
        narrative: {
            line1: narrative
        },
        settlement: {
            auto: enabledAutoCapture
        },
        hostedProperties: {
            showCardIcons: showCardIcons,
            showCardholderName: showCardOwner,
            showChangePaymentMethodButton: showChangePayment
        },
        value: {
            currency: order.getCurrencyCode(),
            amount: Math.round(order.totalGrossPrice.value * 100)
        },
        resultURLs: {
            successURL: URLUtils.https('AWPResult-Success', 'orderNo', order.orderNo, 'token', order.getOrderToken()).toString(),
            cancelURL: URLUtils.https('AWPResult-Cancel', 'orderNo', order.orderNo, 'token', order.getOrderToken()).toString(),
            errorURL: URLUtils.https('AWPResult-Error', 'orderNo', order.orderNo, 'token', order.getOrderToken()).toString(),
            expiryURL: URLUtils.https('AWPResult-Expiry', 'orderNo', order.orderNo, 'token', order.getOrderToken()).toString(),
            failureURL: URLUtils.https('AWPResult-Failure', 'orderNo', order.orderNo, 'token', order.getOrderToken()).toString(),
            pendingURL: URLUtils.https('AWPResult-Pending', 'orderNo', order.orderNo, 'token', order.getOrderToken()).toString()
        }
    };

    if (!threeDs) {
        payload.threeDS = { type: 'disabled' };
    }

    // Account Funding Transaction
    if (aftEnabled) {
        const fundsTransfer = aftHelper.getFundsTransferData(order);

        if (fundsTransfer) {
            payload.fundsTransfer = fundsTransfer;
        }
    }

    if (!enabledFraudSight) {
        payload.fraud = { type: 'disabled' };
    }

    if (enabledSaveCards) {
        payload = addCreateTokenForLoggedIn(order, payload, token);
    }

    payload.riskData = riskDataHelper.buildRiskData(order);

    const bd = (billingData && billingData.address) ? billingData.address : null;
    if (bd) {
        payload.billingAddress = {
            firstName: val(bd.firstName) || '',
            lastName: val(bd.lastName) || '',
            address1: val(bd.address1) || '',
            address2: val(bd.address2) || '',
            city: val(bd.city) || '',
            postalCode: val(bd.postalCode) || '',
            countryCode: val(bd.countryCode) || '',
            state: val(bd.stateCode) || ''
        };
    }

    return payload;
}

/**
 * Normalizes a phone number by removing all non-digit characters
 * @param {string} phone - The phone number to normalize
 * @returns {string} The normalized phone number containing only digits
 */
function normalizePhone(phone) {
    if (!phone) return '';
    return String(phone).replace(/\D+/g, '');
}

/**
 * Builds a billing address object for Payments API instruments.
 * @param {Object|null} billingData - Billing data object.
 * @returns {Object|null} Billing address or null.
 */
function buildPaymentInstrumentBillingAddress(billingData) {
    const bd = (billingData && billingData.address) ? billingData.address : null;
    if (!bd) return null;

    return {
        address1: val(bd.address1) || '',
        address2: val(bd.address2) || '-',
        postalCode: val(bd.postalCode) || '',
        city: val(bd.city) || '',
        state: val(bd.stateCode) || '',
        countryCode: val(bd.countryCode) || ''
    };
}

/**
 * Builds the Payments API payment instrument based on flow options.
 * @param {Object} opts - Payments options.
 * @param {Object} billingData - Billing data object.
 * @returns {Object} Payment instrument.
 */
function buildPaymentsInstrument(opts, billingData) {
    const billingAddress = buildPaymentInstrumentBillingAddress(billingData);

    if (opts && opts.tokenHref) {
        return {
            type: 'token',
            href: String(opts.tokenHref)
        };
    }

    if (opts && opts.plainCard) {
        const plainInstrument = {
            type: 'plain',
            cardHolderName: String(opts.plainCard.cardHolderName || ''),
            cardNumber: String(opts.plainCard.cardNumber || ''),
            expiryDate: {
                month: Number(opts.plainCard.expiryMonth),
                year: Number(opts.plainCard.expiryYear)
            },
            cvc: String(opts.plainCard.cvc || '')
        };

        if (billingAddress) {
            plainInstrument.billingAddress = billingAddress;
        }

        return plainInstrument;
    }

    const checkoutInstrument = {
        type: 'checkout',
        sessionHref: opts && opts.sessionHref ? String(opts.sessionHref) : ''
    };

    if (opts && opts.cardHolderName) {
        checkoutInstrument.cardHolderName = String(opts.cardHolderName);
    }

    if (billingAddress) {
        checkoutInstrument.billingAddress = billingAddress;
    }

    return checkoutInstrument;
}


/**
 * Builds the Checkout SDK payload for Worldpay payment processing
 * @param {dw.order.Order} order - The order object
 * @param {Object} billingData - The billing data object containing address information
 * @param {Object} opts - Options object containing sessionHref and other configuration
 * @returns {Object} The Checkout SDK payload object
 */
function buildCheckoutSdk(order, billingData, opts) {
    const utils = require('*/cartridge/scripts/common/utils');
    const merchantEntity = Site.getCurrent().getCustomPreferenceValue('MerchantEntity');
    const narrative = Site.getCurrent().getCustomPreferenceValue('Narrative');
    const enableThreeDs = !!Site.getCurrent().getCustomPreferenceValue('EnableThreeDs');
    const enableSCAExemption = Site.getCurrent().getCustomPreferenceValue('EnableSCAExemption');
    const scaExemptionCapability = Site.getCurrent().getCustomPreferenceValue('SCAExemptionCapability');
    const enableAutoCapture = Site.getCurrent().getCustomPreferenceValue('AutoCapture');

    const payload = {
        transactionReference: utils.buildTransactionReference(order.orderNo),
        merchant: {
            entity: merchantEntity
        },
        instruction: {
            settlement: {
                auto: enableAutoCapture
            },
            method: 'card',
            paymentInstrument: buildPaymentsInstrument(opts || {}, billingData),
            narrative: {
                line1: narrative
            },
            value: {
                currency: order.getCurrencyCode(),
                amount: Math.round(order.totalGrossPrice.value * 100)
            }
        }
    };

    if (opts && opts.tokenHref) {
        payload.instruction.customerAgreement = {
            type: order.custom.isRecurring ? 'subscription' : 'cardOnFile',
            storedCardUsage: 'subsequent'
        };
    }

    if (opts && opts.fraudSight && opts.fraudSight.enabled) {
        payload.instruction.fraud = {
            type: 'fraudSight',
            silentMode: opts.fraudSight.silentMode
        };

        if (opts.fraudSight.ravelinRefId && Site.getCurrent().getCustomPreferenceValue('isRavelinJsEnabled')) {
            payload.instruction.fraud.deviceData = {
                provider: 'ravelin',
                collectionReference: opts.fraudSight.ravelinRefId
            }
        } else if (opts.fraudSight.tmxSessionId) {
            payload.instruction.fraud.tmxSessionId = String(opts.fraudSight.tmxSessionId);
        }
    }

    

    if (opts && opts.customer) {
        payload.instruction.customer = {
            firstName: opts.customer.firstName || '',
            lastName: opts.customer.lastName || '',
            email: opts.customer.email || '',
            phone: normalizePhone(opts.customer.phone),
            customerId: opts.customer.customerId || 'guest',
            ipAddress: opts.customer.ipAddress || ''
        };
    }

    if (enableThreeDs && opts && opts.threeDS && opts.threeDS.returnUrl) {
        payload.instruction.threeDS = {
            type: 'integrated',
            mode: opts.threeDS.mode || 'always',
            challenge: {
                returnUrl: String(opts.threeDS.returnUrl)
            }
        };

        if (opts.threeDS.challenge && opts.threeDS.challenge.windowSize) {
            payload.instruction.threeDS.challenge.windowSize = String(opts.threeDS.challenge.windowSize);
        }

        if (opts.threeDS.deviceData) {
            payload.instruction.threeDS.deviceData = opts.threeDS.deviceData;
        }
    }

    if (enableThreeDs
        && enableSCAExemption
        && payload.instruction.threeDS
        && !(order && order.custom && order.custom.isRecurring)
        && scaExemptionCapability) {
        payload.instruction.exemption = {
            type: 'integrated',
            mode: 'always',
            capability: String(scaExemptionCapability),
            request: {
                placement: 'optimized',
                type: 'optimized'
            }
        };
    }

    if (opts && opts.preferredCardBrand) {
        payload.instruction.paymentInstrument.routing = {
            preferredCardBrand: String(opts.preferredCardBrand).toLowerCase()
        };
    }

    if (opts && opts.saveCard && opts.customerNo) {
        payload.instruction.customerAgreement = {
            type: order.custom.isRecurring ? 'subscription' : 'cardOnFile',
            storedCardUsage: 'first'
        };
        payload.instruction.tokenCreation = {
            type: 'worldpay'
        };

        if (order.custom.isRecurring) {
            const customer = order.getCustomer && order.getCustomer();
            const profile = customer && customer.getProfile ? customer.getProfile() : null;
            if (profile) {
                payload.instruction.tokenCreation.namespace = 'cust-' + profile.getCustomerNo();
            }
        }
    }

    try {
        const shipment = order.defaultShipment;
        const sa = shipment && shipment.shippingAddress;
        if (sa) {
            payload.instruction.shipping = {
                firstName: sa.firstName || '',
                lastName: sa.lastName || '',
                address: {
                    address1: sa.address1 || '',
                    address2: sa.address2 || '-',
                    city: sa.city || '',
                    postalCode: sa.postalCode || '',
                    state: sa.stateCode || '',
                    countryCode: (sa.countryCode && sa.countryCode.value) ? sa.countryCode.value : (sa.countryCode || '')
                }
            };
        }
    } catch (e) {
        Logger.getLogger('awp').error('buildCheckoutSdk shipping address error: {0}', e);
    }

    return payload;
}

const APM_RESULT_URL_KEYS = {
    alipay_cn: ['pending', 'failure', 'success', 'cancel'],
    alipay_hk: ['pending', 'failure', 'success', 'cancel'],
    alipay_uni: ['pending', 'failure', 'success', 'cancel'],
    bancontact: ['cancel', 'pending', 'success'],
    blik: ['success', 'pending', 'cancel'],
    euteller: ['pending', 'success', 'cancel'],
    ideal: ['failure', 'success', 'cancel'],
    klarna: ['cancel', 'failure', 'pending', 'success'],
    konbini: ['pending'],
    multibanco: ['pending', 'success', 'cancel'],
    mybank: ['pending', 'success', 'cancel'],
    open_banking: ['pending', 'success', 'cancel', 'failure'],
    paypal: ['cancel', 'failure', 'pending', 'success'],
    paysafecard: ['pending', 'success', 'cancel'],
    przelewy: ['success', 'pending', 'cancel'],
    safetypay: ['pending', 'success', 'cancel'],
    swish: ['pending', 'success', 'cancel', 'failure'],
    trustly: ['pending', 'success', 'cancel']
};

const APM_METHODS_WITH_COUNTRY = {
    alipay_hk: true,
    alipay_uni: true,
    bancontact: true,
    blik: true,
    euteller: true,
    klarna: true,
    konbini: true,
    multibanco: true,
    mybank: true,
    open_banking: true,
    paysafecard: true,
    pix: true,
    przelewy: true,
    safetypay: true,
    swish: true,
    trustly: true
};

const APM_METHODS_WITH_LANGUAGE = {
    alipay_cn: true,
    klarna: true,
    open_banking: true,
    sepa: true
};

const APM_METHODS_WITH_DEVICE_DATA = {
    alipay_cn: true,
    alipay_hk: true,
    alipay_uni: true
};

const APM_METHODS_WITH_CUSTOMER = {
    ach: true,
    open_banking: true
};

const APM_METHODS_WITH_BILLING_ADDRESS = {
    ach: true,
    klarna: true,
    trustly: true
};

const APM_METHODS_WITH_EXPIRY = {
    open_banking: true,
    pix: true,
    wechatpay: true
};

/**
 * Reads a normalized country code from an address-like object.
 * @param {Object} address - Address object.
 * @returns {string} Uppercase country code or empty string.
 */
function getAddressCountryCode(address) {
    if (!address) return '';

    if (address.countryCode && address.countryCode.value) {
        return String(address.countryCode.value).toUpperCase();
    }

    if (address.countryCode) {
        return String(address.countryCode).toUpperCase();
    }

    return '';
}

/**
 * Builds an APM billing address from the order.
 * @param {dw.order.Order} order - The order object.
 * @param {boolean} includeCustomerName - Whether to include the customer's first and last name.
 * @param {string} method - APM method code.
 * @returns {Object|null} Billing address or null.
 */
function buildApmBillingAddress(order, includeCustomerName, method) {
    const address = order && order.billingAddress;
    if (!address) return null;

    const countryCode = getAddressCountryCode(address);
    let state = address.stateCode ? String(address.stateCode) : '';

    if (method === 'ach' && countryCode === 'US' && state) {
        state = state.trim().toUpperCase();
        if (state && state.indexOf('US-') !== 0) state = 'US-' + state;
    }

    let billingAddress = {
        address1: address.address1 || '',
        postalCode: address.postalCode || '',
        city: address.city || '',
        state: state,
        countryCode: countryCode
    };

    if (includeCustomerName) {
        billingAddress = Object.assign({
            firstName: address.firstName || '',
            lastName: address.lastName || ''
        }, billingAddress);
    }

    if (address.address2) {
        billingAddress.address2 = address.address2;
    }

    return billingAddress;
}

/**
 * Resolves the best available APM country code from overrides or order context.
 * @param {dw.order.Order} order - The order object.
 * @param {Object} opts - APM options.
 * @returns {string} Uppercase country code or empty string.
 */
function getApmCountryCode(order, opts) {
    if (opts && opts.country) {
        return String(opts.country).toUpperCase();
    }

    if (opts && opts.paymentInstrument && opts.paymentInstrument.country) {
        return String(opts.paymentInstrument.country).toUpperCase();
    }

    try {
        const shipment = order && order.defaultShipment;
        const shippingAddress = shipment && shipment.shippingAddress;
        const shippingCountry = getAddressCountryCode(shippingAddress);
        if (shippingCountry) return shippingCountry;
    } catch (e) {
        Logger.getLogger('awp').error('getApmCountryCode shipping lookup error: {0}', e);
    }

    const billingCountry = getAddressCountryCode(order && order.billingAddress);
    if (billingCountry) return billingCountry;

    try {
        const localeId = (opts && opts.localeId) || (order && order.customerLocaleID) || '';
        if (localeId && String(localeId).indexOf('_') > -1) {
            return String(localeId).split('_')[1].toUpperCase();
        }
    } catch (e) {
        Logger.getLogger('awp').error('getApmCountryCode locale lookup error: {0}', e);
    }

    return '';
}

/**
 * Resolves the best available APM language from overrides or locale context.
 * @param {dw.order.Order} order - The order object.
 * @param {string} method - APM method code.
 * @param {Object} opts - APM options.
 * @returns {string} Lowercase language code.
 */
function getApmLanguage(order, method, opts) {
    if (opts && opts.language) {
        return String(opts.language).toLowerCase();
    }

    if (opts && opts.paymentInstrument && opts.paymentInstrument.language) {
        return String(opts.paymentInstrument.language).toLowerCase();
    }

    if (method === 'alipay_cn') {
        return 'zh';
    }

    try {
        const localeId = (opts && opts.localeId) || (order && order.customerLocaleID) || '';
        if (localeId) {
            return String(localeId).split(/[_-]/)[0].toLowerCase();
        }
    } catch (e) {
        Logger.getLogger('awp').error('getApmLanguage locale lookup error: {0}', e);
    }

    return 'en';
}

/**
 * Resolves a customer identifier for APM methods that require one.
 * @param {dw.order.Order} order - The order object.
 * @param {Object} opts - APM options.
 * @returns {string} Customer identifier.
 */
function getApmCustomerId(order, opts) {
    if (opts && opts.customer && opts.customer.customerId) {
        return String(opts.customer.customerId);
    }

    try {
        const customer = order && order.getCustomer && order.getCustomer();
        const profile = customer && customer.getProfile ? customer.getProfile() : null;
        if (profile && profile.getCustomerNo()) {
            return String(profile.getCustomerNo());
        }
    } catch (e) {
        Logger.getLogger('awp').error('getApmCustomerId profile lookup error: {0}', e);
    }

    return order && order.customerNo ? String(order.customerNo) : 'guest';
}

/**
 * Filters result URLs down to the keys supported by the selected APM.
 * @param {string} method - APM method code.
 * @param {Object} resultUrls - Candidate result URLs.
 * @returns {Object|null} Normalized result URLs or null.
 */
function normalizeApmResultUrls(method, resultUrls) {
    const input = resultUrls || {};
    const output = {};
    const allowedKeys = APM_RESULT_URL_KEYS[method] || [];

    allowedKeys.forEach(function (key) {
        if (input[key]) {
            output[key] = String(input[key]);
        }
    });

    return Object.keys(output).length ? output : null;
}

/**
 * Returns a method-appropriate expiry value when the schema supports it.
 * @param {string} method - APM method code.
 * @param {Object} opts - APM options.
 * @returns {number|null} Expiry value in seconds or null.
 */
function getApmExpiryIn(method, opts) {
    if (!APM_METHODS_WITH_EXPIRY[method]) {
        return null;
    }

    if (opts && opts.expiryIn !== undefined && opts.expiryIn !== null && opts.expiryIn !== '') {
        return Number(opts.expiryIn);
    }

    if (method === 'open_banking') return 200;
    if (method === 'pix') return 1200;
    if (method === 'wechatpay') return 10;

    return null;
}

/**
 * Returns optional device data for methods that support it.
 * @param {string} method - APM method code.
 * @param {Object} opts - APM options.
 * @returns {Object|null} Device data or null.
 */
function buildApmDeviceData(method, opts) {
    if (!APM_METHODS_WITH_DEVICE_DATA[method]) {
        return null;
    }

    if (opts && opts.deviceData) {
        return opts.deviceData;
    }

    return null;
}

/**
 * Returns optional customer data for methods that support it.
 * @param {dw.order.Order} order - The order object.
 * @param {string} method - APM method code.
 * @param {Object} opts - APM options.
 * @returns {Object|null} Customer object or null.
 */
function buildApmCustomer(order, method, opts) {
    if (!APM_METHODS_WITH_CUSTOMER[method]) {
        return null;
    }

    const customer = Object.assign({}, (opts && opts.customer) || {});
    if (!customer.customerId) {
        customer.customerId = getApmCustomerId(order, opts);
    }

    return customer.customerId ? { customerId: String(customer.customerId) } : null;
}

/**
 * Resolves the merchant entity override for APM requests.
 * @param {Object} opts - APM options.
 * @returns {string} Merchant entity.
 */
function getApmMerchantEntity(opts) {
    if (opts && opts.merchant && opts.merchant.entity) {
        return String(opts.merchant.entity);
    }

    if (opts && opts.merchantEntity) {
        return String(opts.merchantEntity);
    }

    return String(Site.getCurrent().getCustomPreferenceValue('MerchantEntity') || '');
}

/**
 * Converts a product line item into Klarna order item shape.
 * @param {dw.order.ProductLineItem} productLineItem - Product line item.
 * @returns {Object} Klarna order item.
 */
function buildKlarnaOrderItem(productLineItem) {
    const quantity = Number(productLineItem.quantityValue || productLineItem.quantity || 1);
    const basePrice = productLineItem.basePrice;
    const adjustedGrossPrice = productLineItem.adjustedGrossPrice;
    const adjustedTax = productLineItem.adjustedTax;
    const proratedPriceAdjustmentPrices = productLineItem.proratedPriceAdjustmentPrices;
    const image = productLineItem.product && productLineItem.product.getImage ? productLineItem.product.getImage('small', 0) : null;
    const totalTaxAmount = adjustedTax ? Math.round(Number(adjustedTax.value) * 100) : 0;
    const totalAmount = adjustedGrossPrice ? Math.round(Number(adjustedGrossPrice.value) * 100) : 0;
    let totalDiscountAmount = 0;
    let unitCost = totalAmount;

    /** @type {*} */
    let dynamicAdjustmentPrices = proratedPriceAdjustmentPrices;

    if (dynamicAdjustmentPrices && typeof dynamicAdjustmentPrices.forEach === 'function') {
        dynamicAdjustmentPrices.forEach(function (price) {
            totalDiscountAmount += Math.round(Math.abs(Number(price.value || 0)) * 100);
        });
    }

    if (basePrice) {
        unitCost = Math.round(Number(basePrice.value) * 100);
    } else if (quantity) {
        unitCost = Math.round(totalAmount / quantity);
    }

    const item = {
        type: 'physical',
        productCode: productLineItem.productID || '',
        name: productLineItem.productName || productLineItem.lineItemText || productLineItem.productID || '',
        quantity: quantity,
        unitOfMeasure: 'item',
        unitCost: unitCost,
        taxRate: 0,
        totalTaxAmount: totalTaxAmount,
        totalDiscountAmount: totalDiscountAmount,
        totalAmount: totalAmount
    };

    if (productLineItem.productID) {
        item.productUrl = URLUtils.https('Product-Show', 'pid', productLineItem.productID).toString();
    }
    if (image && image.absURL) {
        item.imageUrl = image.absURL.toString();
    }

    return item;
}

/**
 * Builds the Klarna order block from the SFCC order unless explicitly overridden.
 * @param {dw.order.Order} order - The order object.
 * @param {Object} opts - APM options.
 * @returns {Object|null} Klarna order block.
 */
function buildKlarnaOrder(order, opts) {
    if (opts && opts.order) {
        return opts.order;
    }

    try {
        const productLineItems = order && order.getProductLineItems ? order.getProductLineItems() : null;
        const iterator = productLineItems && productLineItems.iterator ? productLineItems.iterator() : null;
        const items = [];

        if (iterator) {
            while (iterator.hasNext()) {
                items.push(buildKlarnaOrderItem(iterator.next()));
            }
        }

        const expectedAmount = Math.round(Number(order.totalGrossPrice.value || 0) * 100);
        const itemsAmount = items.reduce(function (total, item) {
            return total + item.totalAmount;
        }, 0);
        const remainingAmount = expectedAmount - itemsAmount;

        if (remainingAmount) {
            const expectedTax = order && order.totalTax ? Math.round(Number(order.totalTax.value || 0) * 100) : 0;
            const itemsTax = items.reduce(function (total, item) {
                return total + item.totalTaxAmount;
            }, 0);

            items.push({
                type: remainingAmount > 0 ? 'shippingFee' : 'discount',
                productCode: remainingAmount > 0 ? 'shipping' : 'discount',
                name: remainingAmount > 0 ? 'Shipping and fees' : 'Order discount',
                quantity: 1,
                unitOfMeasure: 'item',
                unitCost: remainingAmount,
                taxRate: 0,
                totalTaxAmount: expectedTax - itemsTax,
                totalDiscountAmount: 0,
                totalAmount: remainingAmount
            });
        }

        return {
            orderTotalTaxAmount: order && order.totalTax ? Math.round(Number(order.totalTax.value || 0) * 100) : 0,
            termsUrl: (opts && opts.termsUrl) ? String(opts.termsUrl) : URLUtils.https('Home-Show').toString(),
            items: items
        };
    } catch (e) {
        Logger.getLogger('awp').error('buildKlarnaOrder error: {0}', e);
        return null;
    }
}

/**
 * Builds the SEPA customer agreement block.
 * @param {dw.order.Order} order - The order object.
 * @param {Object} opts - APM options.
 * @returns {Object} SEPA customer agreement.
 */
function buildSepaCustomerAgreement(order, opts) {
    if (opts && opts.customerAgreement) {
        return opts.customerAgreement;
    }

    const mandateType = 'oneTime';
    const UUIDUtils = require('dw/util/UUIDUtils');
    const sepaMerchantNumber = Site.getCurrent().getCustomPreferenceValue('WorldpayAPMSepaMerchantNumber');
    const mandateId = 'M-' + String(sepaMerchantNumber || '') + '-' +
        UUIDUtils.createUUID().toString().replace(/-/g, '').substring(0, 23);
    return {
        type: mandateType,
        mandate: {
            type: mandateType,
            mandateId: String(mandateId)
        }
    };
}

/**
 * Builds the APM payment instrument and enriches it per method profile.
 * @param {dw.order.Order} order - The order object.
 * @param {string} method - APM method code.
 * @param {Object} opts - APM options.
 * @returns {Object} APM payment instrument.
 */
function buildApmPaymentInstrument(order, method, opts) {
    const paymentInstrument = {
        type: 'checkout'
    };

    if (APM_METHODS_WITH_COUNTRY[method]) {
        const country = getApmCountryCode(order, opts);
        if (country) {
            paymentInstrument.country = country;
        }
    }

    if (APM_METHODS_WITH_LANGUAGE[method]) {
        const language = getApmLanguage(order, method, opts);
        if (language) {
            paymentInstrument.language = 'en';
        }
    }

    if (APM_METHODS_WITH_BILLING_ADDRESS[method]) {
        const billingAddress = buildApmBillingAddress(order, method === 'trustly', method);
        if (billingAddress) {
            paymentInstrument.billingAddress = billingAddress;
        }
    }

    if (method === 'open_banking') {
        const bankCode = (opts && opts.bankCode) || (opts && opts.paymentInstrument && opts.paymentInstrument.bankCode);
        if (bankCode) {
            paymentInstrument.bankCode = String(bankCode);
        }
    }

    paymentInstrument.sessionHref = String((opts && opts.sessionHref) || '');

    return paymentInstrument;
}

/**
 * Builds the APM payload for Worldpay APM payment processing.
 * @param {dw.order.Order} order - The order object.
 * @param {Object} opts - Options object containing sessionHref, method and resultUrls.
 * @returns {Object} The APM payload object.
 */
function buildApm(order, opts) {
    const utils = require('*/cartridge/scripts/common/utils');
    const method = String((opts && opts.method) || '');
    const merchantEntity = getApmMerchantEntity(opts);
    const narrative = (opts && opts.narrative && opts.narrative.line1)
        ? String(opts.narrative.line1)
        : String(Site.getCurrent().getCustomPreferenceValue('Narrative') || '');
    const payload = {
        transactionReference: utils.buildTransactionReference(order.orderNo),
        merchant: {
            entity: merchantEntity
        },
        instruction: {
            method: method,
            value: {
                currency: order.getCurrencyCode(),
                amount: Math.round(order.totalGrossPrice.value * 100)
            },
            narrative: {
                line1: narrative
            },
            paymentInstrument: buildApmPaymentInstrument(order, method, opts)
        }
    };

    if (method !== 'klarna') {
        payload.orderReference = (opts && opts.orderReference)
            ? String(opts.orderReference)
            : String(order.orderNo);
    }

    if (APM_RESULT_URL_KEYS[method]) {
        const resultUrls = normalizeApmResultUrls(method, opts && opts.resultUrls);
        if (resultUrls) {
            payload.instruction.resultUrls = resultUrls;
        }
    }

    if (method === 'paypal') {
        payload.instruction.settlement = {
            auto: !!Site.getCurrent().getCustomPreferenceValue('AutoCapture')
        };
    }

    if (method === 'klarna') {
        const klarnaOrder = buildKlarnaOrder(order, opts);
        if (klarnaOrder) {
            payload.instruction.order = klarnaOrder;
        }
    }

    if (method === 'sepa') {
        payload.instruction.customerAgreement = buildSepaCustomerAgreement(order, opts);
    }

    const expiryIn = getApmExpiryIn(method, opts);
    if (expiryIn) {
        payload.instruction.expiryIn = expiryIn;
    }

    const deviceData = buildApmDeviceData(method, opts);
    if (deviceData) {
        payload.instruction.deviceData = deviceData;
    }

    const customer = buildApmCustomer(order, method, opts);
    if (customer) {
        payload.instruction.customer = customer;
    }

    return payload;
}

/**
 * Builds the payment payload based on the specified flow (HPP or Checkout SDK)
 * @param {dw.order.Order} order - The order object
 * @param {Object} billingData - The billing data object containing address information
 * @param {Object} token - The token object for saved card payments
 * @param {Object} options - Options object containing flow type and other configuration
 * @returns {Object} The payment payload object
 */
function build(order, billingData, token, options) {
    const flow = options && options.flow ? String(options.flow) : 'HPP';

    if (flow === 'CHECKOUTSDK' || flow === 'DIRECT') {
        return buildCheckoutSdk(order, billingData, options || {});
    }

    if (flow === 'APM') {
        return buildApm(order, options || {});
    }

    return buildHpp(order, billingData, token);
}

module.exports = {
    build: build
};
