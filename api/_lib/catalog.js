'use strict'

// The demo's Stripe catalog. Prices are created in the Stripe account on first use
// and found again by lookup key, so no dashboard setup is needed.

const CURRENCIES = ['usd', 'krw']

// Monthly prices in Stripe minor units (cents for USD; KRW has no minor unit).
const PLANS = [
  { id: 'free', name: 'Free', rank: 0, prices: { usd: 0, krw: 0 } },
  { id: 'basic', name: 'Basic', rank: 1, prices: { usd: 1000, krw: 13000 } },
  { id: 'pro', name: 'Pro', rank: 2, prices: { usd: 3000, krw: 39000 } },
  { id: 'max', name: 'Max', rank: 3, prices: { usd: 10000, krw: 130000 } },
]

const CREDIT_PACK = { id: 'credits_1000', name: '1,000 credits', credits: 1000, prices: { usd: 2000, krw: 26000 } }

const TRIAL_DAYS = 14

// Promo codes are applied as a Stripe coupon on the subscription (not as Stripe
// Promotion Codes), and the entered code is kept in the subscription metadata.
const PROMO_COUPON = { id: 'impact-demo-10-off', percent_off: 10, duration: 'forever', name: 'impact demo promo (10% off)' }

const findPlan = (id) => PLANS.find((plan) => plan.id === id)

async function getPlanPrice(stripe, planId, currency) {
  const plan = findPlan(planId)
  const lookupKey = `impact_demo_${plan.id}_${currency}_monthly`
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 })
  if (data[0]) return data[0]
  return stripe.prices.create({
    lookup_key: lookupKey,
    transfer_lookup_key: true,
    currency,
    unit_amount: plan.prices[currency],
    recurring: { interval: 'month' },
    product_data: { name: `impact demo ${plan.name} plan`, metadata: { impact_demo_plan: plan.id } },
    metadata: { impact_demo_plan: plan.id },
  })
}

async function getPromoCoupon(stripe) {
  try {
    return await stripe.coupons.retrieve(PROMO_COUPON.id)
  } catch (err) {
    if (err.code !== 'resource_missing') throw err
  }
  return stripe.coupons.create(PROMO_COUPON)
}

module.exports = { CURRENCIES, PLANS, CREDIT_PACK, TRIAL_DAYS, findPlan, getPlanPrice, getPromoCoupon }
