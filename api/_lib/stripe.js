'use strict'

// Shared helpers for the serverless functions in /api.
// Files under /api whose names start with "_" are not deployed as routes by Vercel.

const Stripe = require('stripe')

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const isTestKey = (key) => /^(sk|rk)_test_/.test(key || '')

let client
function getStripe() {
  const key = process.env.STRIPE_SECRET_KEY
  if (!isTestKey(key)) {
    throw new HttpError(503, 'STRIPE_SECRET_KEY must be set to a Stripe test-mode key (sk_test_...). This demo will not run with live keys.')
  }
  client ??= Stripe(key)
  return client
}

// Wraps a handler: rejects other HTTP methods and turns errors into JSON.
function route(method, handler) {
  return async (req, res) => {
    if (req.method !== method) {
      res.setHeader('Allow', method)
      return res.status(405).json({ error: 'Method not allowed' })
    }
    try {
      await handler(req, res)
    } catch (err) {
      console.error(err)
      const status = err instanceof HttpError ? err.status : err.type === 'StripeInvalidRequestError' || err.type === 'StripeCardError' ? 400 : 500
      res.status(status).json({ error: err.message || 'Server error' })
    }
  }
}

const text = (value, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const withoutEmpty = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null && value !== ''))
const idOf = (value) => (typeof value === 'string' ? value : value?.id ?? null)

// Every customer this demo creates is tagged, and the API only acts on tagged customers.
async function getDemoCustomer(stripe, customerId) {
  if (!/^cus_[A-Za-z0-9]+$/.test(customerId || '')) throw new HttpError(400, 'Invalid customer ID.')
  const customer = await stripe.customers.retrieve(customerId)
  if (customer.deleted || customer.metadata?.impact_demo !== '1') throw new HttpError(404, 'Demo customer not found.')
  return customer
}

async function getDemoSubscription(stripe, customerId) {
  const { data } = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 1 })
  if (!data[0]) throw new HttpError(404, 'This customer has no subscription.')
  return data[0]
}

// Renewals and upgrades charge off-session, so the subscription needs a saved card.
async function ensureDefaultPaymentMethod(stripe, subscription) {
  if (subscription.default_payment_method) return
  const { data } = await stripe.paymentMethods.list({ customer: idOf(subscription.customer), limit: 1 })
  if (data[0]) await stripe.subscriptions.update(subscription.id, { default_payment_method: data[0].id })
}

module.exports = {
  HttpError,
  getStripe,
  isTestKey,
  route,
  text,
  withoutEmpty,
  idOf,
  getDemoCustomer,
  getDemoSubscription,
  ensureDefaultPaymentMethod,
}
