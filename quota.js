/**
 * OpenCode Go quota reader.
 *
 * Resolves the local OpenCode API key (the same credential the OpenCode CLI
 * stores) and reads the provider-reported usage windows from the Go usage
 * endpoint. Shared by the `provider_quota` agent tool and the Web UI RPC
 * channel, so both surfaces report identical numbers.
 *
 * @module @david18284/dsh-provider-quota/quota
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Provider endpoint that reports the Go plan's three rolling windows. */
export const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'

/**
 * Credential references consulted for the Go key, most specific first.
 *
 * The first is the reference the harness stores when a key is saved for the
 * `opencode-go` route (`apiKeyEnv: OPENCODE_GO_API_KEY`); the second is the
 * documented environment variable. A stored key is only reachable through one
 * of these names: the harness credential store keeps values out of the process
 * environment, so `process.env` alone never sees a key saved in settings.
 */
export const CREDENTIAL_REFS = Object.freeze(['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY'])

/** One usage window, in reporting order. */
const WINDOWS = [
  { id: 'rolling', key: 'fiveHour', label: '5h' },
  { id: 'weekly', key: 'weekly', label: 'Weekly' },
  { id: 'monthly', key: 'monthly', label: 'Monthly' },
]

/** Cooperative request budget for one provider call. */
const DEFAULT_TIMEOUT_MS = 15_000

/** How long one provider reply serves later reads, so a poll loop stays cheap. */
const CACHE_TTL_MS = 30_000

/** A quota read that failed for a reason worth naming to the user or model. */
export class QuotaError extends Error {
  /**
   * @param code - stable machine-readable reason.
   * @param message - human-readable explanation.
   */
  constructor(code, message) {
    super(message)
    this.name = 'QuotaError'
    this.code = code
  }
}

/** Last successful reply per provider, shared by every caller in this process. */
const caches = new Map()

/** Reads currently in flight per provider, so concurrent callers share one request. */
const inflights = new Map()

/**
 * Candidate OpenCode credential files, most specific first.
 * @param explicit - configured file, when one is set.
 * @returns file paths to try.
 */
function authFileCandidates(explicit) {
  if (explicit) return [explicit]
  const files = []
  const dataHome = process.env.XDG_DATA_HOME
  if (dataHome) files.push(join(dataHome, 'opencode', 'auth.json'))
  files.push(join(homedir(), '.local', 'share', 'opencode', 'auth.json'))
  return files
}

/**
 * Resolve the Go API key: a key the caller already read (the harness credential
 * store), then the environment, then the OpenCode CLI's credential file.
 * @param explicit - configured credential file, when one is set.
 * @param apiKey - key already resolved by the caller, when one is available.
 * @returns the key and the credential source label.
 * @throws {QuotaError} NO_KEY when no credential exists.
 */
async function resolveApiKey(explicit, apiKey) {
  const fromCaller = apiKey?.trim()
  if (fromCaller) return { key: fromCaller, source: 'dsh-credentials' }
  for (const name of CREDENTIAL_REFS) {
    const fromEnv = process.env[name]?.trim()
    if (fromEnv) return { key: fromEnv, source: name }
  }
  for (const file of authFileCandidates(explicit)) {
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw new QuotaError('AUTH_FILE_UNREADABLE', `Could not read ${file}: ${error?.message ?? error}`)
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new QuotaError('AUTH_FILE_INVALID', `${file} is not valid JSON`)
    }
    for (const providerId of ['opencode-go', 'opencode']) {
      const record = parsed?.[providerId]
      const key = typeof record?.key === 'string' ? record.key.trim() : ''
      if (key) return { key, source: providerId }
    }
  }
  throw new QuotaError(
    'NO_KEY',
    'No OpenCode Go API key found. Save one in the harness model settings, sign in with the '
      + `OpenCode CLI, or set ${CREDENTIAL_REFS.join(' / ')}.`,
  )
}

/**
 * Normalize one provider reply into the shape both surfaces report.
 * @param body - parsed provider response.
 * @returns the quota snapshot.
 * @throws {QuotaError} BAD_RESPONSE when a window is missing or malformed.
 */
function normalize(body) {
  const usage = body?.usage
  const windows = []
  for (const window of WINDOWS) {
    const raw = usage?.[window.id]
    if (raw === null || typeof raw !== 'object') {
      throw new QuotaError('BAD_RESPONSE', `OpenCode Go response is missing the ${window.id} window.`)
    }
    if (typeof raw.percent !== 'number' || !Number.isFinite(raw.percent)) {
      throw new QuotaError('BAD_RESPONSE', `OpenCode Go response has no percentage for the ${window.id} window.`)
    }
    const status = typeof raw.status === 'string' ? raw.status : 'unknown'
    const percent = Math.min(100, Math.max(0, raw.percent))
    const exhausted = status === 'rate-limited'
    windows.push({
      id: window.key,
      label: window.label,
      status,
      usedPercent: exhausted ? 100 : percent,
      remainingPercent: exhausted ? 0 : 100 - percent,
      ...(typeof raw.resetsAt === 'string' ? { resetsAt: raw.resetsAt } : {}),
    })
  }
  return {
    provider: 'opencode-go',
    label: 'OpenCode Go',
    fetchedAt: new Date().toISOString(),
    windows,
  }
}

/**
 * Ask the provider for the current Go windows.
 * @param options - caller-resolved key, credential file, request budget, and caller cancellation.
 * @returns the quota snapshot.
 */
async function loadOpenCodeGoQuota(options = {}) {
  const { authFile, apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options
  const auth = await resolveApiKey(authFile, apiKey)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const forwardAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', forwardAbort, { once: true })
  }
  try {
    let response
    try {
      response = await fetch(USAGE_URL, {
        method: 'GET',
        headers: { authorization: `Bearer ${auth.key}`, accept: 'application/json' },
        signal: controller.signal,
      })
    } catch (error) {
      if (controller.signal.aborted) {
        throw new QuotaError('TIMEOUT', `OpenCode Go did not answer within ${timeoutMs} ms.`)
      }
      throw new QuotaError('NETWORK', `Could not reach ${USAGE_URL}: ${error?.message ?? error}`)
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).replace(auth.key, '[redacted]').slice(0, 200)
      if (response.status === 401) {
        throw new QuotaError('UNAUTHORIZED', 'OpenCode rejected the stored key (HTTP 401). Sign in with OpenCode again.')
      }
      if (response.status === 403) {
        throw new QuotaError('NO_PLAN', 'The stored OpenCode key has no Go plan (HTTP 403).')
      }
      throw new QuotaError('HTTP_ERROR', `OpenCode Go answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`)
    }
    let body
    try {
      body = await response.json()
    } catch {
      throw new QuotaError('BAD_RESPONSE', 'OpenCode Go returned a non-JSON response.')
    }
    return normalize(body)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

/**
 * Every provider this bundle can read, keyed by the harness LLM provider id.
 * Add an entry here (and a client-side label in `client.js`) to support another
 * provider; each entry owns its own credential resolution and normalization.
 */
const PROVIDERS = new Map([
  ['opencode-go', {
    label: 'OpenCode Go',
    read: (options) => loadOpenCodeGoQuota(options),
  }],
])

/** Provider ids this bundle can report, in display order. */
export const QUOTA_PROVIDER_IDS = Object.freeze([...PROVIDERS.keys()])

/**
 * Provider a caller means when it names none: the only supported provider when
 * there is exactly one, otherwise callers must choose.
 * @returns the default provider id.
 * @throws {QuotaError} AMBIGUOUS_PROVIDER when several providers are supported.
 */
export function defaultQuotaProvider() {
  if (QUOTA_PROVIDER_IDS.length === 1) return QUOTA_PROVIDER_IDS[0]
  throw new QuotaError(
    'AMBIGUOUS_PROVIDER',
    `Several providers are supported (${QUOTA_PROVIDER_IDS.join(', ')}); pass one explicitly.`,
  )
}

/**
 * Whether a harness provider id has a quota reader here.
 * @param providerId - harness LLM provider id.
 * @returns true when the id is supported.
 */
export function isQuotaProvider(providerId) {
  return PROVIDERS.has(providerId)
}

/**
 * Display label for one supported provider.
 * @param providerId - harness LLM provider id.
 * @returns the label, or undefined for an unsupported id.
 */
export function quotaProviderLabel(providerId) {
  return PROVIDERS.get(providerId)?.label
}

/**
 * Read one provider's current quota, reusing a recent reply.
 * @param providerId - harness LLM provider id; defaults to OpenCode Go.
 * @param options - caller-resolved key, credential file, request budget, and caller cancellation.
 * @returns the quota snapshot.
 */
export async function fetchQuota(providerId = 'opencode-go', options = {}) {
  const provider = PROVIDERS.get(providerId)
  if (provider === undefined) {
    throw new QuotaError(
      'UNKNOWN_PROVIDER',
      `No quota reader for provider "${providerId}". Supported: ${QUOTA_PROVIDER_IDS.join(', ')}.`,
    )
  }
  const cached = caches.get(providerId)
  if (cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) return cached.value
  const inflight = inflights.get(providerId)
  if (inflight !== undefined) return inflight
  const pending = provider.read(options).then((value) => {
    caches.set(providerId, { at: Date.now(), value })
    return value
  }).finally(() => {
    inflights.delete(providerId)
  })
  inflights.set(providerId, pending)
  return pending
}

/**
 * One-line-per-window model-facing summary.
 * @param value - quota snapshot from {@link fetchQuota}.
 * @returns plain text for the model.
 */
export function describeQuota(value) {
  const lines = [`${value.label ?? value.provider} quota (read ${value.fetchedAt})`]
  for (const window of value.windows) {
    const reset = window.resetsAt ? `, resets ${window.resetsAt}` : ''
    lines.push(`${window.label}: ${window.remainingPercent}% left (${window.usedPercent}% used${reset})`)
  }
  return lines.join('\n')
}

/**
 * Render a thrown value as one user-facing sentence.
 * @param error - anything thrown by a quota read.
 * @returns the message.
 */
export function quotaErrorMessage(error) {
  if (error instanceof QuotaError) return error.message
  return error?.message ? String(error.message) : String(error)
}
