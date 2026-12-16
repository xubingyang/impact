'use strict'

// POST /api/renewal: fast-forward the customer's Stripe test clock past the end of
// the current period (or the trial), so Stripe bills the next invoice
// (billing_reason = subscription_cycle) as it would a month later.

const { HttpError, getStripe, route, idOf, getDemoCustomer, getDemoSubscription, ensureDefaultPaymentMethod } = require('./_lib/stripe')

// Stripe finalizes and charges a renewal invoice about an hour after the period starts.
const PAST_RENEWAL = 2 * 60 * 60

module.exports = route('POST', async (req, res) => {
  const stripe = getStripe()
  const customer = await getDemoCustomer(stripe, req.body?.customerId)
  const clockId = idOf(customer.test_clock)
  if (!clockId) throw new HttpError(409, 'This customer has no test clock.')

  const clock = await stripe.testHelpers.testClocks.retrieve(clockId)
  if (clock.status !== 'ready') throw new HttpError(409, 'The previous renewal is still running. Wait a moment. 処理中です。少々お待ちください。')

  const subscription = await getDemoSubscription(stripe, customer.id)
  if (!['active', 'trialing', 'past_due'].includes(subscription.status)) throw new HttpError(409, `The subscription is ${subscription.status}.`)
  await ensureDefaultPaymentMethod(stripe, subscription)

  const periodEnd = subscription.status === 'trialing' ? subscription.trial_end : subscription.items.data[0].current_period_end
  const frozenTime = Math.max(periodEnd, clock.frozen_time) + PAST_RENEWAL
  await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: frozenTime })
  res.json({ advancingTo: frozenTime })
})
