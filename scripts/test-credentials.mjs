#!/usr/bin/env node
/**
 * Credential-resolution test for @david18284/dsh-provider-quota.
 *
 * Drives the real plugin and readers with a stubbed `fetch`, so no network or
 * real key is involved. Asserts the per-provider precedence — harness credential
 * store, then environment, then the provider CLI's file — cross-provider
 * isolation, auth fallback, and that a missing key fails with NO_KEY without
 * sending a request at all.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { defaultQuotaProvider, QuotaError } from '../quota.js'

const OPENCODE_BODY = {
  usage: {
    rolling: { percent: 12, status: 'ok', resetsAt: '2030-01-01T00:00:00.000Z' },
    weekly: { percent: 34, status: 'ok', resetsAt: '2030-01-02T00:00:00.000Z' },
    monthly: { percent: 56, status: 'ok', resetsAt: '2030-01-03T00:00:00.000Z' },
  },
}

const COMMANDCODE_BODIES = {
  whoami: { success: true, user: { userName: 'tester' }, org: null },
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
    data: {
      planId: 'individual-goat',
      status: 'active',
      currentPeriodEnd: '2026-11-03T01:26:37.000Z',
    },
  },
  summary: {
    totalMonthlyCredits: 22.2592,
    totalCost: 22.2592,
    totalCount: 5523,
    periodBasis: 'billing-period',
  },
}

/** Authorization header of every stubbed provider request, in order. */
const sent = []

/** Keys the fake CommandCode surface rejects with HTTP 401. */
const rejected = new Set()

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

globalThis.fetch = async (url, init) => {
  const target = String(url)
  const key = init.headers.authorization
  sent.push({ url: target, key })
  if (target.includes('opencode.ai')) return json(OPENCODE_BODY)
  if (!target.includes('api.commandcode.ai')) return json({ error: 'unexpected url' }, 404)
  if (rejected.has(key)) {
    return json({ success: false, error: { code: 'UNAUTHORIZED', status: 401, message: 'rejected' } }, 401)
  }
  const path = new URL(target).pathname
  if (path === '/alpha/whoami') return json(COMMANDCODE_BODIES.whoami)
  if (path === '/alpha/billing/credits') return json(COMMANDCODE_BODIES.credits)
  if (path === '/alpha/billing/subscriptions') return json(COMMANDCODE_BODIES.subscriptions)
  if (path === '/alpha/usage/summary') return json(COMMANDCODE_BODIES.summary)
  return json({ error: 'unexpected path' }, 404)
}

// The reader caches one reply per provider for 30 s; move the clock past that so
// every case performs its own request and exposes the credential it resolved.
const realNow = Date.now
let skew = 0
Date.now = () => realNow() + skew
const nextRead = () => { skew += 60_000 }

/** A host context good enough for `apply`: tool registry, credential seam, no RPC. */
function host(credentials) {
  let tool
  apply({
    tools: { register: (definition) => { tool = definition } },
    get: (name) => (name === 'credentials' ? credentials : undefined),
    provide: () => () => {},
    emit: () => {},
    inject: () => {},
  })
  return tool
}

/** A credential service that resolves exactly the given references. */
const store = (values) => ({
  resolve: async (ref) => (values[ref] === undefined ? undefined : { value: values[ref], source: 'file' }),
})

const scratch = mkdtempSync(join(tmpdir(), 'quota-credentials-'))
const savedEnv = { ...process.env }
let caseId = 0
const cleanEnv = () => {
  rejectAll()
  delete process.env.OPENCODE_API_KEY
  delete process.env.OPENCODE_GO_API_KEY
  delete process.env.COMMANDCODE_GOAT_API_KEY
  delete process.env.COMMAND_CODE_API_KEY
  delete process.env.COMMANDCODE_API_KEY
  delete process.env.COMMANDCODE_API_URL
  process.env.HOME = join(scratch, `home-${++caseId}`)
  // A fresh data home per case keeps one case's auth.json out of the next one.
  process.env.XDG_DATA_HOME = join(process.env.HOME, 'share')
  mkdirSync(process.env.XDG_DATA_HOME, { recursive: true })
}
const rejectAll = () => { rejected.clear() }
const rejectKey = (key) => { rejected.add(`Bearer ${key}`) }

const run = async (credentials, provider = 'opencode-go') => {
  nextRead()
  const tool = host(credentials)
  return await tool.execute({ provider }, { signal: undefined })
}

try {
  // 1. OpenCode key saved in the harness settings under the route's apiKeyEnv name.
  cleanEnv()
  await run(store({ OPENCODE_GO_API_KEY: 'store-route-key' }))
  assert.equal(sent.at(-1).key, 'Bearer store-route-key')
  console.log('ok   OpenCode: harness credential store, OPENCODE_GO_API_KEY reference')

  // 2. OpenCode key saved under the documented name.
  cleanEnv()
  await run(store({ OPENCODE_API_KEY: 'store-doc-key' }))
  assert.equal(sent.at(-1).key, 'Bearer store-doc-key')
  console.log('ok   OpenCode: harness credential store, OPENCODE_API_KEY reference')

  // 3. No credential service at all: the environment still applies.
  cleanEnv()
  process.env.OPENCODE_API_KEY = 'env-key'
  await run(undefined)
  assert.equal(sent.at(-1).key, 'Bearer env-key')
  console.log('ok   OpenCode: environment fallback when the credential seam is absent')

  // 4. Neither store nor environment: the OpenCode CLI file applies.
  cleanEnv()
  mkdirSync(join(process.env.XDG_DATA_HOME, 'opencode'), { recursive: true })
  writeFileSync(
    join(process.env.XDG_DATA_HOME, 'opencode', 'auth.json'),
    JSON.stringify({ 'opencode-go': { key: 'cli-file-key' } }),
  )
  await run(store({}))
  assert.equal(sent.at(-1).key, 'Bearer cli-file-key')
  console.log('ok   OpenCode: CLI auth.json fallback')

  // 5. Nothing configured: NO_KEY, and nothing is sent.
  cleanEnv()
  let before = sent.length
  await assert.rejects(
    () => run(store({})),
    (error) => error instanceof QuotaError && error.code === 'NO_KEY',
  )
  assert.equal(sent.length, before)
  console.log('ok   OpenCode: NO_KEY fails before any request')

  // 6. The reported windows survive the plumbing.
  cleanEnv()
  const opencode = await run(store({ OPENCODE_GO_API_KEY: 'store-route-key' }))
  assert.deepEqual(opencode.windows.map((window) => window.remainingPercent), [88, 66, 44])
  console.log('ok   OpenCode: normalized windows are unaffected')

  // 7. CommandCode route key saved in the harness settings.
  cleanEnv()
  const commandcode = await run(store({ COMMANDCODE_GOAT_API_KEY: 'cc-route-key' }), 'commandcode-goat')
  const routeRequests = sent.slice(-4)
  assert.equal(routeRequests.length, 4)
  assert.ok(routeRequests.every((request) => request.key === 'Bearer cc-route-key'))
  assert.deepEqual(commandcode.windows.map((window) => window.id), ['fiveHour', 'weekly', 'monthly'])
  console.log('ok   CommandCode: harness credential store, COMMANDCODE_GOAT_API_KEY reference')

  // 8. CommandCode key saved under the CLI's documented name.
  cleanEnv()
  await run(store({ COMMAND_CODE_API_KEY: 'cc-doc-key' }), 'commandcode-goat')
  assert.ok(sent.slice(-4).every((request) => request.key === 'Bearer cc-doc-key'))
  console.log('ok   CommandCode: harness credential store, COMMAND_CODE_API_KEY reference')

  // 9. No credential service: CommandCode environment fallback.
  cleanEnv()
  process.env.COMMAND_CODE_API_KEY = 'cc-env-key'
  await run(undefined, 'commandcode-goat')
  assert.ok(sent.slice(-4).every((request) => request.key === 'Bearer cc-env-key'))
  console.log('ok   CommandCode: environment fallback when the credential seam is absent')

  // 10. Neither store nor environment: the CommandCode CLI file applies.
  cleanEnv()
  mkdirSync(join(process.env.HOME, '.commandcode'), { recursive: true })
  writeFileSync(
    join(process.env.HOME, '.commandcode', 'auth.json'),
    JSON.stringify({ apiKey: 'cc-cli-file-key', userName: 'tester' }),
  )
  await run(store({}), 'commandcode-goat')
  assert.ok(sent.slice(-4).every((request) => request.key === 'Bearer cc-cli-file-key'))
  console.log('ok   CommandCode: CLI auth.json fallback')

  // 11. Missing CommandCode key: NO_KEY, and nothing is sent.
  cleanEnv()
  before = sent.length
  await assert.rejects(
    () => run(store({}), 'commandcode-goat'),
    (error) => error instanceof QuotaError && error.code === 'NO_KEY',
  )
  assert.equal(sent.length, before)
  console.log('ok   CommandCode: NO_KEY fails before any request')

  // 12. Each provider reads only its own stored reference.
  cleanEnv()
  before = sent.length
  const both = store({ OPENCODE_GO_API_KEY: 'only-opencode', COMMANDCODE_GOAT_API_KEY: 'only-commandcode' })
  await run(both, 'opencode-go')
  assert.ok(sent.slice(before).every((request) => request.key === 'Bearer only-opencode'))
  before = sent.length
  await run(both, 'commandcode-goat')
  assert.ok(sent.slice(before).every((request) => request.key === 'Bearer only-commandcode'))
  console.log('ok   providers never send each other\'s stored key')

  // 13. A route key the billing API rejects falls through to the environment.
  cleanEnv()
  rejectKey('cc-route-rejected')
  process.env.COMMAND_CODE_API_KEY = 'cc-env-good'
  before = sent.length
  const fallback = await run(store({ COMMANDCODE_GOAT_API_KEY: 'cc-route-rejected' }), 'commandcode-goat')
  assert.equal(fallback.windows.length, 3)
  assert.equal(sent[before].key, 'Bearer cc-route-rejected')
  assert.ok(sent.slice(before).some((request) => request.key === 'Bearer cc-env-good'))
  assert.equal(sent.at(-1).key, 'Bearer cc-env-good')
  console.log('ok   CommandCode: rejected route key falls back to the environment key')

  // 14. Every candidate rejected: UNAUTHORIZED names the provider, not the key.
  cleanEnv()
  rejectKey('cc-route-rejected')
  rejectKey('cc-env-rejected')
  process.env.COMMAND_CODE_API_KEY = 'cc-env-rejected'
  await assert.rejects(
    () => run(store({ COMMANDCODE_GOAT_API_KEY: 'cc-route-rejected' }), 'commandcode-goat'),
    (error) => error instanceof QuotaError
      && error.code === 'UNAUTHORIZED'
      && !error.message.includes('cc-route-rejected')
      && !error.message.includes('cc-env-rejected'),
  )
  console.log('ok   CommandCode: all rejected keys fail with UNAUTHORIZED and no secret')

  // 15. Two readers registered: the default provider is ambiguous.
  assert.throws(
    () => defaultQuotaProvider(),
    (error) => error instanceof QuotaError && error.code === 'AMBIGUOUS_PROVIDER',
  )
  console.log('ok   default provider is ambiguous with two readers')
} finally {
  Date.now = realNow
  process.env = savedEnv
  rmSync(scratch, { recursive: true, force: true })
}
