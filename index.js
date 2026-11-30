/**
 * Host half of the provider quota bundle.
 *
 * Registers the `provider_quota` agent tool for every session, and (when the
 * Web connection service is mounted) an authenticated `/provider-quota` RPC
 * channel that feeds the composer-dock panel in the browser.
 *
 * The tool definition is built inline instead of with `defineTool` so a
 * workspace-linked bundle needs no harness package imports; the parameters are
 * empty, so there is nothing for a typed wrapper to validate.
 *
 * @module @david18284/dsh-provider-quota
 */
import {
  credentialRefsFor, defaultQuotaProvider, describeQuota, fetchQuota, isQuotaProvider, QUOTA_PROVIDER_IDS,
  QuotaError, quotaErrorMessage,
} from './quota.js'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'provider-quota'

/** The tool registry is the only mandatory service; the UI channel is optional. */
export const inject = ['tools']

/** Authenticated logical RPC channel the browser panel calls. */
const RPC_CHANNEL = '/provider-quota'

/** Host event emitted after a provider request produces a fresh snapshot. */
const UPDATE_EVENT = 'provider-quota/updated'

/** The one endpoint this channel serves. */
const USAGE_ENDPOINT = 'usage'

/**
 * Read the key a user saved through the harness credential store, if any.
 *
 * A stored key never enters the process environment, so `process.env` cannot
 * see one pasted into the model settings; the reference is resolved per call
 * instead. Profiles without the credentials service return undefined and keep
 * the environment and provider-CLI fallbacks.
 *
 * References are per provider: resolving the OpenCode references here would
 * otherwise hand an OpenCode key to the CommandCode reader.
 *
 * @param ctx - host plugin context.
 * @param providerId - harness LLM provider id whose references to resolve.
 * @returns the stored key, or undefined when no reference resolves.
 */
async function storedApiKey(ctx, providerId) {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return undefined
  for (const ref of credentialRefsFor(providerId)) {
    const hit = await credentials.resolve(ref)
    if (hit?.value) return hit.value
  }
  return undefined
}

/**
 * Read one provider's quota for a plugin surface, resolving the credential and
 * emitting `provider-quota/updated` for every provider request that succeeds.
 *
 * The hook travels into the in-flight request, so concurrent readers of one
 * provider share both the request and its single event. Cache hits never run it.
 *
 * @param ctx - host plugin context.
 * @param provider - supported harness LLM provider id.
 * @param options - acceptable staleness of a cached reply and caller cancellation.
 * @returns the quota snapshot.
 */
async function readProviderQuota(ctx, provider, options = {}) {
  return await fetchQuota(provider, {
    ...options,
    apiKey: await storedApiKey(ctx, provider),
    onRead: (snapshot) => ctx.emit(UPDATE_EVENT, { provider: snapshot.provider, snapshot }),
  })
}

/**
 * Build the read-only `providerQuota` service bound to one plugin context.
 *
 * The service owns no state of its own: reads reuse the registry cache and
 * credential resolution the tool and RPC channel already use. A provider with
 * no reader resolves `undefined` instead of throwing, so a routing caller can
 * ask about any member without special-casing `UNKNOWN_PROVIDER`; real failures
 * still surface as `QuotaError` with their stable code.
 *
 * @param ctx - host plugin context.
 * @returns the service implementation registered with `ctx.provide`.
 */
function providerQuotaService(ctx) {
  return {
    /** @returns the frozen ids of providers that have a reader. */
    supported: () => QUOTA_PROVIDER_IDS,
    /**
     * @param provider - harness LLM provider id.
     * @param options - acceptable staleness of a cached reply and caller cancellation.
     * @returns the snapshot, or undefined when the provider has no reader.
     */
    read: async (provider, options = {}) => {
      if (!isQuotaProvider(provider)) return undefined
      return await readProviderQuota(ctx, provider, options)
    },
  }
}

/**
 * Register the model-facing tool and, when the Web connection exists, the
 * browser-facing quota channel.
 * @param ctx - host plugin context.
 */
export function apply(ctx) {
  ctx.provide('providerQuota', providerQuotaService(ctx))

  ctx.tools.register({
    name: 'provider_quota',
    description: 'Report subscription quota for a supported provider route: the remaining share of each reported '
      + 'window and when each resets. Read live from the provider API; this is subscription quota, not this '
      + 'session\'s token usage.',
    parameters: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description: `Harness provider id to read. Supported: ${QUOTA_PROVIDER_IDS.join(', ')}. `
            + 'Omit it when exactly one provider is supported.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['provider', 'label', 'fetchedAt', 'windows'],
        properties: {
          provider: { type: 'string' },
          label: { type: 'string', description: 'Display label of the quota provider.' },
          fetchedAt: { type: 'string', description: 'ISO timestamp of the provider read.' },
          windows: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'label', 'kind', 'status', 'usedPercent', 'remainingPercent'],
              properties: {
                id: { type: 'string', description: 'Provider-local window id; not stable across providers.' },
                label: { type: 'string', description: 'Short display label, such as 5h.' },
                kind: {
                  type: 'string',
                  enum: ['burst', 'period', 'cycle'],
                  description: 'Window class: burst (short rolling), period (weekly), or cycle (billing period).',
                },
                periodMs: { type: 'number', description: 'Window length in milliseconds, when the reader knows it.' },
                status: { type: 'string', description: 'Provider status, such as ok or rate-limited.' },
                usedPercent: { type: 'number', description: 'Share of the window already used, 0-100.' },
                remainingPercent: { type: 'number', description: 'Share of the window still available, 0-100.' },
                resetsAt: { type: 'string', description: 'ISO timestamp when the window resets, when reported.' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: describeQuota(value) }],
    },
    timeoutMs: 30_000,
    async execute(args, exec) {
      const requested = args?.provider
      const provider = requested === undefined ? defaultQuotaProvider() : requested
      if (typeof provider !== 'string' || !isQuotaProvider(provider)) {
        throw new Error(`No quota reader for provider "${String(provider)}". Supported: ${QUOTA_PROVIDER_IDS.join(', ')}.`)
      }
      return await readProviderQuota(ctx, provider, { signal: exec.signal })
    },
  })

  // Without a browser-facing connection service there is nothing to feed; the
  // tool above still works in headless and CLI profiles.
  ctx.inject(['connection', 'webServer'], (child) => {
    // The connection's RPC registry uses the *reading* context as the route
    // owner; carry the injected server onto it so that owner can reach
    // `webServer` when it registers the channel's HTTP route.
    const routeContext = child.extend({ webServer: child.webServer })
    routeContext.connection.rpc.handle(RPC_CHANNEL, async (endpoint, payload, signal) => {
      if (endpoint !== USAGE_ENDPOINT) {
        return {
          ok: false,
          error: { code: 'unknown-endpoint', message: `Unknown endpoint "${endpoint}".`, details: {} },
        }
      }
      let provider = payload?.provider
      if (provider === undefined) {
        try {
          provider = defaultQuotaProvider()
        } catch (error) {
          return {
            ok: false,
            error: { code: 'ambiguous-provider', message: quotaErrorMessage(error), details: {} },
          }
        }
      }
      if (typeof provider !== 'string' || !isQuotaProvider(provider)) {
        return {
          ok: false,
          error: {
            code: 'unknown-provider',
            message: `No quota reader for provider "${String(provider)}". Supported: ${QUOTA_PROVIDER_IDS.join(', ')}.`,
            details: {},
          },
        }
      }
      try {
        return { ok: true, value: await readProviderQuota(ctx, provider, { signal }) }
      } catch (error) {
        return {
          ok: false,
          error: {
            code: error instanceof QuotaError ? error.code : 'quota-failed',
            message: quotaErrorMessage(error),
            details: {},
          },
        }
      }
    })
  })
}
