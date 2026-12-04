'use strict';

const BasketMgr = require('dw/order/BasketMgr');
const PaymentMgr = require('dw/order/PaymentMgr');
const PaymentStatusCodes = require('dw/order/PaymentStatusCodes');
const Resource = require('dw/web/Resource');

const CREDIT_CARD = 'CREDIT_CARD';
const FIELD_NAMES = {
    cardHolderName: 'dwfrm_billing_creditCardFields_cardOwner',
    cardType: 'dwfrm_billing_creditCardFields_cardType',
    cardNumber: 'dwfrm_billing_creditCardFields_cardNumber',
    expirationMonth: 'dwfrm_billing_creditCardFields_expirationMonth',
    expirationYear: 'dwfrm_billing_creditCardFields_expirationYear',
    cvc: 'dwfrm_billing_creditCardFields_securityCode',
    preferredCardBrand: 'dwfrm_billing_awpDirectPreferredCardBrand',
    availableCardBrands: 'dwfrm_billing_awpDirectAvailableCardBrands',
    billingFirstName: 'dwfrm_billing_addressFields_firstName',
    billingLastName: 'dwfrm_billing_addressFields_lastName'
};

const CARD_TYPE_ALIASES = {
    visa: ['visa', 'Visa'],
    mastercard: ['mastercard', 'MasterCard', 'Master Card'],
    maestro: ['maestro', 'Maestro'],
    amex: ['amex', 'Amex', 'American Express'],
    cartesbancaires: ['cartesBancaires', 'Cartes Bancaires'],
    diners: ['diners', 'Diners', 'Diners Club'],
    jcb: ['jcb', 'JCB'],
    discover: ['discover', 'Discover'],
    eftposau: ['eftposAU', 'Eftpos AU']
};

/**
 * Reads a request value from the form or parameter map.
 * @param {Object} req - Current request-like object.
 * @param {string} name - Parameter name.
 * @returns {string} Request value.
 */
function getRequestValue(req, name) {
    if (req && req.form && req.form[name] !== undefined && req.form[name] !== null) {
        return String(req.form[name]);
    }

    if (req && req.httpParameterMap && req.httpParameterMap[name] && req.httpParameterMap[name].value) {
        return String(req.httpParameterMap[name].stringValue);
    }

    return '';
}

/**
 * Normalizes a cardholder name.
 * @param {string} value - Raw name.
 * @returns {string} Normalized name.
 */
function normalizeName(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

/**
 * Strips non-digit characters.
 * @param {string} value - Raw value.
 * @returns {string} Digits only.
 */
function digitsOnly(value) {
    return String(value || '').replace(/\D+/g, '');
}

/**
 * Normalizes card type text for comparison only.
 * @param {string} value - Raw card type.
 * @returns {string} Normalized card type.
 */
function normalizeCardType(value) {
    return String(value || '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Normalizes a card brand value returned by the BIN lookup.
 * @param {string} value - Raw brand value.
 * @returns {string} Normalized brand or empty string.
 */
function normalizeCardBrand(value) {
    const brand = String(value || '').replace(/\s+/g, '').trim();
    return /^[A-Za-z]+$/.test(brand) ? brand : '';
}

/**
 * Parses a comma-separated card brand list.
 * @param {string[]|string} value - Raw brand list.
 * @returns {Array} Unique normalized brands.
 */
function parseCardBrands(value) {
    const seen = [];

    return (Array.isArray(value) ? value : String(value || '').split(','))
        .map(normalizeCardBrand)
        .filter(function (brand) {
            if (!brand || seen.indexOf(brand) !== -1) return false;
            seen.push(brand);
            return true;
        });
}

/**
 * Converts an SFCC collection-like object to an array.
 * @param {Object} collection - Collection-like value.
 * @returns {Array} Array values.
 */
function collectionToArray(collection) {
    const values = [];
    let i;
    let iterator;

    if (!collection) return values;

    if (typeof collection.length === 'number') {
        for (i = 0; i < collection.length; i += 1) {
            values.push(collection[i]);
        }
        return values;
    }

    if (collection.iterator) {
        iterator = collection.iterator();
        while (iterator.hasNext()) {
            values.push(iterator.next());
        }
    }

    return values;
}

/**
 * Gets a configured payment card type.
 * @param {dw.order.PaymentCard} card - Payment card.
 * @returns {string} Card type.
 */
function getCardType(card) {
    if (!card) return '';
    return card.getCardType ? String(card.getCardType()) : String(card.cardType || '');
}

/**
 * Adds a payment card to a candidate list once.
 * @param {Array} cards - Candidate cards.
 * @param {Array} seenCardTypes - Seen card types.
 * @param {string} cardType - Card type to load.
 */
function addPaymentCard(cards, seenCardTypes, cardType) {
    const card = cardType ? PaymentMgr.getPaymentCard(String(cardType)) : null;
    let configuredType;

    if (!card) return;

    configuredType = getCardType(card);
    if (card && configuredType && seenCardTypes.indexOf(configuredType) === -1) {
        seenCardTypes.push(configuredType);
        cards.push(card);
    }
}

/**
 * Reads payment cards from the CREDIT_CARD payment method.
 * @param {Object} req - Current request.
 * @returns {Array} Applicable payment cards.
 */
function getApplicablePaymentCards(req) {
    const method = PaymentMgr.getPaymentMethod(CREDIT_CARD);
    const basket = BasketMgr.getCurrentBasket();
    const customer = req && req.currentCustomer && req.currentCustomer.raw ? req.currentCustomer.raw : null;
    const countryCode = req && req.geolocation ? req.geolocation.countryCode : null;
    const paymentAmount = basket && basket.totalGrossPrice ? basket.totalGrossPrice.value : 0;

    if (!method) return [];

    if (method.getApplicablePaymentCards) {
        return collectionToArray(method.getApplicablePaymentCards(customer, countryCode, paymentAmount));
    }

    return [];
}

/**
 * Builds fallback card candidates when applicable cards cannot be read.
 * @param {string} cardType - Submitted card type.
 * @returns {Array} Candidate cards.
 */
function getFallbackPaymentCards(cardType) {
    const cards = [];
    const seenCardTypes = [];
    const normalized = normalizeCardType(cardType);

    addPaymentCard(cards, seenCardTypes, cardType);
    Object.keys(CARD_TYPE_ALIASES).forEach(function (key) {
        const aliases = CARD_TYPE_ALIASES[key];
        let i;

        if (!normalized || key === normalized || aliases.map(normalizeCardType).indexOf(normalized) !== -1) {
            for (i = 0; i < aliases.length; i += 1) {
                addPaymentCard(cards, seenCardTypes, aliases[i]);
            }
        }
    });

    return cards;
}

/**
 * Checks whether a verify status is an error.
 * @param {dw.system.Status} status - Status object.
 * @returns {boolean} True when the status is an error.
 */
function isStatusError(status) {
    if (!status) return true;
    return status.isError ? status.isError() : !!status.error;
}

/**
 * Reads a status item code.
 * @param {Object} item - Status item.
 * @returns {string} Status code.
 */
function getStatusCode(item) {
    if (!item) return '';
    return item.getCode ? String(item.getCode()) : String(item.code || '');
}

/**
 * Checks whether a verify status contains a specific code.
 * @param {dw.system.Status} status - Status object.
 * @param {string} code - Status code.
 * @returns {boolean} True when present.
 */
function statusHasCode(status, code) {
    const items = collectionToArray(status && status.getItems ? status.getItems() : status && status.items);
    let i;

    if (getStatusCode(status) === String(code)) return true;

    for (i = 0; i < items.length; i += 1) {
        if (getStatusCode(items[i]) === String(code)) return true;
    }

    return false;
}

/**
 * Builds a field error object for SFRA checkout responses.
 * @param {string} fieldName - Field input name.
 * @param {string} resourceKey - Resource key.
 * @returns {Object} Field error object.
 */
function buildFieldError(fieldName, resourceKey) {
    const error = {};
    error[fieldName] = Resource.msg(resourceKey, 'creditCard', null);
    return error;
}

/**
 * Adds PaymentCard.verify errors to SFRA field errors.
 * @param {Array} errors - Existing field errors.
 * @param {dw.system.Status} status - Verify status.
 */
function addVerifyErrors(errors, status) {
    let added = false;

    if (statusHasCode(status, PaymentStatusCodes.CREDITCARD_INVALID_EXPIRATION_DATE)) {
        errors.push(buildFieldError(FIELD_NAMES.expirationMonth, 'error.expired.credit.card'));
        added = true;
    }

    if (statusHasCode(status, PaymentStatusCodes.CREDITCARD_INVALID_SECURITY_CODE)) {
        errors.push(buildFieldError(FIELD_NAMES.cvc, 'error.invalid.security.code'));
        added = true;
    }

    if (statusHasCode(status, PaymentStatusCodes.CREDITCARD_INVALID_CARD_NUMBER)) {
        errors.push(buildFieldError(FIELD_NAMES.cardNumber, 'error.invalid.card.number'));
        added = true;
    }

    if (!added) {
        errors.push(buildFieldError(FIELD_NAMES.cardNumber, 'error.card.information.error'));
    }
}

/**
 * Checks if a verified card matches the submitted card type preference.
 * @param {dw.order.PaymentCard} card - Payment card.
 * @param {string} cardType - Submitted card type.
 * @returns {boolean} True when the types match.
 */
function matchesSubmittedCardType(card, cardType) {
    const configuredType = normalizeCardType(getCardType(card));
    const submittedType = normalizeCardType(cardType);
    const aliases = CARD_TYPE_ALIASES[configuredType] || [];

    return !!submittedType && (configuredType === submittedType || aliases.map(normalizeCardType).indexOf(submittedType) !== -1);
}

/**
 * Checks whether a configured SFCC payment card matches a Worldpay brand.
 * @param {dw.order.PaymentCard} card - Payment card.
 * @param {string} brand - Worldpay brand.
 * @returns {boolean} True when the values match.
 */
function matchesLookupBrand(card, brand) {
    const configuredType = normalizeCardType(getCardType(card));
    const normalizedBrand = normalizeCardType(brand);
    const aliases = CARD_TYPE_ALIASES[configuredType] || [];

    return !!normalizedBrand && (configuredType === normalizedBrand || aliases.map(normalizeCardType).indexOf(normalizedBrand) !== -1);
}

/**
 * Filters lookup brands against configured CREDIT_CARD payment cards.
 * @param {string[]|string} brands - Raw lookup brands.
 * @param {Object} req - Current request.
 * @returns {Array} Brands allowed by SFCC payment-card configuration.
 */
function filterPaymentCardBrands(brands, req) {
    const lookupBrands = parseCardBrands(brands);
    const cards = getApplicablePaymentCards(req);
    const filtered = [];
    let i;
    let j;

    if (!cards.length) return lookupBrands;

    for (i = 0; i < lookupBrands.length; i += 1) {
        for (j = 0; j < cards.length; j += 1) {
            if (matchesLookupBrand(cards[j], lookupBrands[i])) {
                filtered.push(lookupBrands[i]);
                break;
            }
        }
    }

    return filtered;
}

/**
 * Verifies submitted card values against configured SFCC payment cards.
 * @param {Object} cardData - Submitted card values.
 * @param {Object} req - Current request.
 * @returns {Object} Verification result.
 */
function verifyCardData(cardData, req) {
    const cards = getApplicablePaymentCards(req).concat(getFallbackPaymentCards(cardData.cardType));
    const matches = [];
    let firstErrorStatus = null;
    let i;
    let card;
    let status;

    for (i = 0; i < cards.length; i += 1) {
        card = cards[i];
        status = card && card.verify
            ? card.verify(cardData.expirationMonth, cardData.expirationYear, cardData.cardNumber, cardData.cvc)
            : null;

        if (!isStatusError(status)) {
            matches.push({ card: card, status: status });
        } else if (!firstErrorStatus) {
            firstErrorStatus = status;
        }
    }

    if (matches.length) {
        for (i = 0; i < matches.length; i += 1) {
            if (matchesSubmittedCardType(matches[i].card, cardData.cardType)) {
                return { isValid: true, card: matches[i].card, status: matches[i].status };
            }
        }

        return { isValid: true, card: matches[0].card, status: matches[0].status };
    }

    return { isValid: false, card: null, status: firstErrorStatus };
}

/**
 * Validates direct checkout card data.
 * @param {Object} cardData - Card values.
 * @param {Object} req - Current request.
 * @returns {Object} Validation result.
 */
function validateCardData(cardData, req) {
    const errors = [];
    const holder = normalizeName(cardData.cardHolderName)
        || normalizeName([cardData.billingFirstName, cardData.billingLastName].join(' '));
    const verifiedData = {
        cardType: cardData.cardType,
        cardNumber: digitsOnly(cardData.cardNumber),
        expirationMonth: Number(cardData.expirationMonth),
        expirationYear: Number(cardData.expirationYear),
        cvc: digitsOnly(cardData.cvc)
    };
    const verification = verifyCardData(verifiedData, req);
    const verifiedCardType = getCardType(verification.card);
    const availableCardBrands = filterPaymentCardBrands(cardData.availableCardBrands, req);
    const preferredCardBrand = normalizeCardBrand(cardData.preferredCardBrand);
    let routingCardBrand = verifiedCardType;

    if (!verification.isValid) {
        addVerifyErrors(errors, verification.status);
    }

    if (!errors.length && availableCardBrands.length > 1 && availableCardBrands.indexOf(preferredCardBrand) === -1) {
        const brandError = {};
        brandError[FIELD_NAMES.preferredCardBrand] = Resource.msg('checkout.card.validation.brand.required', 'worldpay', null);
        errors.push(brandError);
    }

    if (availableCardBrands.length === 1) {
        routingCardBrand = availableCardBrands[0];
    } else if (availableCardBrands.indexOf(preferredCardBrand) !== -1) {
        routingCardBrand = preferredCardBrand;
    }

    return {
        isValid: errors.length === 0,
        fieldErrors: errors,
        card: errors.length === 0 ? {
            cardHolderName: holder,
            cardNumber: verifiedData.cardNumber,
            expiryMonth: verifiedData.expirationMonth,
            expiryYear: verifiedData.expirationYear,
            cvc: verifiedData.cvc,
            cardType: verifiedCardType,
            preferredCardBrand: routingCardBrand,
            availableCardBrands: availableCardBrands
        } : null
    };
}

/**
 * Reads direct checkout card data from a request and validates it.
 * @param {Object} req - Current request-like object.
 * @returns {Object} Validation result.
 */
function readCardData(req) {
    return validateCardData({
        cardHolderName: getRequestValue(req, FIELD_NAMES.cardHolderName),
        cardType: getRequestValue(req, FIELD_NAMES.cardType),
        cardNumber: getRequestValue(req, FIELD_NAMES.cardNumber),
        expirationMonth: getRequestValue(req, FIELD_NAMES.expirationMonth),
        expirationYear: getRequestValue(req, FIELD_NAMES.expirationYear),
        cvc: getRequestValue(req, FIELD_NAMES.cvc),
        preferredCardBrand: getRequestValue(req, FIELD_NAMES.preferredCardBrand),
        availableCardBrands: getRequestValue(req, FIELD_NAMES.availableCardBrands),
        billingFirstName: getRequestValue(req, FIELD_NAMES.billingFirstName),
        billingLastName: getRequestValue(req, FIELD_NAMES.billingLastName)
    }, req);
}

module.exports = {
    FIELD_NAMES: FIELD_NAMES,
    getRequestValue: getRequestValue,
    normalizeName: normalizeName,
    digitsOnly: digitsOnly,
    normalizeCardBrand: normalizeCardBrand,
    parseCardBrands: parseCardBrands,
    filterPaymentCardBrands: filterPaymentCardBrands,
    validateCardData: validateCardData,
    readCardData: readCardData
};
