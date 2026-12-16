'use strict'

// Turns Stripe events into impact.com conversions, modifications and reversals.
// Used by the Vercel webhook (api/stripe-webhook.js) and by the local server's event poller.
//
//   invoice.paid, first paid invoice of a subscription   -> First Subscription
//     (billing_reason subscription_create, or the first subscription_cycle after a free trial)
//   invoice.paid, any later paid invoice                 -> Recurring Subscription
//     (renewals: subscription_cycle; upgrades: subscription_update)
//   invoice.paid for $0 / ₩0 (free trial, Free plan)     -> not sent: no revenue
//   payment_intent.succeeded for a credit top-up         -> Online Sales
//   charge.refunded                                      -> modify (partial) or reverse (full) the action
//   charge.dispute.created                               -> reverse the action
//
// What has been sent is written back to the Stripe object's metadata (impact_*),
// which makes Stripe's webhook retries safe and lets the account page show the result.

const { getStripe, idOf } = require('./stripe')
const { toMajor, roundMajor } = require('./money')
const { IMPACT, hashEmail, submitConversion, modifyAction, reverseAction, getSubmission } = require('./impact')

class RetryLater extends Error {}

// Test clocks move Stripe's time into the future; impact.com needs a real date.
const eventDate = (unixSeconds) => new Date(Math.min((unixSeconds || Infinity) * 1000, Date.now())).toISOString()

const sum = (amounts) => (amounts ?? []).reduce((total, { amount }) => total + amount, 0)

// Invoice numbers are assigned in sequence at finalization (e.g. ABCD1234-0002), so they
// order a subscription's invoices even when a test clock gives them the same timestamp.
const finalizedBefore = (a, b) =>
  a.number && b.number ? a.number.localeCompare(b.number, 'en', { numeric: true }) < 0 : a.created < b.created

async function onInvoicePaid(stripe, { id }) {
  const invoice = await stripe.invoices.retrieve(id)
  const subscription = invoice.parent?.subscription_details
  const metadata = subscription?.metadata ?? {}
  if (metadata.impact_demo !== '1') return { skipped: 'not a demo subscription invoice' }
  if (invoice.metadata?.impact_status) return { skipped: `already ${invoice.metadata.impact_status}` }

  if (invoice.amount_paid === 0) {
    await stripe.invoices.update(invoice.id, { metadata: { impact_status: 'skipped_zero_amount' } })
    return { skipped: 'zero amount (trial or Free plan)' }
  }

  const { data: paidInvoices } = await stripe.invoices.list({ subscription: idOf(subscription.subscription), status: 'paid', limit: 100 })
  const paidBefore = paidInvoices.some((other) => other.id !== invoice.id && other.amount_paid > 0 && finalizedBefore(other, invoice))
  const eventType = paidBefore ? IMPACT.eventTypes.recurringSubscription : IMPACT.eventTypes.firstSubscription

  const { currency } = invoice
  const discount = sum(invoice.total_discount_amounts)
  const saleAmount = toMajor(invoice.subtotal - discount, currency)
  const result = await submitConversion({
    EventTypeId: eventType.id,
    EventDate: eventDate(invoice.status_transitions?.paid_at),
    OrderId: invoice.id,
    ClickId: metadata.impact_click_id,
    CustomerId: idOf(invoice.customer),
    CustomerEmail: hashEmail(invoice.customer_email),
    CurrencyCode: currency.toUpperCase(),
    OrderPromoCode: metadata.promo_code,
    OrderDiscount: discount ? toMajor(discount, currency) : undefined,
    ItemSku1: `plan_${metadata.plan}`,
    ItemName1: invoice.lines?.data?.[0]?.description ?? `${metadata.plan} plan`,
    ItemCategory1: 'subscription',
    ItemQuantity1: 1,
    ItemSubTotal1: toMajor(invoice.subtotal, currency),
    Note: `Stripe billing_reason: ${invoice.billing_reason}`,
  })

  await stripe.invoices.update(invoice.id, {
    metadata: {
      impact_status: 'sent',
      impact_event_type_id: String(eventType.id),
      impact_amount: String(saleAmount),
      impact_queued_uri: result.QueuedUri ?? '',
    },
  })
  return { sent: eventType.name, orderId: invoice.id, result }
}

async function onPaymentIntentSucceeded(stripe, { id, metadata }) {
  if (metadata?.purpose !== 'credit_topup' || metadata.impact_demo !== '1') return { skipped: 'not a demo credit top-up' }
  const paymentIntent = await stripe.paymentIntents.retrieve(id, { expand: ['customer'] })
  if (paymentIntent.metadata.impact_status) return { skipped: `already ${paymentIntent.metadata.impact_status}` }

  const { currency } = paymentIntent
  const eventType = IMPACT.eventTypes.onlineSales
  const saleAmount = toMajor(paymentIntent.amount_received, currency)
  const result = await submitConversion({
    EventTypeId: eventType.id,
    EventDate: eventDate(paymentIntent.created),
    OrderId: paymentIntent.id,
    ClickId: paymentIntent.metadata.impact_click_id,
    CustomerId: idOf(paymentIntent.customer),
    CustomerEmail: hashEmail(paymentIntent.customer?.email),
    CurrencyCode: currency.toUpperCase(),
    ItemSku1: paymentIntent.metadata.sku,
    ItemName1: paymentIntent.description,
    ItemCategory1: 'credits',
    ItemQuantity1: 1,
    ItemSubTotal1: saleAmount,
  })

  await stripe.paymentIntents.update(paymentIntent.id, {
    metadata: {
      impact_status: 'sent',
      impact_event_type_id: String(eventType.id),
      impact_amount: String(saleAmount),
      impact_queued_uri: result.QueuedUri ?? '',
    },
  })
  return { sent: eventType.name, orderId: paymentIntent.id, result }
}

// The impact.com order a charge belongs to: a credit top-up PaymentIntent or a subscription invoice.
async function findImpactOrder(stripe, charge) {
  const paymentIntentId = idOf(charge.payment_intent)
  if (!paymentIntentId) return null
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId)
  if (paymentIntent.metadata.purpose === 'credit_topup') {
    return paymentIntent.metadata.impact_demo === '1' ? { id: paymentIntent.id, metadata: paymentIntent.metadata } : null
  }

  const { data } = await stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: paymentIntentId }, limit: 1 })
  const invoiceId = idOf(data[0]?.invoice)
  if (!invoiceId) return null
  const invoice = await stripe.invoices.retrieve(invoiceId)
  if (invoice.parent?.subscription_details?.metadata?.impact_demo !== '1') return null
  return { id: invoice.id, metadata: invoice.metadata }
}

// A refund or dispute can arrive before the purchase has been sent, or before impact.com
// has finished processing it into an action; changing the action has to wait until then.
async function sentImpactOrder(stripe, charge) {
  const order = await findImpactOrder(stripe, charge)
  if (!order || order.metadata.impact_status === 'skipped_zero_amount') return null
  if (order.metadata.impact_status !== 'sent') throw new RetryLater(`${order.id} has not been sent to impact.com yet.`)

  const submission = await getSubmission(order.metadata.impact_queued_uri)
  if (submission?.error && submission.status === 'Complete') return { ...order, rejected: submission.error }
  if (submission && submission.status !== 'Complete') throw new RetryLater(`impact.com is still processing ${order.id} (${submission.status}).`)
  return order
}

async function onChargeRefunded(stripe, { id }) {
  const charge = await stripe.charges.retrieve(id)
  if (charge.metadata.impact_refund_synced === String(charge.amount_refunded)) return { skipped: 'refund already synced' }
  const order = await sentImpactOrder(stripe, charge)
  if (!order) return { skipped: 'no impact.com order for this charge' }
  if (order.rejected) return { skipped: `impact.com rejected the purchase: ${order.rejected}` }

  const identity = { ActionTrackerId: order.metadata.impact_event_type_id, OrderId: order.id }
  let result
  if (charge.refunded) {
    result = await reverseAction({ ...identity, DispositionCode: 'ITEM_RETURNED' })
  } else {
    const kept = (charge.amount - charge.amount_refunded) / charge.amount
    const amount = roundMajor(Number(order.metadata.impact_amount) * kept, charge.currency)
    result = await modifyAction({ ...identity, Amount: amount, Reason: 'ITEM_RETURNED' })
  }

  await stripe.charges.update(charge.id, {
    metadata: { impact_refund_synced: String(charge.amount_refunded), impact_refund_queued_uri: result.QueuedUri ?? '' },
  })
  return { [charge.refunded ? 'reversed' : 'modified']: order.id, result }
}

async function onDisputeCreated(stripe, { id }) {
  const dispute = await stripe.disputes.retrieve(id)
  if (dispute.metadata.impact_status) return { skipped: `already ${dispute.metadata.impact_status}` }
  const charge = await stripe.charges.retrieve(idOf(dispute.charge))
  const order = await sentImpactOrder(stripe, charge)
  if (!order) return { skipped: 'no impact.com order for this charge' }
  if (order.rejected) return { skipped: `impact.com rejected the purchase: ${order.rejected}` }

  const result = await reverseAction({
    ActionTrackerId: order.metadata.impact_event_type_id,
    OrderId: order.id,
    DispositionCode: dispute.reason === 'fraudulent' ? 'CONS_FRAUD' : 'OTHER',
  })
  await stripe.disputes.update(dispute.id, { metadata: { impact_status: 'reversed', impact_queued_uri: result.QueuedUri ?? '' } })
  return { reversed: order.id, result }
}

const HANDLERS = {
  'invoice.paid': onInvoicePaid,
  'payment_intent.succeeded': onPaymentIntentSucceeded,
  'charge.refunded': onChargeRefunded,
  'charge.dispute.created': onDisputeCreated,
}

const EVENT_TYPES = Object.keys(HANDLERS)

async function handleStripeEvent(event) {
  const handler = HANDLERS[event.type]
  if (!handler) return { skipped: `unhandled event type ${event.type}` }
  return handler(getStripe(), event.data.object)
}

module.exports = { EVENT_TYPES, RetryLater, handleStripeEvent }
