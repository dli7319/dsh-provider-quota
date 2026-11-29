#!/usr/bin/env node
/**
 * Credential-resolution test for @david18284/dsh-provider-quota.
 *
 * Drives the real plugin and reader with a stubbed `fetch`, so no network or
 * real key is involved. Asserts the precedence — harness credential store, then
 * environment, then the OpenCode CLI's file — and that a missing key fails with
 * NO_KEY without sending a request at all.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { QuotaError } from '../quota.js'

const USAGE_BODY = {
  usage: {
    rolling: { percent: 12, status: 'ok', resetsAt: '2030-01-01T00:00:00.000Z' },
    weekly: { percent: 34, status: 'ok', resetsAt: '2030-01-02T00:00:00.000Z' },
    monthly: { percent: 56, status: 'ok', resetsAt: '2030-01-03T00:00:00.000Z' },
  },
}

/** Authorization header of every stubbed provider request, in order. */
const sent = []
globalThis.fetch = async (url, init) => {
  sent.push(init.headers.authorization)
  return new Response(JSON.stringify(USAGE_BODY), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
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
  delete process.env.OPENCODE_API_KEY
  delete process.env.OPENCODE_GO_API_KEY
  process.env.HOME = scratch
  // A fresh data home per case keeps one case's auth.json out of the next one.
  process.env.XDG_DATA_HOME = join(scratch, `share-${++caseId}`)
  mkdirSync(process.env.XDG_DATA_HOME, { recursive: true })
}
const run = async (credentials) => {
  nextRead()
  const tool = host(credentials)
  return await tool.execute({}, { signal: undefined })
}

try {
  // 1. Key saved in the harness settings under the route's apiKeyEnv name.
  cleanEnv()
  await run(store({ OPENCODE_GO_API_KEY: 'store-route-key' }))
  assert.equal(sent.at(-1), 'Bearer store-route-key')
  console.log('ok   harness credential store, OPENCODE_GO_API_KEY reference')

  // 2. Key saved under the documented name.
  cleanEnv()
  await run(store({ OPENCODE_API_KEY: 'store-doc-key' }))
  assert.equal(sent.at(-1), 'Bearer store-doc-key')
  console.log('ok   harness credential store, OPENCODE_API_KEY reference')

  // 3. No credential service at all: the environment still applies.
  cleanEnv()
  process.env.OPENCODE_API_KEY = 'env-key'
  await run(undefined)
  assert.equal(sent.at(-1), 'Bearer env-key')
  console.log('ok   environment fallback when the credential seam is absent')

  // 4. Neither store nor environment: the OpenCode CLI file applies.
  cleanEnv()
  mkdirSync(join(process.env.XDG_DATA_HOME, 'opencode'), { recursive: true })
  writeFileSync(
    join(process.env.XDG_DATA_HOME, 'opencode', 'auth.json'),
    JSON.stringify({ 'opencode-go': { key: 'cli-file-key' } }),
  )
  await run(store({}))
  assert.equal(sent.at(-1), 'Bearer cli-file-key')
  console.log('ok   OpenCode CLI auth.json fallback')

  // 5. Nothing configured: NO_KEY, and nothing is sent.
  cleanEnv()
  const before = sent.length
  await assert.rejects(
    () => run(store({})),
    (error) => error instanceof QuotaError && error.code === 'NO_KEY',
  )
  assert.equal(sent.length, before)
  console.log('ok   NO_KEY fails before any request')

  // 6. The reported windows survive the new plumbing.
  cleanEnv()
  const value = await run(store({ OPENCODE_GO_API_KEY: 'store-route-key' }))
  assert.deepEqual(value.windows.map((window) => window.remainingPercent), [88, 66, 44])
  console.log('ok   normalized windows are unaffected')
} finally {
  Date.now = realNow
  process.env = savedEnv
  rmSync(scratch, { recursive: true, force: true })
}
