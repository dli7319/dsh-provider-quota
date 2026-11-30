#!/usr/bin/env node
/**
 * `providerQuota` service tests for @david18284/dsh-provider-quota.
 *
 * Drives `apply` with a stubbed context and a stubbed provider surface, so no
 * network or real key is involved. Covers the service contract the routing
 * plugin depends on: unsupported providers resolve undefined, `maxAgeMs` is
 * acceptable staleness rather than a new TTL floor, concurrent reads share one
 * request, every window is classified, updates fire once per provider read, and
 * a failed read leaves the previous cache intact.
 */
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { QuotaError } from '../quota.js'

/** OpenCode Go fixture with all three reported windows. */
const OPENCODE_BODY = {
  usage: {
    rolling: { percent: 12, status: 'ok', resetsAt: '2030-01-01T00:00:00.000Z' },
    weekly: { percent: 34, status: 'ok', resetsAt: '2030-01-02T00:00:00.000Z' },
    monthly: { percent: 56, status: 'ok', resetsAt: '2030-01-03T00:00:00.000Z' },
  },
}

/** CommandCode GOAT fixtures for the four `/alpha` calls. */
const COMMANDCODE_BODIES = {
  whoami: { success: true, user: { userName: 'tester' }, org: { id: 'org_123' } },
  credits: {
    credits: { monthlyCredits: 47.7163, purchasedCredits: 0, freeCredits: 0 },
    windowLimits: {
      limited: true,
      fiveHour: { used: 0.37, cap: 14, resetAt: 1792408772244 },
      weekly: { used: 15.28, cap: 35, resetAt: 1792459909026 },
    },
  },
  subscriptions: {
    success: true,
    data: { planId: 'individual-goat', status: 'active', currentPeriodEnd: '2030-01-03T01:26:37.000Z' },
  },
  summary: { totalMonthlyCredits: 22.2592, totalCost: 22.2592, periodBasis: 'billing-period' },
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

/** Requests issued by the current case, in order. */
let requests = []

/** Fake provider surface for the current case; may return a promise. */
let handler = defaultHandler

/** Default fake surface: OpenCode usage plus the four CommandCode endpoints. */
function defaultHandler(target) {
  if (target === 'https://opencode.ai/zen/go/v1/usage') return json(OPENCODE_BODY)
  const path = new URL(target).pathname
  if (path === '/alpha/whoami') return json(COMMANDCODE_BODIES.whoami)
  if (path === '/alpha/billing/credits') return json(COMMANDCODE_BODIES.credits)
  if (path === '/alpha/billing/subscriptions') return json(COMMANDCODE_BODIES.subscriptions)
  if (path === '/alpha/usage/summary') return json(COMMANDCODE_BODIES.summary)
  return json({ error: 'unexpected path' }, 404)
}

globalThis.fetch = async (url, init) => {
  requests.push(String(url))
  return await handler(String(url), init)
}

/** A credential service that resolves exactly the given references. */
const store = (values) => ({
  resolve: async (ref) => (values[ref] === undefined ? undefined : { value: values[ref], source: 'test' }),
})

/**
 * Apply the plugin to a stub context and expose the service it provides.
 * @returns the context, the `providerQuota` implementation, and emitted events.
 */
function makeHost() {
  const services = new Map()
  const events = []
  const ctx = {
    tools: { register: () => {} },
    get: (name) => (name === 'credentials' ? store({
      OPENCODE_GO_API_KEY: 'oc-test-key',
      COMMANDCODE_GOAT_API_KEY: 'cc-test-key',
    }) : services.get(name)),
    provide: (name, value) => {
      services.set(name, value)
      return () => services.delete(name)
    },
    emit: (name, payload) => { events.push({ name, payload }) },
    inject: () => {},
  }
  apply(ctx)
  return { ctx, service: services.get('providerQuota'), events }
}

/** The `provider-quota/updated` events emitted by one host. */
const updates = (events) => events.filter((event) => event.name === 'provider-quota/updated')

// Freeze the clock so staleness is exact; move it between cases so each one
// starts from a cache older than the default 30 s.
const realNow = Date.now
const realFetch = globalThis.fetch
let now = Date.UTC(2030, 0, 1)
Date.now = () => now
const advance = (ms) => { now += ms }

/** Start a fresh case: clock past the cache, fresh request log and surface. */
const begin = () => {
  advance(60_000)
  requests = []
  handler = defaultHandler
}

const allowedKinds = new Set(['burst', 'period', 'cycle'])

try {
  // 1. Unsupported provider resolves undefined without a request or event.
  {
    begin()
    const { service, events } = makeHost()
    assert.deepEqual(service.supported(), ['opencode-go', 'commandcode-goat'])
    assert.ok(Object.isFrozen(service.supported()))
    assert.equal(await service.read('unknown'), undefined)
    assert.equal(requests.length, 0)
    assert.equal(updates(events).length, 0)
    console.log('ok   read(unknown) resolves undefined without reading or emitting')
  }

  // 2. Default maxAge serves the cache; the update event fires once.
  {
    begin()
    const { service, events } = makeHost()
    const first = await service.read('opencode-go')
    assert.equal(requests.length, 1)
    const second = await service.read('opencode-go')
    assert.equal(second, first)
    assert.equal(requests.length, 1)
    assert.equal(updates(events).length, 1)
    assert.equal(updates(events)[0].payload.provider, 'opencode-go')
    assert.equal(updates(events)[0].payload.snapshot, first)
    console.log('ok   default maxAge serves the cache and emits once')
  }

  // 3. maxAgeMs 0 refetches and Infinity accepts a stale reply.
  {
    begin()
    const { service, events } = makeHost()
    const first = await service.read('opencode-go')
    advance(5_000)
    const forced = await service.read('opencode-go', { maxAgeMs: 0 })
    assert.notEqual(forced, first)
    assert.equal(requests.length, 2)
    assert.equal(updates(events).length, 2)
    advance(120_000)
    const stale = await service.read('opencode-go', { maxAgeMs: Number.POSITIVE_INFINITY })
    assert.equal(stale, forced)
    assert.equal(requests.length, 2)
    assert.equal(updates(events).length, 2)
    const fresh = await service.read('opencode-go')
    assert.notEqual(fresh, forced)
    assert.equal(requests.length, 3)
    assert.equal(updates(events).length, 3)
    console.log('ok   maxAgeMs 0 refetches, Infinity serves stale, default expires at 30 s')
  }

  // 4. Concurrent reads for one provider share one provider request.
  {
    begin()
    const { service, events } = makeHost()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    handler = async () => {
      await gate
      return json(OPENCODE_BODY)
    }
    const first = service.read('opencode-go', { maxAgeMs: 0 })
    const second = service.read('opencode-go', { maxAgeMs: 0 })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(requests.length, 1)
    release()
    const [a, b] = await Promise.all([first, second])
    assert.equal(a, b)
    assert.equal(requests.length, 1)
    assert.equal(updates(events).length, 1)
    console.log('ok   concurrent reads share one provider request and one event')
  }

  // 5. Both readers classify every window and report known window lengths.
  {
    begin()
    const { service, events } = makeHost()
    const opencode = await service.read('opencode-go')
    assert.deepEqual(opencode.windows.map((window) => window.kind), ['burst', 'period', 'cycle'])
    assert.equal(opencode.windows[0].periodMs, 18_000_000)
    assert.equal(opencode.windows[1].periodMs, 604_800_000)
    assert.equal('periodMs' in opencode.windows[2], false)
    const commandcode = await service.read('commandcode-goat')
    assert.deepEqual(commandcode.windows.map((window) => window.id), ['fiveHour', 'weekly', 'monthly'])
    assert.deepEqual(commandcode.windows.map((window) => window.kind), ['burst', 'period', 'cycle'])
    assert.equal(commandcode.windows[0].periodMs, 18_000_000)
    assert.equal(commandcode.windows[1].periodMs, 604_800_000)
    assert.equal('periodMs' in commandcode.windows[2], false)
    for (const window of [...opencode.windows, ...commandcode.windows]) {
      assert.ok(allowedKinds.has(window.kind))
      assert.ok(window.remainingPercent >= 0 && window.remainingPercent <= 100)
    }
    assert.equal(requests.length, 5)
    assert.equal(updates(events).length, 2)
    console.log('ok   windows carry kind; burst and period carry periodMs')
  }

  // 6. A failed refetch throws QuotaError and keeps the previous cache.
  {
    begin()
    const { service, events } = makeHost()
    const cached = await service.read('opencode-go')
    const before = requests.length
    handler = async (target) => (target === 'https://opencode.ai/zen/go/v1/usage'
      ? json({ error: 'down' }, 500)
      : defaultHandler(target))
    await assert.rejects(
      () => service.read('opencode-go', { maxAgeMs: 0 }),
      (error) => error instanceof QuotaError && error.code === 'HTTP_ERROR',
    )
    assert.equal(requests.length, before + 1)
    assert.equal(updates(events).length, 1)
    const survived = await service.read('opencode-go', { maxAgeMs: Number.POSITIVE_INFINITY })
    assert.equal(survived, cached)
    assert.equal(requests.length, before + 1)
    assert.equal(updates(events).length, 1)
    console.log('ok   a failed refetch throws QuotaError and leaves the cache intact')
  }

  // 7. The caller's signal reaches the provider request.
  {
    begin()
    const { service, events } = makeHost()
    const controller = new AbortController()
    let forwarded
    handler = async (_target, init) => {
      forwarded = init?.signal
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return json(OPENCODE_BODY)
    }
    controller.abort()
    await assert.rejects(
      () => service.read('opencode-go', { maxAgeMs: 0, signal: controller.signal }),
      (error) => error instanceof QuotaError && error.code === 'TIMEOUT',
    )
    assert.equal(forwarded?.aborted, true)
    assert.equal(updates(events).length, 0)
    console.log('ok   the service forwards the caller signal to the reader')
  }
} finally {
  Date.now = realNow
  globalThis.fetch = realFetch
}
