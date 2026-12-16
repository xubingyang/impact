'use strict'

// Local development server: `npm run local`, then open http://localhost:3000
//
// Serves the site and runs the /api functions the way Vercel does. Stripe cannot send
// webhooks to localhost, so instead this polls Stripe's event list every few seconds
// and passes new events to the same handler the deployed webhook uses.

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
try {
  process.loadEnvFile(path.join(ROOT, '.env.local'))
} catch (err) {
  if (err.code !== 'ENOENT') throw err
}

const { getStripe } = require('../api/_lib/stripe')
const { EVENT_TYPES, RetryLater, handleStripeEvent } = require('../api/_lib/sync')

const PORT = Number(process.env.PORT) || 3000
const STATIC_DIRS = ['assets', 'order', 'signup', 'subscribe', 'account']
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}

// /api/foo -> api/foo.js. Files under api/_lib are helpers, not routes (as on Vercel).
function findApiHandler(pathname) {
  const name = pathname.slice('/api/'.length)
  if (!/^[a-z0-9-]+$/.test(name)) return null
  const file = path.join(ROOT, 'api', `${name}.js`)
  return fs.existsSync(file) ? require(file) : null
}

// Adds the request/response helpers Vercel's Node.js runtime provides.
async function serveApi(req, res, url, handler) {
  res.status = (code) => {
    res.statusCode = code
    return res
  }
  res.json = (value) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(value))
  }
  req.query = Object.fromEntries(url.searchParams)
  if (handler.config?.api?.bodyParser !== false) {
    let raw = ''
    for await (const chunk of req) raw += chunk
    try {
      req.body = raw && (req.headers['content-type'] || '').includes('application/json') ? JSON.parse(raw) : undefined
    } catch {
      return res.status(400).json({ error: 'Invalid JSON' })
    }
  }
  await handler(req, res)
}

// Only the site's own folders are served: never the project root, which holds .env.local.
function serveStatic(res, pathname) {
  const file = path.resolve(ROOT, `.${decodeURIComponent(pathname)}`)
  const parts = path.relative(ROOT, file).split(path.sep).filter(Boolean)
  const allowed = parts.length === 0 || (STATIC_DIRS.includes(parts[0]) && !parts.some((part) => part.startsWith('.')))
  const target = allowed && fs.existsSync(file) && fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file
  if (!allowed || !fs.existsSync(target)) {
    res.statusCode = 404
    return res.end('Not found')
  }
  res.setHeader('Content-Type', TYPES[path.extname(target)] ?? 'application/octet-stream')
  fs.createReadStream(target).pipe(res)
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    try {
      if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname)
      const handler = findApiHandler(url.pathname)
      if (!handler) {
        res.statusCode = 404
        return res.end(JSON.stringify({ error: 'Not found' }))
      }
      await serveApi(req, res, url, handler)
    } catch (err) {
      if (!(err instanceof URIError)) console.error(err)
      if (!res.headersSent) {
        res.statusCode = err instanceof URIError ? 400 : 500
        res.end('Server error')
      }
    }
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`impact x Stripe demo: http://localhost:${PORT}`)
    pollStripeEvents()
  })

// --- Stripe event polling (stands in for the webhook) ---
// Failed events are retried with backoff, like Stripe retries webhooks. "Retry later"
// (impact.com still processing the purchase) is retried until it succeeds; other errors 5 times.
const POLL_INTERVAL_MS = 3000
const MAX_ATTEMPTS = 5
const retryDelay = (attempt) => Math.min(15000 * 2 ** (attempt - 1), 10 * 60 * 1000)
const startedAt = Math.floor(Date.now() / 1000) - 5
const handled = new Set()
const retries = new Map()

async function pollStripeEvents() {
  try {
    const { data } = await getStripe().events.list({ created: { gte: startedAt }, types: EVENT_TYPES, limit: 100 })
    for (const event of data.reverse()) {
      const retry = retries.get(event.id)
      if (handled.has(event.id) || (retry && Date.now() < retry.nextAt)) continue
      try {
        const result = await handleStripeEvent(event)
        handled.add(event.id)
        retries.delete(event.id)
        console.log(`[stripe] ${event.type} ${event.id} ${JSON.stringify(result)}`)
      } catch (err) {
        const attempt = (retry?.attempt ?? 0) + 1
        const giveUp = !(err instanceof RetryLater) && attempt >= MAX_ATTEMPTS
        if (giveUp) handled.add(event.id)
        else retries.set(event.id, { attempt, nextAt: Date.now() + retryDelay(attempt) })
        console.error(`[stripe] ${event.type} ${event.id} attempt ${attempt}${giveUp ? ', giving up' : `, retry in ${retryDelay(attempt) / 1000}s`}: ${err.message}`)
      }
    }
  } catch (err) {
    console.error(`[stripe] polling failed: ${err.message}`)
  }
  setTimeout(pollStripeEvents, POLL_INTERVAL_MS)
}
