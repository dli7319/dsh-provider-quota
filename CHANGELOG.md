# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-11-30

### Added

- `providerQuota` Cordis service, registered from `apply(ctx)` with `ctx.provide` and owned by the
  plugin fiber. Other host plugins can call `supported()` and `read(provider, { maxAgeMs, signal })`
  without the RPC bridge, a tool call, or an exported `quota.js`. Unsupported providers resolve
  `undefined`; real failures still throw `QuotaError` with their stable code.
- Every quota window now carries a required `kind` (`burst`, `period`, or `cycle`) and, when the
  reader knows the window length, `periodMs`: 5-hour windows are `burst` (18,000,000 ms), weekly
  windows are `period` (604,800,000 ms), and monthly billing-cycle windows are `cycle` without a
  duration.
- `provider-quota/updated` is emitted with `{ provider, snapshot }` after each provider request
  that succeeds; cache hits do not emit.
- `scripts/test-service.mjs` covers unsupported providers, `maxAgeMs` cache semantics, concurrent
  deduplication, window classification, event counts, signal forwarding, and cache survival after a
  failed read.

### Changed

- `fetchQuota` accepts `maxAgeMs` as acceptable staleness instead of a fixed cache floor: the
  default stays 30 s, `0` forces a fresh read, and `Infinity` accepts any cached reply.
- The `provider_quota` tool's output schema enumerates `kind` and the optional `periodMs`.

## [0.2.0] - 2026-11-29

### Added

- CommandCode GOAT reader (`commandcode-goat`): 5-hour and weekly spend caps plus a monthly window
  synthesized from the billing-period credit pool, with reset times from the `/alpha/billing/*`
  replies.
- Per-provider credential references, resolved through the harness credential store before the
  environment and the provider CLI's auth file. CommandCode falls back to the next credential when
  the billing API rejects one.
- `COMMANDCODE_API_URL` support for staging or proxy hosts.
- Tests for CommandCode normalization, optional-endpoint degradation, auth fallback, and
  cross-provider credential isolation.

### Changed

- With two supported providers, `provider_quota()` without a `provider` argument now fails as
  ambiguous; callers name `opencode-go` or `commandcode-goat`.
- A 404 from CommandCode's undocumented `/alpha` billing surface reports that the endpoints may have
  moved instead of a generic HTTP error.

## [0.1.2] - 2026-11-29

### Added

- A key saved in the harness model settings is now used. The reader resolves the credential
  store's `OPENCODE_GO_API_KEY` reference before any environment fallback, so the key can be
  rotated in the UI without exporting it to the process environment.
- `npm test` covers credential precedence — credential store, environment, and the OpenCode
  CLI's `auth.json` — with a stubbed provider request.

### Changed

- The `NO_KEY` message names the model-settings route, both environment variables, and the
  OpenCode CLI sign-in instead of only `OPENCODE_API_KEY`.

## [0.1.1] - 2026-11-28

### Changed

- Releases are published from GitHub Actions with npm OIDC trusted publishing and provenance
  attestations; no long-lived npm token is used.
- CI actions updated to `actions/checkout@v5` and `actions/setup-node@v5`.

## [0.1.0] - 2026-11-28

First public release.

### Added

- Composer pill showing the selected provider's subscription quota, styled like the host's own
  composer readings (gauge icon, provider label, worst-window reading).
- Popover with one row per reported window: remaining share, bar, reset time, manual refresh, and
  an `Updated` hint. Styled with the host menu material and statistics-dialog geometry.
- Provider-reactive visibility: the pill appears only while the selected model runs on a supported
  provider and disappears for any other provider without a reload.
- `provider_quota` agent tool with an optional `provider` argument and structured per-window output.
- Authenticated `/provider-quota` RPC channel for the browser half (no public HTTP route).
- Provider registry (`PROVIDERS` in `quota.js`, `QUOTA_PROVIDERS` in `client.js`) with an
  OpenCode Go reader (5-hour, weekly, monthly windows).
- Threshold tones: neutral above 20 % left, amber at ≤ 20 %, red at ≤ 10 %.
- English and Simplified Chinese plugin metadata; original gauge icon.

[Unreleased]: https://github.com/dli7319/dsh-provider-quota/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/dli7319/dsh-provider-quota/releases/tag/v0.3.0
[0.2.0]: https://github.com/dli7319/dsh-provider-quota/releases/tag/v0.2.0
[0.1.2]: https://github.com/dli7319/dsh-provider-quota/releases/tag/v0.1.2
[0.1.1]: https://github.com/dli7319/dsh-provider-quota/releases/tag/v0.1.1
[0.1.0]: https://github.com/dli7319/dsh-provider-quota/releases/tag/v0.1.0
