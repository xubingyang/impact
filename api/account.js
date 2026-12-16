'use strict'

// GET /api/account?customerId=cus_...: the demo customer's subscription, payments,
// and what was sent to impact.com for each payment (read back from Stripe metadata).

const { getStripe, route, idOf, getDemoCustomer, getDemoSubscription } = require('./_lib/stripe')
const { eventTypeName, getSubmission } = require('./_lib/impact')

const BILLING_REASONS = {
  subscription_create: 'First invoice',
  subscription_cycle: 'Renewal',
  subscription_update: 'Upgrade',
}

const impactOf = (metadata = {}) => ({
  status: metadata.impact_status ?? null,
  eventTypeId: metadata.impact_event_type_id ?? null,
  eventTypeName: metadata.impact_event_type_id ? eventTypeName(metadata.impact_event_type_id) : null,
  queuedUri: metadata.impact_queued_uri || null,
})

module.exports = route('GET', async (req, res) => {
  const stripe = getStripe()
  const customer = await getDemoCustomer(stripe, req.query.customerId)
  const clockId = idOf(customer.test_clock)

  const [subscription, clock, invoices, paymentIntents, charges] = await Promise.all([
    getDemoSubscription(stripe, customer.id),
    clockId ? stripe.testHelpers.testClocks.retrieve(clockId) : null,
    stripe.invoices.list({ customer: customer.id, limit: 24, expand: ['data.payments'] }),
    stripe.paymentIntents.list({ customer: customer.id, limit: 24 }),
    stripe.charges.list({ customer: customer.id, limit: 50 }),
  ])

  const disputes = await Promise.all(
    charges.data.filter((charge) => charge.disputed).map((charge) => stripe.disputes.list({ charge: charge.id, limit: 1 }).then(({ data }) => data[0])),
  )
  const chargeByPayment = new Map(charges.data.map((charge) => [idOf(charge.payment_intent), charge]))
  const disputeByCharge = new Map(disputes.filter(Boolean).map((dispute) => [idOf(dispute.charge), dispute]))

  const paymentOf = (paymentIntentId) => {
    const charge = chargeByPayment.get(paymentIntentId)
    if (!charge) return null
    const dispute = disputeByCharge.get(charge.id)
    return {
      paymentIntentId,
      amount: charge.amount,
      amountRefunded: charge.amount_refunded,
      refundSyncedAmount: charge.metadata.impact_refund_synced ? Number(charge.metadata.impact_refund_synced) : null,
      refundQueuedUri: charge.metadata.impact_refund_queued_uri || null,
      dispute: dispute
        ? { reason: dispute.reason, status: dispute.status, impactStatus: dispute.metadata.impact_status ?? null, queuedUri: dispute.metadata.impact_queued_uri || null }
        : null,
    }
  }

  const orders = [
    ...invoices.data
      .filter((invoice) => invoice.status === 'paid')
      .map((invoice) => {
        const paid = invoice.payments?.data?.find((payment) => payment.status === 'paid' && payment.payment?.type === 'payment_intent')
        return {
          kind: 'invoice',
          id: invoice.id,
          date: invoice.status_transitions?.paid_at ?? invoice.created,
          label: BILLING_REASONS[invoice.billing_reason] ?? invoice.billing_reason,
          billingReason: invoice.billing_reason,
          amount: invoice.amount_paid,
          currency: invoice.currency,
          impact: impactOf(invoice.metadata),
          payment: paymentOf(idOf(paid?.payment?.payment_intent)),
        }
      }),
    ...paymentIntents.data
      .filter((paymentIntent) => paymentIntent.metadata.purpose === 'credit_topup' && paymentIntent.status === 'succeeded')
      .map((paymentIntent) => ({
        kind: 'topup',
        id: paymentIntent.id,
        date: paymentIntent.created,
        label: 'Credit top-up',
        billingReason: null,
        amount: paymentIntent.amount_received,
        currency: paymentIntent.currency,
        impact: impactOf(paymentIntent.metadata),
        payment: paymentOf(paymentIntent.id),
      })),
  ].sort((a, b) => b.date - a.date)

  // On request, ask impact.com how it processed each submission (one API call per submission).
  if (req.query.withImpact === '1') {
    const lookups = orders.flatMap((order) => [
      [order.impact, order.impact.queuedUri],
      [order.payment, order.payment?.refundQueuedUri, 'refundSubmission'],
      [order.payment?.dispute, order.payment?.dispute?.queuedUri],
    ]).filter(([, uri]) => uri)
    await Promise.all(lookups.map(async ([target, uri, key = 'submission']) => { target[key] = await getSubmission(uri) }))
  }

  res.json({
    customer: { id: customer.id, email: customer.email },
    subscription: {
      id: subscription.id,
      status: subscription.status,
      plan: subscription.metadata.plan,
      currency: subscription.currency,
      currentPeriodEnd: subscription.items.data[0]?.current_period_end ?? null,
      trialEnd: subscription.trial_end,
      promoCode: subscription.metadata.promo_code ?? null,
      clickId: subscription.metadata.impact_click_id ?? null,
    },
    clock: clock ? { frozenTime: clock.frozen_time, status: clock.status } : null,
    orders,
  })
})
