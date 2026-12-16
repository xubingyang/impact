// Shared browser helpers for the impact.com x Stripe Billing demo pages.
window.StripeDemo = (() => {
  const CUSTOMER_KEY = '_stripe_demo_customer_id'
  const ZERO_DECIMAL = ['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']

  // Same capture as the other pages: a partner link lands with ?irclickid=...
  const params = new URLSearchParams(window.location.search)
  if (params.has('irclickid')) {
    localStorage.setItem('_ir_clickid', params.get('irclickid'))
    if (params.has('iradname')) localStorage.setItem('_ir_ad_name', params.get('iradname'))
  }

  async function api(path, body) {
    const options = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    const response = await fetch(path, options)
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`)
    return data
  }

  const formatMoney = (minor, currency) => {
    const code = currency.toLowerCase()
    const major = ZERO_DECIMAL.includes(code) ? minor : minor / 100
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code.toUpperCase() }).format(major)
  }

  const formatDate = (unixSeconds) =>
    unixSeconds ? new Date(unixSeconds * 1000).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }) : '-'

  const storedClickId = () => {
    const value = localStorage.getItem('_ir_clickid')
    return value && value !== 'null' ? value : ''
  }

  // The partner click ID: saved from ?irclickid= on landing, or else from impact.com's UTT.
  const readImpactClickId = () => new Promise((resolve) => {
    if (storedClickId()) return resolve(storedClickId())
    if (typeof window.ire !== 'function') return resolve('')
    const timer = setTimeout(() => resolve(''), 1500)
    window.ire('generateClickId', (clickId) => {
      clearTimeout(timer)
      resolve(clickId || '')
    })
  })

  // Small DOM builder that only ever sets text, never HTML.
  function h(tag, props = {}, ...children) {
    const element = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on')) element.addEventListener(key.slice(2), value)
      else if (key === 'className') element.className = value
      else if (value !== false && value !== null && value !== undefined) element.setAttribute(key, value === true ? '' : value)
    }
    element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false))
    return element
  }

  // Stripe Payment Element: confirms either a payment (an invoice, a top-up) or a setup (a trial card).
  function mountPayment(stripe, container, { type, clientSecret }) {
    const elements = stripe.elements({ clientSecret, appearance: { theme: 'night', variables: { colorPrimary: '#635bff' } } })
    container.replaceChildren()
    elements.create('payment').mount(container)
    return async (returnUrl) => {
      const options = { elements, confirmParams: { return_url: returnUrl }, redirect: 'if_required' }
      const { error } = type === 'setup' ? await stripe.confirmSetup(options) : await stripe.confirmPayment(options)
      if (error) throw new Error(error.message)
    }
  }

  return {
    api,
    formatMoney,
    formatDate,
    storedClickId,
    readImpactClickId,
    h,
    mountPayment,
    getCustomerId: () => new URLSearchParams(window.location.search).get('customer') || localStorage.getItem(CUSTOMER_KEY) || '',
    setCustomerId: (id) => localStorage.setItem(CUSTOMER_KEY, id),
  }
})()
