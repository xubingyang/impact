'use strict'

// POST /api/topups: a one-time credit top-up charged directly with a PaymentIntent
// (no invoice, no Checkout Session). The browser confirms it with Stripe Elements.

const { getStripe, route, text, withoutEmpty, getDemoCustomer } = require('./_lib/stripe')
const { CURRENCIES, CREDIT_PACK } = require('./_lib/catalog')

module.exports = route('POST', async (req, res) => {
  const stripe = getStripe()
  const customer = await getDemoCustomer(stripe, req.body?.customerId)
  const currency = CURRENCIES.includes(customer.currency) ? customer.currency : 'usd'
  const clickId = text(req.body?.clickId, 200) || customer.metadata.impact_click_id

  const paymentIntent = await stripe.paymentIntents.create({
    amount: CREDIT_PACK.prices[currency],
    currency,
    customer: customer.id,
    description: `impact demo top-up: ${CREDIT_PACK.name}`,
    automatic_payment_methods: { enabled: true },
    metadata: withoutEmpty({
      impact_demo: '1',
      purpose: 'credit_topup',
      sku: CREDIT_PACK.id,
      credits: String(CREDIT_PACK.credits),
      impact_click_id: clickId,
    }),
  })
  res.json({ clientSecret: paymentIntent.client_secret })
})
