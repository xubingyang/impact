'use strict'

// POST /api/stripe-webhook: Stripe event destination for the deployed site.
// Register https://<domain>/api/stripe-webhook in Stripe for the events in
// _lib/sync.js (EVENT_TYPES) and put its signing secret in STRIPE_WEBHOOK_SECRET.

const { getStripe } = require('./_lib/stripe')
const { RetryLater, handleStripeEvent } = require('./_lib/sync')

// The signature covers the exact bytes Stripe sent, so read the body unparsed.
async function readRawBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  return Buffer.concat(chunks)
}

async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) return res.status(503).json({ error: 'STRIPE_WEBHOOK_SECRET is not set.' })

  let event
  try {
    event = getStripe().webhooks.constructEvent(await readRawBody(req), req.headers['stripe-signature'], secret)
  } catch (err) {
    return res.status(400).json({ error: `Webhook signature verification failed: ${err.message}` })
  }

  try {
    const result = await handleStripeEvent(event)
    console.log(event.type, event.id, JSON.stringify(result))
    res.status(200).json({ received: true, result })
  } catch (err) {
    // A non-2xx answer makes Stripe retry the event later.
    console.error(event.type, event.id, err)
    res.status(err instanceof RetryLater ? 409 : 500).json({ error: err.message })
  }
}

module.exports = handler
module.exports.config = { api: { bodyParser: false } }
