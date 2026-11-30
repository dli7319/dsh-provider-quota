#!/usr/bin/env node
/**
 * CommandCode reader tests for @david18284/dsh-provider-quota.
 *
 * Stubs `fetch` with the payload shapes CommandCode's undocumented `/alpha`
 * billing surface returns, and exercises normalization, the synthesized
 * monthly credit-pool window, optional-endpoint degradation, and every named
 * failure. No network and no real key are involved.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchQuota, QuotaError } from '../quota.js'

const WHOAMI = { success: true, user: { userName: 'tester' }, org: { id: 'org_123' } }

const CREDITS = {
  credits: { monthlyCredits: 47.7163, purchasedCredits: 0, freeCredits: 0 },
  windowLimits: {
    limited: true,
    fiveHour: { used: 0.37, cap: 14, resetAt: 1792408772244 },
    weekly: { used: 15.28, cap: 35, resetAt: '2026-10-20T12:00:00.000Z' },
  },
}

const SUBSCRIPTIONS = {
  success: true,
  data: {
    planId: 'individual-goat',
    status: 'active',
    currentPeriodStart: '2026-10-03T01:26:37.000Z',
    currentPeriodEnd: '2026-11-03T01:26:37.000Z',
  },
}

const SUMMARY = {
  totalMonthlyCredits: 22.2592,
  totalCost: 22.2592,
  totalCount: 5523,
  periodBasis: 'billing-period',
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

/** Every request URL, in order, for the current case. */
let requests = []

/** The current fake CommandCode surface. */
let surface = defaultSurface()

function defaultSurface(overrides = {}) {
  return (target) => {
    const path = new URL(target).pathname
    if (overrides[path] !== undefined) return overrides[path]()
    if (path === '/alpha/whoami') return json(WHOAMI)
    if (path === '/alpha/billing/credits') return json(CREDITS)
    if (path === '/alpha/billing/subscriptions') return json(SUBSCRIPTIONS)
    if (path === '/alpha/usage/summary') return json(SUMMARY)
    return json({ error: 'unexpected path' }, 404)
  }
}

globalThis.fetch = async (url) => {
  const target = String(url)
  requests.push(target)
  return surface(target)
}

// Each read must bypass the reader's 30 s cache.
const realNow = Date.now
let skew = 0
Date.now = () => realNow() + skew
const nextRead = () => { skew += 60_000 }

const scratch = mkdtempSync(join(tmpdir(), 'quota-commandcode-'))
const savedEnv = { ...process.env }
const cleanEnv = () => {
  delete process.env.COMMANDCODE_GOAT_API_KEY
  delete process.env.COMMAND_CODE_API_KEY
  delete process.env.COMMANDCODE_API_KEY
  delete process.env.COMMANDCODE_API_URL
  process.env.HOME = scratch
}

/** Start a fresh case: clean environment, fresh request log, default surface. */
const start = (overrides = {}) => {
  cleanEnv()
  requests = []
  surface = defaultSurface(overrides)
  nextRead()
}

const read = () => fetchQuota('commandcode-goat', { apiKey: 'cc-test-key' })

const expectCode = async (promise, code) => {
  await assert.rejects(promise, (error) => error instanceof QuotaError && error.code === code)
}

try {
  // 1. Full fixture: three windows, org-scoped URLs, mixed reset forms.
  start()
  const full = await read()
  assert.equal(full.provider, 'commandcode-goat')
  assert.equal(full.label, 'CommandCode GOAT')
  assert.deepEqual(full.windows.map((window) => window.id), ['fiveHour', 'weekly', 'monthly'])
  const [fiveHour, weekly, monthly] = full.windows
  assert.equal(fiveHour.usedPercent, 2.6)
  assert.equal(fiveHour.remainingPercent, 97.4)
  assert.equal(fiveHour.resetsAt, new Date(1792408772244).toISOString())
  assert.equal(weekly.usedPercent, 43.7)
  assert.equal(weekly.remainingPercent, 56.3)
  assert.equal(weekly.resetsAt, '2026-10-20T12:00:00.000Z')
  assert.equal(monthly.usedPercent, 31.8)
  assert.equal(monthly.remainingPercent, 68.2)
  assert.equal(monthly.resetsAt, '2026-11-03T01:26:37.000Z')
  assert.equal(requests.length, 4)
  const billing = requests.filter((url) => url.includes('/alpha/billing/') || url.includes('/alpha/usage/'))
  assert.equal(billing.length, 3)
  assert.ok(billing.every((url) => new URL(url).searchParams.get('orgId') === 'org_123'))
  console.log('ok   full fixture: windows, percentages, resets, and org-scoped requests')

  // 2. Monthly falls back to totalCost when totalMonthlyCredits is absent.
  start({
    '/alpha/billing/credits': () => json({
      credits: { monthlyCredits: 90 },
      windowLimits: CREDITS.windowLimits,
    }),
    '/alpha/usage/summary': () => json({ totalCost: 10, periodBasis: 'billing-period' }),
  })
  const costOnly = await read()
  assert.equal(costOnly.windows.find((window) => window.id === 'monthly').usedPercent, 10)
  console.log('ok   monthly uses totalCost when totalMonthlyCredits is absent')

  // 3. Both optional endpoints fail: the two rolling windows still report.
  start({
    '/alpha/billing/subscriptions': () => json({ error: 'down' }, 500),
    '/alpha/usage/summary': () => json({ error: 'down' }, 500),
  })
  const degraded = await read()
  assert.deepEqual(degraded.windows.map((window) => window.id), ['fiveHour', 'weekly'])
  console.log('ok   optional endpoint failures degrade to the rolling windows')

  // 4. Subscription failure keeps the monthly percentage but omits its reset.
  start({
    '/alpha/billing/subscriptions': () => json({ error: 'down' }, 500),
  })
  const noReset = await read()
  const monthlyWithoutReset = noReset.windows.find((window) => window.id === 'monthly')
  assert.equal(monthlyWithoutReset.usedPercent, 31.8)
  assert.equal('resetsAt' in monthlyWithoutReset, false)
  console.log('ok   monthly survives a subscription failure without inventing a reset')

  // 5. Exceeded rolling window is reported as exhausted.
  start({
    '/alpha/billing/credits': () => json({
      credits: CREDITS.credits,
      windowLimits: {
        limited: true,
        fiveHour: { used: 14, cap: 14, exceeded: true, resetAt: 1792408772244 },
        weekly: CREDITS.windowLimits.weekly,
      },
    }),
  })
  const exhausted = (await read()).windows.find((window) => window.id === 'fiveHour')
  assert.equal(exhausted.status, 'exhausted')
  assert.equal(exhausted.usedPercent, 100)
  assert.equal(exhausted.remainingPercent, 0)
  console.log('ok   exceeded rolling window is exhausted at 100/0')

  // 6. Numeric strings and a numeric-string reset are coerced.
  start({
    '/alpha/billing/credits': () => json({
      credits: { monthlyCredits: '50' },
      windowLimits: {
        fiveHour: { used: '4', cap: '14', resetAt: '1792408772244' },
        weekly: { used: '15.28', cap: '35', resetAt: '1792459909026' },
      },
    }),
    '/alpha/usage/summary': () => json({ totalMonthlyCredits: '50' }),
  })
  const stringly = await read()
  assert.equal(stringly.windows.find((window) => window.id === 'fiveHour').usedPercent, 28.6)
  assert.equal(stringly.windows.find((window) => window.id === 'monthly').usedPercent, 50)
  console.log('ok   numeric strings and numeric-string resets are coerced')

  // 7. No usable windows at all.
  start({
    '/alpha/billing/credits': () => json({ credits: { monthlyCredits: 0 }, windowLimits: {} }),
    '/alpha/usage/summary': () => json({}),
  })
  await expectCode(read(), 'NO_WINDOWS')
  console.log('ok   empty window data fails with NO_WINDOWS')

  // 8. Named HTTP and parsing failures.
  start({ '/alpha/whoami': () => json({ error: 'unauthorized' }, 401) })
  await expectCode(read(), 'UNAUTHORIZED')
  console.log('ok   HTTP 401 -> UNAUTHORIZED')

  start({ '/alpha/whoami': () => json({ error: 'forbidden' }, 403) })
  await expectCode(read(), 'NO_PLAN')
  console.log('ok   HTTP 403 -> NO_PLAN')

  start({ '/alpha/billing/credits': () => json({ error: 'moved' }, 404) })
  await expectCode(read(), 'ENDPOINT_MOVED')
  console.log('ok   HTTP 404 -> ENDPOINT_MOVED')

  start({ '/alpha/billing/credits': () => json({ error: 'slow down' }, 429) })
  await expectCode(read(), 'RATE_LIMITED')
  console.log('ok   HTTP 429 -> RATE_LIMITED')

  start({ '/alpha/billing/credits': () => new Response('not json', { status: 200 }) })
  await expectCode(read(), 'BAD_RESPONSE')
  console.log('ok   non-JSON 200 -> BAD_RESPONSE')

  // 9. COMMANDCODE_API_URL overrides the host and trims a trailing slash.
  start()
  process.env.COMMANDCODE_API_URL = 'https://staging.example.test/'
  await read()
  assert.ok(requests.length === 4)
  assert.ok(requests.every((url) => url.startsWith('https://staging.example.test/alpha/')))
  console.log('ok   COMMANDCODE_API_URL overrides the API host')

  // 10. A corrupt CLI credential file is named instead of ignored.
  cleanEnv()
  requests = []
  surface = defaultSurface()
  nextRead()
  mkdirSync(join(scratch, '.commandcode'), { recursive: true })
  writeFileSync(join(scratch, '.commandcode', 'auth.json'), '{ not json')
  await expectCode(fetchQuota('commandcode-goat', {}), 'AUTH_FILE_INVALID')
  assert.equal(requests.length, 0)
  console.log('ok   invalid CommandCode auth.json -> AUTH_FILE_INVALID before any request')
} finally {
  Date.now = realNow
  process.env = savedEnv
  rmSync(scratch, { recursive: true, force: true })
}
