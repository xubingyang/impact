'use strict'

// Stripe amounts are in the currency's minor unit, except for zero-decimal
// currencies such as KRW and JPY, where 1 means ₩1. impact.com expects major units.
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'])

const isZeroDecimal = (currency) => ZERO_DECIMAL.has(String(currency).toLowerCase())

const toMajor = (minor, currency) => (isZeroDecimal(currency) ? minor : minor / 100)

// Rounds a major-unit amount to what the currency can express.
const roundMajor = (amount, currency) => (isZeroDecimal(currency) ? Math.round(amount) : Math.round(amount * 100) / 100)

module.exports = { isZeroDecimal, toMajor, roundMajor }
