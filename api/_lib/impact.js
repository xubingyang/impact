'use strict'

// Minimal impact.com Brand API client (server-side only).
// Docs: https://integrations.impact.com/brand-api-reference/reference/conversions/conversions.md
//       https://integrations.impact.com/brand-api-reference/reference/actions/actions.md

const crypto = require('node:crypto')
const { HttpError } = require('./stripe')

const IMPACT = {
  // Program (campaign) ID, from the tracking link https://xubingyang.pxf.io/c/1111/1648074/19133
  campaignId: 19133,
  eventTypes: {
    onlineSales: { id: 51038, name: 'Online Sales' },
    firstSubscription: { id: 109650, name: 'First Subscription' },
    recurringSubscription: { id: 109651, name: 'Recurring Subscription' },
  },
}

const eventTypeName = (id) => Object.values(IMPACT.eventTypes).find((type) => type.id === Number(id))?.name ?? `Event type ${id}`

// impact.com accepts customer emails only as a SHA1 (or SHA256) hash.
const hashEmail = (email) => (email ? crypto.createHash('sha1').update(email.trim().toLowerCase()).digest('hex') : undefined)

function account() {
  const sid = process.env.IMPACT_ACCOUNT_SID
  const token = process.env.IMPACT_AUTH_TOKEN
  if (!sid || !token) throw new HttpError(503, 'IMPACT_ACCOUNT_SID and IMPACT_AUTH_TOKEN must be set.')
  return { sid, authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` }
}

async function call(method, path, params) {
  const { sid, authorization } = account()
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') body.append(key, String(value))
  }
  const response = await fetch(`https://api.impact.com/Advertisers/${sid}${path}`, {
    method,
    headers: { Authorization: authorization, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  const raw = await response.text()
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    data = { raw: raw.slice(0, 500) }
  }
  if (!response.ok) {
    throw new Error(`impact.com ${method} ${path} returned HTTP ${response.status}: ${JSON.stringify(data).slice(0, 500)}`)
  }
  return data
}

// POST /Conversions: returns { Status: 'QUEUED', QueuedUri }.
const submitConversion = (params) => call('POST', '/Conversions', { CampaignId: IMPACT.campaignId, ...params })

// PUT /Actions: change the sale amount of an action (partial refund).
const modifyAction = (params) => call('PUT', '/Actions', params)

// DELETE /Actions: reverse an action (full refund, dispute).
const reverseAction = (params) => call('DELETE', '/Actions', params)

// How impact.com processed a submission: Queued, In Progress or Complete, plus any error.
// A submission is not visible (404) until impact.com starts processing it.
async function getSubmission(queuedUri) {
  const { sid, authorization } = account()
  if (!/^\/Advertisers\/[^/]+\/APISubmissions\/[A-Za-z0-9-]+$/.test(queuedUri || '') || !queuedUri.startsWith(`/Advertisers/${sid}/`)) return null
  try {
    const response = await fetch(`https://api.impact.com${queuedUri}`, { headers: { Authorization: authorization, Accept: 'application/json' } })
    if (response.status === 404) return { status: 'Queued' }
    if (!response.ok) return { status: 'Unknown', error: `HTTP ${response.status}` }
    const data = await response.json()
    return { status: data.Status, error: [data.ErrorType, data.ErrorReason].filter(Boolean).join(': ') || null }
  } catch (err) {
    return { status: 'Unknown', error: err.message }
  }
}

module.exports = { IMPACT, eventTypeName, hashEmail, submitConversion, modifyAction, reverseAction, getSubmission }
