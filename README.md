<div align="center">
  <img src="icon.svg" width="72" height="72" alt="" />
  <h1>dsh-provider-quota</h1>
  <p><strong>See how much model quota you have left, without leaving the composer.</strong></p>
  <p>
    <a href="https://www.npmjs.com/package/@david18284/dsh-provider-quota"><img alt="npm" src="https://img.shields.io/npm/v/@david18284/dsh-provider-quota?color=blue" /></a>
    <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  </p>
</div>

Subscription quota for your model provider, inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness):
a composer pill that follows the selected model, a popover with the reported windows, and a
`provider_quota` agent tool. Ships with **OpenCode Go** and **CommandCode GOAT** readers.

![Quota popover](./docs/media/popover.png)

## Features

- **Composer pill.** A compact pill next to the host's own readings
  (`39.7M tok · Cache hit 97%`, the context ring): gauge icon, provider label, and the worst
  window's remaining share. It uses the host's pill styling, stays neutral above 20 % left, and
  turns amber at ≤ 20 % and red at ≤ 10 %.
- **Popover.** Click the pill for every reported window: remaining share, a bar, and the time
  until it resets, in a surface styled like the host's statistics dialogs. It reads on open, every
  60 s while open, and on demand; folded away it reads every 5 minutes.
- **Follows the selected model provider.** The pill appears only while the session's model runs on
  a provider this bundle can read, and disappears for any other provider without a reload.
- **`provider_quota` agent tool.** Any session can ask for the current quota; returns structured
  numbers per window plus a plain-text summary. The `provider` argument is required when several
  readers are registered, as it is now.
- **`providerQuota` Cordis service.** Other host plugins in the same profile can read the same
  snapshots directly, with a caller-controlled cache age and an update event, without the RPC
  bridge or a tool call.

![Pill in the composer dock](./docs/media/pill-row.png)

## Requirements

| Requirement | Notes |
| --- | --- |
| DeepSeek Harness | `0.2.2-rc.5` through `0.2.x` (`engines.dsh`) |
| Web GUI | The composer pill and popover; the `provider_quota` tool also works without it |
| Node.js | `24.9.0` or newer (the harness's own floor) |
| OpenCode Go | A key saved in the harness model settings, else `OPENCODE_GO_API_KEY` / `OPENCODE_API_KEY`, else the OpenCode CLI's `auth.json` |
| CommandCode GOAT | A key saved in the harness model settings (`COMMANDCODE_GOAT_API_KEY`), else `COMMAND_CODE_API_KEY` / `COMMANDCODE_API_KEY`, else the CommandCode CLI's `~/.commandcode/auth.json` |

## Install

From npm:

```sh
dsh plugin --profile web add @david18284/dsh-provider-quota
```

Or in the Web GUI: **Plugins → Add plugin →** enter the package name. Reload the page once (hard
refresh if needed) so the client module loads. Verify with **Plugins → Provider quota** and look for
the pill in the composer dock of any conversation.

From a local checkout:

```sh
git clone https://github.com/dli7319/dsh-provider-quota.git
dsh plugin --profile web add ./dsh-provider-quota
```

Uninstall:

```sh
dsh plugin --profile web remove @david18284/dsh-provider-quota
```

## Usage

### Pill thresholds

| Remaining quota | Pill icon + reading | Popover bars |
| --- | --- | --- |
| > 20 % | neutral | green |
| ≤ 20 % | amber | amber |
| ≤ 10 % | red | red |

### Agent tool

```text
provider_quota({"provider": "opencode-go"})       # required now that two readers ship
provider_quota({"provider": "commandcode-goat"})
```

OpenCode Go sample result:

```text
OpenCode Go quota (read 2026-11-28T12:13:14.435Z)
5h: 94% left (6% used, resets 2026-11-28T16:02:06.000Z)
Weekly: 51% left (49% used, resets 2026-11-30T00:00:00.000Z)
Monthly: 76% left (24% used, resets 2026-12-26T04:33:19.000Z)
```

CommandCode GOAT sample result:

```text
CommandCode GOAT quota (read 2026-11-29T18:22:41.902Z)
5h: 97.4% left (2.6% used, resets 2026-11-30T05:00:00.000Z)
Weekly: 56.3% left (43.7% used, resets 2026-12-06T00:00:00.000Z)
Monthly: 68.2% left (31.8% used, resets 2026-12-03T01:26:37.000Z)
```

### Cordis service (`providerQuota`)

Other host plugins in the same profile can consume quota as a Cordis service instead of calling the
tool or the RPC channel. The plugin registers `providerQuota` from `apply(ctx)` with
`ctx.provide`; the service is owned by the plugin fiber and disappears when the plugin unloads. It
does not need the Web connection or the credentials service to be mounted to register, and it
resolves credentials the same way the tool does (the harness credential store, then the
provider's environment and CLI fallbacks). A caller never passes a key.

```js
const quota = ctx.get('providerQuota')
if (quota?.supported().includes(member.provider)) {
  const snapshot = await quota.read(member.provider, { maxAgeMs: 60_000 })
  const burst = snapshot?.windows.find((window) => window.kind === 'burst')
  if (burst?.status === 'exhausted' || (burst && burst.remainingPercent < 15)) markUnhealthy(member)
}
```

| Call | Behavior |
| --- | --- |
| `supported()` | Frozen list of the provider ids that have a reader. |
| `read(provider, options?)` | Resolves the snapshot, or `undefined` when the provider has no reader. Real failures throw `QuotaError` with its stable `code`. |
| `options.maxAgeMs` | Acceptable staleness of a cached reply. Default `30_000`; `0` forces a fresh read; `Infinity` accepts any cached reply. |
| `options.signal` | Forwarded to the provider request as an `AbortSignal`. |

Concurrent reads for one provider share one provider request. After a request reaches the provider
(not a cache hit), the service emits `provider-quota/updated` on the plugin context:

```js
ctx.on('provider-quota/updated', ({ provider, snapshot }) => { /* ... */ })
```

`read()` accepts no key argument; the plugin resolves the provider's credential itself.

### Window classification

Every window carries a required `kind`. Window ids are **provider-local** and not stable across
providers, so callers branch on `kind`, never on `id`.

| Provider | Window | `kind` | `periodMs` |
| --- | --- | --- | --- |
| `opencode-go` | 5h (`fiveHour`; the raw reply id is `rolling`) | `burst` | `18_000_000` |
| `opencode-go` | Weekly | `period` | `604_800_000` |
| `opencode-go` | Monthly | `cycle` | omitted |
| `commandcode-goat` | 5h (`fiveHour`) | `burst` | `18_000_000` |
| `commandcode-goat` | Weekly | `period` | `604_800_000` |
| `commandcode-goat` | Monthly (synthesized from credits) | `cycle` | omitted |

`kind` is authoritative; `periodMs` is optional corroboration and is present only when the reader
knows the window length. A 5 h window is `burst` (the primary pressure signal), a weekly window is
`period`, and a monthly billing-cycle window is `cycle` (hard exhaustion only). `resetsAt` is an
instant, not a duration, so it is for ordering and display, not classification.

## How it works

1. The browser half reads the selected model provider from the harness's model-directory service
   and asks the Host for that provider's quota over the authenticated `/provider-quota` RPC bridge.
2. The Host resolves the credential per provider — the harness credential store's route reference,
   then the provider's documented environment variables, then the provider CLI's `auth.json` —
   calls the provider's usage endpoint, and normalizes the reply to
   `{ provider, label, fetchedAt, windows[] }`. The credential never reaches the browser or the
   session log.
3. Results are cached per provider. The popover reads on open, every 60 s while open, and on demand;
   folded away it reads every 5 minutes. A provider failure only removes that provider's surface.
4. The `provider_quota` tool calls the same registry, so any session can ask for the current numbers
   with structured per-window output plus a plain-text summary. With two readers registered, the
   `provider` argument is required.
5. The `providerQuota` Cordis service wraps that registry for other host plugins: it honors a
   caller's `maxAgeMs`, shares in-flight requests, and emits `provider-quota/updated` once per
   provider request.

## Supported providers

| Provider id | Plan | Windows | Credential |
| --- | --- | --- | --- |
| `opencode-go` | OpenCode Go | 5-hour, weekly, monthly | Harness credential store (`OPENCODE_GO_API_KEY`), else `OPENCODE_GO_API_KEY` / `OPENCODE_API_KEY`, else the OpenCode CLI's `auth.json` |
| `commandcode-goat` | CommandCode GOAT | 5-hour, weekly, monthly | Harness credential store (`COMMANDCODE_GOAT_API_KEY`), else `COMMAND_CODE_API_KEY` / `COMMANDCODE_API_KEY`, else the CommandCode CLI's `~/.commandcode/auth.json` |

Both usage endpoints are **not documented as public APIs**; treat the readers as experimental and
expect them to need updating if those endpoints change. The OpenCode Go endpoint is
`https://opencode.ai/zen/go/v1/usage`. CommandCode uses the same undocumented `/alpha/*` billing
calls its own CLI makes for `/usage`:

- `GET /alpha/whoami?limits=1` resolves the account and organization id.
- `GET /alpha/billing/credits` reports the 5-hour and weekly spend windows (`used`, `cap`, `resetAt`).
- `GET /alpha/billing/subscriptions` supplies the billing period end.
- `GET /alpha/usage/summary` supplies the billing-period spend.

CommandCode publishes no monthly *rate-limit* window. The plugin synthesizes the monthly row from
the credit pool — `spent / (spent + remaining)`, where `spent` is `totalMonthlyCredits` (falling back
to `totalCost`) and `remaining` is `credits.monthlyCredits` — and uses the subscription period end as
its reset. That keeps the number independent of a hardcoded plan table; if either half is missing,
the monthly row is omitted rather than invented. A provider failure only removes that provider's
surface — the plugin leaves the harness and every other provider untouched.

### Adding a provider

Both halves keep a small registry:

1. `quota.js` → add an entry to `PROVIDERS` with a label and a `read()` that resolves the
   credential and normalizes the reply to `{ provider, label, fetchedAt, windows[] }`.
2. `client.js` → add the same provider id and label to `QUOTA_PROVIDERS`.

Caching is per provider; the RPC channel and the tool accept the provider id, and the pill appears
automatically while that provider is selected. PRs welcome.

## Privacy and data

- The credential is read **in the harness host process only**; it never reaches the browser or the
  session log. A key saved in the model settings stays in the harness credential store and is
  resolved by reference; it is never copied into the process environment.
- It is sent only to the provider's quota endpoint, and the browser reads quota through the
  authenticated harness RPC bridge (`/provider-quota`), not a public HTTP route.
- Only quota percentages and reset times are exchanged; no prompts, completions, or session data.
- Nothing is sent if you never open the pill or call the tool beyond these scheduled reads.

## Limitations

- The OpenCode Go and CommandCode `/alpha` usage endpoints are not documented as public APIs; the
  readers are experimental and will need maintenance if those endpoints change.
- CommandCode's monthly row is a credit-pool percentage, not a provider-published rate-limit window;
  it is omitted when the billing period's spend or remaining credits are unavailable.
- Quota values are provider-reported; the plugin does not verify them independently.
- The pill and popover are Web-only. The `provider_quota` tool is Host-side and works in any
  session.
- A failed provider read hides only that provider's surface; the harness and other providers keep
  working.

## Development

This bundle has no build step and no runtime dependencies: plain ES modules for the Host, and one
`window.__ModuleLoader__` client module. The client reads the selected model provider from the
harness's model-directory service and asks the Host for that provider's quota over RPC.

```sh
npm run check          # syntax + manifest invariants + reader tests, no dependencies
npm test               # credential and reader tests only
npm pack --dry-run     # inspect the publishable tarball
```

Bundle layout:

| File | Role |
| --- | --- |
| `index.js` | Host half: `providerQuota` service, `provider_quota` tool, `/provider-quota` RPC, per-provider caching |
| `quota.js` | Provider registry and quota readers |
| `client.js` | Browser half: the composer pill, popover, and provider selection |
| `cordis.patch.yml` | Bundle patch inserting the plugin row |
| `locale/` | Plugin display metadata |
| `docs/DETAIL.md` | Plugin detail page |
| `scripts/check.mjs` | Syntax and manifest checks |
| `scripts/test-credentials.mjs` | Per-provider credential precedence and isolation |
| `scripts/test-commandcode.mjs` | CommandCode normalization and failure modes |
| `scripts/test-service.mjs` | `providerQuota` cache, event, and window-classification contract |
| `docs/media/` | README screenshots |

For a linked developer install, point the plugin manager at this directory and reload the page.

## Publishing

Published under the `@david18284` npm scope with public access (`publishConfig.access`). Release
notes live in [CHANGELOG.md](CHANGELOG.md).

### Release workflow

[`.github/workflows/release.yml`](.github/workflows/release.yml) runs when a GitHub **release** is
published (or manually with `workflow_dispatch`) and publishes with npm provenance through OIDC
trusted publishing. No long-lived npm token is stored. It runs `npm run check`, verifies the release
tag against `package.json`, probes whether the version already exists, and skips publishing when it
does.

A brand-new package cannot have a trusted publisher yet, so the first version is published once
from a maintainer machine with interactive 2FA; the already-published probe keeps tagging that
commit harmless. Configure the trusted publisher for repository `dli7319/dsh-provider-quota`,
workflow `release.yml`, environment `npm-publish`.

```sh
npm version patch          # or minor / major
git push --follow-tags
gh release create "v$(node -p "require('./package.json').version")" --generate-notes
```

### From your machine

```sh
npm login
npm publish --access public
```

### Optional token fallback

This repository intentionally uses OIDC only and does not configure an `NPM_TOKEN` fallback.

## License

[MIT](LICENSE) © 2026 David Li
