'use strict'

// POST /api/upgrade: move to a higher plan. The proration is invoiced immediately
// (billing_reason = subscription_update) and charged to the saved card.

const { HttpError, getStripe, route, getDemoCustomer, getDemoSubscription, ensureDefaultPaymentMethod } = require('./_lib/stripe')
const { findPlan, getPlanPrice } = require('./_lib/catalog')

module.exports = route('POST', async (req, res) => {
  const stripe = getStripe()
  const customer = await getDemoCustomer(stripe, req.body?.customerId)
  const subscription = await getDemoSubscription(stripe, customer.id)
  const current = findPlan(subscription.metadata.plan)
  const target = findPlan(req.body?.plan)

  if (!['active', 'trialing'].includes(subscription.status)) throw new HttpError(409, `The subscription is ${subscription.status}.`)
  if (!target || target.rank <= (current?.rank ?? 0)) throw new HttpError(400, 'Choose a higher plan than the current one.')

  const price = await getPlanPrice(stripe, target.id, subscription.currency)
  await ensureDefaultPaymentMethod(stripe, subscription)
  const updated = await stripe.subscriptions.update(subscription.id, {
    items: [{ id: subscription.items.data[0].id, price: price.id }],
    proration_behavior: 'always_invoice',
    metadata: { plan: target.id },
    expand: ['latest_invoice.confirmation_secret'],
  })

  // No saved card yet (e.g. upgrading from Free): the browser pays the invoice with Elements.
  const invoice = updated.latest_invoice
  const payment = invoice?.status === 'open' && invoice.confirmation_secret
    ? { type: 'payment', clientSecret: invoice.confirmation_secret.client_secret }
    : null
  res.json({ plan: target.id, payment })
})
