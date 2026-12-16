'use strict'

// POST /api/subscriptions: sign up for a plan the way the client's backend does it.
// The backend creates the customer and subscription through the Stripe API; the
// browser then pays the first invoice with Stripe Elements (no Checkout Session).
// The impact.com click ID is written to the subscription metadata.

const { HttpError, getStripe, route, text, withoutEmpty } = require('./_lib/stripe')
const { CURRENCIES, TRIAL_DAYS, findPlan, getPlanPrice, getPromoCoupon } = require('./_lib/catalog')

module.exports = route('POST', async (req, res) => {
  const body = req.body ?? {}
  const email = text(body.email, 200).toLowerCase()
  const plan = findPlan(body.plan)
  const currency = CURRENCIES.includes(body.currency) ? body.currency : null
  const trial = body.trial === true && plan?.id !== 'free'
  const promoCode = text(body.promoCode, 40).toUpperCase()
  const clickId = text(body.clickId, 200)

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address. 有効なメールアドレスを入力してください。')
  if (!plan) throw new HttpError(400, 'Unknown plan.')
  if (!currency) throw new HttpError(400, 'Unknown currency.')

  const stripe = getStripe()
  const [price, coupon] = await Promise.all([getPlanPrice(stripe, plan.id, currency), promoCode ? getPromoCoupon(stripe) : null])

  // A test clock per customer lets the demo fast-forward to renewals and trial ends.
  const testClock = await stripe.testHelpers.testClocks.create({
    frozen_time: Math.floor(Date.now() / 1000),
    name: `impact demo ${email}`.slice(0, 300),
  })
  const customer = await stripe.customers.create({
    email,
    test_clock: testClock.id,
    metadata: withoutEmpty({ impact_demo: '1', impact_click_id: clickId }),
  })

  const subscription = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: price.id }],
    payment_behavior: 'default_incomplete',
    payment_settings: { save_default_payment_method: 'on_subscription' },
    ...(trial ? { trial_period_days: TRIAL_DAYS } : {}),
    ...(coupon ? { discounts: [{ coupon: coupon.id }] } : {}),
    metadata: withoutEmpty({
      impact_demo: '1',
      impact_click_id: clickId,
      plan: plan.id,
      promo_code: promoCode,
      promo_code_owner: promoCode ? 'demo-partner' : '',
    }),
    expand: ['latest_invoice.confirmation_secret', 'pending_setup_intent'],
  })

  // Paid plan: pay the first invoice. Trial: save a card for later. Free: nothing to pay.
  const invoice = subscription.latest_invoice
  let payment = null
  if (invoice?.status === 'open' && invoice.confirmation_secret) {
    payment = { type: 'payment', clientSecret: invoice.confirmation_secret.client_secret }
  } else if (plan.id !== 'free' && subscription.pending_setup_intent) {
    payment = { type: 'setup', clientSecret: subscription.pending_setup_intent.client_secret }
  }

  res.json({ customerId: customer.id, subscriptionId: subscription.id, payment })
})
