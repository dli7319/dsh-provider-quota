# dsh-provider-quota

Subscription quota for your model provider, inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness):
a composer pill that follows the selected model, a popover with the reported windows, and a
`provider_quota` agent tool. Ships with an **OpenCode Go** reader.

[![npm](https://img.shields.io/npm/v/@david18284/dsh-provider-quota?color=blue)](https://www.npmjs.com/package/@david18284/dsh-provider-quota)
[![license](https://img.shields.io/npm/l/@david18284/dsh-provider-quota)](./LICENSE)

![Quota popover](./docs/media/popover.png)

## What it adds

- **Composer pill** — a compact pill next to the host's own readings
  (`39.7M tok · Cache hit 97%`, the context ring): gauge icon, provider label, and the worst
  window's remaining share. It uses the host's pill styling, stays neutral above 20 % left, and
  turns amber at ≤ 20 % and red at ≤ 10 %.
- **Popover** — click the pill for every reported window: remaining share, a bar, and the time
  until it resets, in a surface styled like the host's statistics dialogs. It reads on open, every
  60 s while open, and on demand; folded away it reads every 5 minutes.
- **Follows the selected model provider** — the pill appears only while the session's model runs on
  a provider this bundle can read, and disappears for any other provider without a reload.
- **`provider_quota` agent tool** — any session can ask for the current quota; returns structured
  numbers per window plus a plain-text summary. Optional `provider` argument; provider defaults to
  the only supported provider when unambiguous.

![Pill in the composer dock](./docs/media/pill-row.png)

## Requirements

- DeepSeek Harness `0.2.2-rc.5` or newer (until `0.3.0`), with the Web GUI for the pill.
- Node.js `>= 24.9.0` (the harness's own floor).

## Install

```bash
dsh plugin --profile web add @david18284/dsh-provider-quota
```

Or in the Web GUI: **Plugins → Add plugin →** enter the package name. Reload the page once so the
client module is picked up. Verify with **Plugins → Provider quota** and look for the pill in the
composer dock of any conversation.

Uninstall:

```bash
dsh plugin --profile web remove @david18284/dsh-provider-quota
```

## Use

### Pill thresholds

| Remaining quota | Pill icon + reading | Popover bars |
|---|---|---|
| > 20 % | neutral | green |
| ≤ 20 % | amber | amber |
| ≤ 10 % | red | red |

### Agent tool

```
provider_quota()                          # only supported provider, when unambiguous
provider_quota({"provider": "opencode-go"})
```

Sample result:

```
OpenCode Go quota (read 2026-11-28T12:13:14.435Z)
5h: 94% left (6% used, resets 2026-11-28T16:02:06.000Z)
Weekly: 51% left (49% used, resets 2026-11-30T00:00:00.000Z)
Monthly: 76% left (24% used, resets 2026-12-26T04:33:19.000Z)
```

## Supported providers

| Provider id | Plan | Windows | Credential |
|---|---|---|---|
| `opencode-go` | OpenCode Go | 5-hour, weekly, monthly | `OPENCODE_API_KEY`, else the OpenCode CLI's `auth.json` |

The OpenCode Go usage endpoint (`https://opencode.ai/zen/go/v1/usage`) is **not documented as a
public API**; treat the reader as experimental and expect it to need updating if that endpoint
changes. A provider failure only removes that provider's surface — the plugin leaves the harness
and every other provider untouched.

### Adding a provider

Both halves keep a small registry:

1. `quota.js` → add an entry to `PROVIDERS` with a label and a `read()` that resolves the
   credential and normalizes the reply to `{ provider, label, fetchedAt, windows[] }`.
2. `client.js` → add the same provider id and label to `QUOTA_PROVIDERS`.

Caching is per provider; the RPC channel and the tool accept the provider id, and the pill appears
automatically while that provider is selected. PRs welcome.

## Privacy and credentials

- The credential is read **in the harness host process only**; it never reaches the browser or the
  session log.
- It is sent only to the provider's quota endpoint, and the browser reads quota through the
  authenticated harness RPC bridge (`/provider-quota`), not a public HTTP route.
- Only quota percentages and reset times are exchanged; no prompts, completions, or session data.
- Nothing is sent if you never open the pill or call the tool beyond these scheduled reads.

## Development

This bundle has no build step and no runtime dependencies: plain ES modules for the host, and one
`window.__ModuleLoader__` client module. The client reads the selected model provider from the
harness's model-directory service and asks the host for that provider's quota over RPC.

```bash
npm run check          # syntax + manifest invariants, no dependencies
npm pack --dry-run     # inspect the publishable tarball
```

For a linked developer install, point the plugin manager at this directory and reload the page.
Bundle layout: `index.js` (tool + RPC), `quota.js` (provider readers), `client.js` (pill and
popover), `cordis.patch.yml` (profile row), `locale/` (plugin metadata), `docs/DETAIL.md` (plugin
detail page).

## Releases

Published with npm provenance from GitHub Actions using OIDC trusted publishing — no long-lived
tokens. Release notes live in [CHANGELOG.md](./CHANGELOG.md).

## License

[MIT](./LICENSE) © 2026 David Li
