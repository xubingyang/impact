'use strict'

// GET /api/config: what the browser needs to render the plans and Stripe Elements.
// Pages show the Stripe demo only when this answers 200, so they still work as a
// static site (e.g. GitHub Pages) without the API.

const { HttpError, isTestKey, route } = require('./_lib/stripe')
const { CURRENCIES, PLANS, CREDIT_PACK, TRIAL_DAYS } = require('./_lib/catalog')
const { IMPACT } = require('./_lib/impact')

module.exports = route('GET', (req, res) => {
  const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY
  if (!isTestKey(process.env.STRIPE_SECRET_KEY) || !/^pk_test_/.test(publishableKey || '')) {
    throw new HttpError(503, 'Stripe test keys are not configured.')
  }
  res.json({ publishableKey, currencies: CURRENCIES, plans: PLANS, creditPack: CREDIT_PACK, trialDays: TRIAL_DAYS, eventTypes: IMPACT.eventTypes })
})
