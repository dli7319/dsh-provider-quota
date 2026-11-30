/**
 * Provider quota readers.
 *
 * Resolves each provider's local credential and reads the provider-reported
 * usage windows. Shared by the `provider_quota` agent tool and the Web UI RPC
 * channel, so both surfaces report identical numbers.
 *
 * @module @david18284/dsh-provider-quota/quota
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Provider endpoint that reports the Go plan's three rolling windows. */
export const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'

/** Default CommandCode API host; `COMMANDCODE_API_URL` overrides it. */
export const COMMANDCODE_DEFAULT_BASE_URL = 'https://api.commandcode.ai'

/**
 * Credential references consulted for the OpenCode Go key, most specific first.
 *
 * The first is the reference the harness stores when a key is saved for the
 * `opencode-go` route (`apiKeyEnv: OPENCODE_GO_API_KEY`); the second is the
 * documented environment variable. A stored key is only reachable through one
 * of these names: the harness credential store keeps values out of the process
 * environment, so `process.env` alone never sees a key saved in settings.
 */
export const OPENCODE_CREDENTIAL_REFS = Object.freeze(['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY'])

/**
 * Credential references consulted for the CommandCode key, most specific first.
 *
 * The first is the reference the harness stores for the `commandcode-goat`
 * route (`apiKeyEnv: COMMANDCODE_GOAT_API_KEY`); the next is the CLI's
 * documented environment variable, and the last is the name community tools
 * use.
 */
export const COMMANDCODE_CREDENTIAL_REFS = Object.freeze([
  'COMMANDCODE_GOAT_API_KEY',
  'COMMAND_CODE_API_KEY',
  'COMMANDCODE_API_KEY',
])

/** CommandCode's undocumented billing surface, the same calls `cmd /usage` makes. */
const COMMANDCODE_PATHS = Object.freeze({
  whoami: '/alpha/whoami?limits=1',
  credits: '/alpha/billing/credits',
  subscriptions: '/alpha/billing/subscriptions',
  summary: '/alpha/usage/summary',
})

/** Length of a 5-hour burst window, when a reader knows it. */
const BURST_WINDOW_MS = 18_000_000

/** Length of a weekly period window, when a reader knows it. */
const PERIOD_WINDOW_MS = 604_800_000

/** One OpenCode usage window, in reporting order. */
const WINDOWS = Object.freeze([
  { id: 'rolling', key: 'fiveHour', label: '5h', kind: 'burst', periodMs: BURST_WINDOW_MS },
  { id: 'weekly', key: 'weekly', label: 'Weekly', kind: 'period', periodMs: PERIOD_WINDOW_MS },
  { id: 'monthly', key: 'monthly', label: 'Monthly', kind: 'cycle' },
])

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
  for (const name of OPENCODE_CREDENTIAL_REFS) {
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
      + `OpenCode CLI, or set ${OPENCODE_CREDENTIAL_REFS.join(' / ')}.`,
  )
}

/**
 * Normalize one OpenCode reply into the shape both surfaces report.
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
      kind: window.kind,
      ...(window.periodMs === undefined ? {} : { periodMs: window.periodMs }),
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
 * Coerce a JSON number or numeric string, rejecting non-finite values.
 * @param value - raw field.
 * @returns the number, or undefined when it is not usable.
 */
function numberFrom(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

/**
 * Convert the reset forms CommandCode mixes — epoch milliseconds, epoch
 * seconds, or an ISO string — into an ISO timestamp.
 * @param value - raw reset field.
 * @returns the ISO timestamp, or undefined when it is not usable.
 */
function toIsoTimestamp(value) {
  let millis
  if (typeof value === 'number') {
    millis = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) millis = Number(trimmed)
    else {
      const parsed = Date.parse(trimmed)
      return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
    }
  } else {
    return undefined
  }
  if (!Number.isFinite(millis)) return undefined
  // Billing responses use milliseconds; tolerate seconds if a field ever moves.
  const date = new Date(Math.abs(millis) < 1e12 ? millis * 1000 : millis)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

/** Round a percentage to one decimal for stable tool output. */
function roundPercent(value) {
  return Math.round(value * 10) / 10
}

/** Clamp a percentage into 0–100. */
function clampPercent(value) {
  return Math.min(100, Math.max(0, value))
}

/** Unwrap a `{ data: ... }` envelope when a response uses one. */
function unwrapEnvelope(value) {
  return value !== null && typeof value === 'object'
    && value.data !== null && typeof value.data === 'object'
    ? value.data
    : value
}

/**
 * Candidate CommandCode auth-file paths.
 * @param explicit - configured file, when one is set.
 * @returns file paths to try.
 */
function commandCodeAuthFileCandidates(explicit) {
  if (explicit) return [explicit]
  return [join(homedir(), '.commandcode', 'auth.json')]
}

/**
 * Read the key `cmd login` stored, when the file exists and carries one.
 * @param explicit - configured credential file, when one is set.
 * @returns the key and source label, or undefined when no file has a key.
 * @throws {QuotaError} AUTH_FILE_INVALID/UNREADABLE when a file exists but cannot be used.
 */
async function readCommandCodeAuthKey(explicit) {
  for (const file of commandCodeAuthFileCandidates(explicit)) {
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
    const key = typeof parsed?.apiKey === 'string'
      ? parsed.apiKey.trim()
      : typeof parsed?.api_key === 'string'
        ? parsed.api_key.trim()
        : ''
    if (key) return { key, source: 'commandcode-auth-file' }
  }
  return undefined
}

/**
 * Ordered, de-duplicated CommandCode credentials. The caller-resolved key is
 * first, then the environment, then the CLI file read lazily so a corrupt file
 * never breaks a read that already succeeded.
 * @param options - caller-resolved key and credential file override.
 * @returns async iterator of `{ key, source }` candidates.
 */
async function* commandCodeCredentialCandidates({ apiKey, authFile }) {
  const seen = new Set()
  const unique = (key, source) => {
    if (typeof key !== 'string') return undefined
    const trimmed = key.trim()
    if (trimmed === '' || seen.has(trimmed)) return undefined
    seen.add(trimmed)
    return { key: trimmed, source }
  }

  const fromCaller = unique(apiKey, 'dsh-credentials')
  if (fromCaller) yield fromCaller
  for (const name of COMMANDCODE_CREDENTIAL_REFS) {
    const fromEnv = unique(process.env[name], name)
    if (fromEnv) yield fromEnv
  }
  const fromFile = await readCommandCodeAuthKey(authFile)
  if (fromFile) {
    const candidate = unique(fromFile.key, fromFile.source)
    if (candidate) yield candidate
  }
}

/** API host for CommandCode, honoring the CLI's `COMMANDCODE_API_URL`. */
function commandCodeBaseUrl() {
  const configured = process.env.COMMANDCODE_API_URL?.trim()
  const base = configured ? configured : COMMANDCODE_DEFAULT_BASE_URL
  return base.replace(/\/+$/, '')
}

/**
 * Extract CommandCode's error message from a JSON or text body, with the key
 * redacted and the text flattened to one short line.
 * @param text - raw response body.
 * @param key - credential that must never appear in a message.
 * @returns the detail, possibly empty.
 */
function commandCodeErrorDetail(text, key) {
  let message = text
  try {
    const parsed = JSON.parse(text)
    if (typeof parsed?.error?.message === 'string') message = parsed.error.message
    else if (typeof parsed?.message === 'string') message = parsed.message
  } catch {
    // Plain-text detail is fine as-is.
  }
  let detail = String(message ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (key) detail = detail.split(key).join('[redacted]')
  return detail
}

/**
 * GET one CommandCode JSON document, mapping failures to named quota errors.
 * @param url - absolute URL.
 * @param options - credential, shared abort controller, and budget.
 * @returns parsed JSON.
 */
async function fetchCommandCodeJson(url, { key, controller, timeoutMs }) {
  let response
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: controller.signal,
    })
  } catch (error) {
    if (controller.signal.aborted) {
      throw new QuotaError('TIMEOUT', `CommandCode did not answer within ${timeoutMs} ms.`)
    }
    throw new QuotaError('NETWORK', `Could not reach ${url}: ${error?.message ?? error}`)
  }
  if (!response.ok) {
    const detail = commandCodeErrorDetail(await response.text().catch(() => ''), key)
    if (response.status === 401) {
      throw new QuotaError(
        'UNAUTHORIZED',
        `CommandCode rejected the credential (HTTP 401)${detail ? `: ${detail}` : ''}.`,
      )
    }
    if (response.status === 403) {
      throw new QuotaError(
        'NO_PLAN',
        `The stored CommandCode key cannot read billing (HTTP 403)${detail ? `: ${detail}` : ''}.`,
      )
    }
    if (response.status === 404) {
      throw new QuotaError(
        'ENDPOINT_MOVED',
        'CommandCode\'s billing API returned HTTP 404; its undocumented /alpha endpoints may have changed.',
      )
    }
    if (response.status === 429) {
      throw new QuotaError('RATE_LIMITED', 'CommandCode rate-limited the quota read (HTTP 429). Try again shortly.')
    }
    throw new QuotaError(
      'HTTP_ERROR',
      `CommandCode answered HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
    )
  }
  try {
    return await response.json()
  } catch {
    throw new QuotaError('BAD_RESPONSE', 'CommandCode returned a non-JSON response.')
  }
}

/**
 * Organization id the billing endpoints need, when the account belongs to one.
 * @param whoami - parsed `/alpha/whoami` reply.
 * @returns the organization id, or undefined for a personal account.
 */
function commandCodeOrgId(whoami) {
  const org = whoami?.org
  if (org !== null && typeof org === 'object') {
    const id = typeof org.id === 'string' ? org.id.trim() : ''
    if (id) return id
  }
  const topLevel = typeof whoami?.orgId === 'string' ? whoami.orgId.trim() : ''
  if (topLevel) return topLevel
  const organization = whoami?.organization
  if (organization !== null && typeof organization === 'object') {
    const id = typeof organization.id === 'string' ? organization.id.trim() : ''
    if (id) return id
  }
  return undefined
}

/**
 * CommandCode spend-cap windows, in reporting order. The monthly credit pool is
 * synthesized separately because its length is not knowable from the reply.
 */
const COMMANDCODE_WINDOWS = Object.freeze([
  { id: 'fiveHour', label: '5h', kind: 'burst', periodMs: BURST_WINDOW_MS },
  { id: 'weekly', label: 'Weekly', kind: 'period', periodMs: PERIOD_WINDOW_MS },
])

/**
 * Normalize CommandCode's billing replies into the shape both surfaces report.
 *
 * The rolling windows are spend caps (`used / cap`). The monthly figure is not
 * a provider-published window: it is the billing-period credit pool, computed
 * as `spent / (spent + remaining)` so it never depends on a hardcoded plan table.
 *
 * @param replies - parsed credits, subscription, and usage-summary replies.
 * @returns the quota snapshot.
 * @throws {QuotaError} NO_WINDOWS when no usable window is reported.
 */
function normalizeCommandCode(replies) {
  const creditsBody = unwrapEnvelope(replies.creditsBody)
  const credits = creditsBody !== null && typeof creditsBody === 'object' && creditsBody.credits !== null
    && typeof creditsBody.credits === 'object'
    ? creditsBody.credits
    : {}
  const limits = creditsBody !== null && typeof creditsBody === 'object'
    && creditsBody.windowLimits !== null && typeof creditsBody.windowLimits === 'object'
    ? creditsBody.windowLimits
    : {}

  const windows = []
  for (const window of COMMANDCODE_WINDOWS) {
    const raw = limits[window.id]
    if (raw === null || typeof raw !== 'object') continue
    const used = numberFrom(raw.used)
    const cap = numberFrom(raw.cap)
    if (used === undefined || cap === undefined || cap <= 0) continue
    const percent = clampPercent((used / cap) * 100)
    const usedPercent = roundPercent(percent)
    const remainingPercent = roundPercent(100 - percent)
    const exhausted = raw.exceeded === true || usedPercent >= 100 || remainingPercent <= 0
    const resetsAt = toIsoTimestamp(raw.resetAt)
    windows.push({
      id: window.id,
      label: window.label,
      kind: window.kind,
      periodMs: window.periodMs,
      status: exhausted ? 'exhausted' : 'ok',
      usedPercent: exhausted ? 100 : usedPercent,
      remainingPercent: exhausted ? 0 : remainingPercent,
      ...(resetsAt === undefined ? {} : { resetsAt }),
    })
  }

  const remaining = numberFrom(credits.monthlyCredits)
  const summaryBody = unwrapEnvelope(replies.summaryBody)
  const spent = numberFrom(summaryBody?.totalMonthlyCredits) ?? numberFrom(summaryBody?.totalCost)
  if (remaining !== undefined && remaining >= 0 && spent !== undefined && spent >= 0) {
    const total = remaining + spent
    if (total > 0) {
      const percent = clampPercent((spent / total) * 100)
      const usedPercent = roundPercent(percent)
      const remainingPercent = roundPercent(100 - percent)
      const exhausted = remaining <= 0 || usedPercent >= 100 || remainingPercent <= 0
      const subscription = unwrapEnvelope(replies.subscriptionBody)
      const resetsAt = toIsoTimestamp(subscription?.currentPeriodEnd)
      windows.push({
        id: 'monthly',
        label: 'Monthly',
        kind: 'cycle',
        status: exhausted ? 'exhausted' : 'ok',
        usedPercent: exhausted ? 100 : usedPercent,
        remainingPercent: exhausted ? 0 : remainingPercent,
        ...(resetsAt === undefined ? {} : { resetsAt }),
      })
    }
  }

  if (windows.length === 0) {
    throw new QuotaError(
      'NO_WINDOWS',
      'CommandCode reports no usage windows for this account; its allowance may be pay-as-you-go credits only.',
    )
  }

  return {
    provider: 'commandcode-goat',
    label: 'CommandCode GOAT',
    fetchedAt: new Date().toISOString(),
    windows,
  }
}

/**
 * Ask CommandCode for the current GOAT windows.
 *
 * `whoami` resolves the organization id and doubles as the auth probe: a key
 * rejected there falls through to the next candidate, so a route key scoped to
 * the Provider API can still be backed by `COMMAND_CODE_API_KEY` or `cmd login`.
 * `credits` is required; the subscription and usage-summary replies only enrich
 * the synthesized monthly window and degrade away independently.
 *
 * @param options - caller-resolved key, credential file, request budget, and caller cancellation.
 * @returns the quota snapshot.
 */
async function loadCommandCodeQuota(options = {}) {
  const { authFile, apiKey, timeoutMs = DEFAULT_TIMEOUT_MS, signal } = options
  const baseUrl = commandCodeBaseUrl()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const forwardAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', forwardAbort, { once: true })
  }

  try {
    const candidates = commandCodeCredentialCandidates({ apiKey, authFile })
    let current = await candidates.next()
    if (current.done) {
      throw new QuotaError(
        'NO_KEY',
        'No CommandCode API key found. Save a key for the commandcode-goat route in the harness model '
          + `settings, set ${COMMANDCODE_CREDENTIAL_REFS.slice(1).join(' / ')}, or sign in with the `
          + 'CommandCode CLI.',
      )
    }

    let auth
    let whoami
    for (;;) {
      auth = current.value
      try {
        whoami = await fetchCommandCodeJson(`${baseUrl}${COMMANDCODE_PATHS.whoami}`, {
          key: auth.key,
          controller,
          timeoutMs,
        })
        break
      } catch (error) {
        const authFailure = error instanceof QuotaError
          && (error.code === 'UNAUTHORIZED' || error.code === 'NO_PLAN')
        if (!authFailure || controller.signal.aborted) throw error
        const next = await candidates.next()
        if (next.done) throw error
        current = next
      }
    }

    const orgId = commandCodeOrgId(whoami)
    const query = orgId === undefined ? '' : `?orgId=${encodeURIComponent(orgId)}`
    const creditsBody = await fetchCommandCodeJson(`${baseUrl}${COMMANDCODE_PATHS.credits}${query}`, {
      key: auth.key,
      controller,
      timeoutMs,
    })

    const [subscriptions, summary] = await Promise.allSettled([
      fetchCommandCodeJson(`${baseUrl}${COMMANDCODE_PATHS.subscriptions}${query}`, {
        key: auth.key,
        controller,
        timeoutMs,
      }),
      fetchCommandCodeJson(`${baseUrl}${COMMANDCODE_PATHS.summary}${query}`, {
        key: auth.key,
        controller,
        timeoutMs,
      }),
    ])

    return normalizeCommandCode({
      creditsBody,
      subscriptionBody: subscriptions.status === 'fulfilled' ? subscriptions.value : undefined,
      summaryBody: summary.status === 'fulfilled' ? summary.value : undefined,
    })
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
    credentialRefs: OPENCODE_CREDENTIAL_REFS,
    read: (options) => loadOpenCodeGoQuota(options),
  }],
  ['commandcode-goat', {
    label: 'CommandCode GOAT',
    credentialRefs: COMMANDCODE_CREDENTIAL_REFS,
    read: (options) => loadCommandCodeQuota(options),
  }],
])

/** Provider ids this bundle can report, in display order. */
export const QUOTA_PROVIDER_IDS = Object.freeze([...PROVIDERS.keys()])

/**
 * Credential references to try for one provider, most specific first.
 * @param providerId - harness LLM provider id.
 * @returns the references, or an empty array for an unsupported provider.
 */
export function credentialRefsFor(providerId) {
  return PROVIDERS.get(providerId)?.credentialRefs ?? []
}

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
 * Read one provider's current quota, reusing a cached reply within an
 * acceptable age.
 * @param providerId - harness LLM provider id; defaults to OpenCode Go.
 * @param options - caller-resolved key, credential file, request budget, and
 *   caller cancellation, plus `maxAgeMs` (acceptable staleness; default 30 s,
 *   `0` forces a read, `Infinity` accepts any cached reply) and `onRead`
 *   (internal hook run once per provider request that succeeds).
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
  const { maxAgeMs = CACHE_TTL_MS, onRead, ...readOptions } = options
  const cached = caches.get(providerId)
  if (maxAgeMs > 0 && cached !== undefined && Date.now() - cached.at <= maxAgeMs) return cached.value
  const inflight = inflights.get(providerId)
  if (inflight !== undefined) return inflight
  const pending = provider.read(readOptions).then((value) => {
    caches.set(providerId, { at: Date.now(), value })
    onRead?.(value)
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
