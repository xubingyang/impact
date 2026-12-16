'use strict'

// POST /api/refunds: refund half or all of a payment in Stripe, as support staff would.
// The charge.refunded event then updates impact.com.

const { HttpError, getStripe, route, idOf, getDemoCustomer } = require('./_lib/stripe')

module.exports = route('POST', async (req, res) => {
  const stripe = getStripe()
  const customer = await getDemoCustomer(stripe, req.body?.customerId)
  const paymentIntentId = req.body?.paymentIntentId
  if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId || '')) throw new HttpError(400, 'Invalid payment.')

  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] })
  const charge = paymentIntent.latest_charge
  if (idOf(paymentIntent.customer) !== customer.id || !charge) throw new HttpError(404, 'Payment not found.')

  const remaining = charge.amount - charge.amount_refunded
  const amount = req.body?.portion === 'half' ? Math.min(Math.floor(charge.amount / 2), remaining) : remaining
  if (amount <= 0) throw new HttpError(409, 'This payment is already fully refunded.')

  const refund = await stripe.refunds.create({ payment_intent: paymentIntent.id, amount, metadata: { impact_demo: '1' } })
  res.json({ refundId: refund.id, amount: refund.amount, currency: refund.currency })
})
