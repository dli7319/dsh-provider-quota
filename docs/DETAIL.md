# Provider quota

Shows subscription quota for the model provider selected in the composer, and
lets any agent read it. Ships with two readers, OpenCode Go and CommandCode
GOAT; the provider list is extensible.

## What it adds

- **Composer pill.** One compact pill beside the host's own composer readings
  (`39.7M tok · Cache hit 97%`, the context ring): gauge icon, the provider's
  label (for example *OpenCode Go*), and the worst window's reading, such as
  `Weekly 52%`. It uses the host pill recipe exactly — 12px/20px type,
  `1px 8px` padding, `--dsw-radius-sm`, resting tertiary color, hover and
  `aria-expanded` fill from `--dsw-alias-interactive-bg-hover` — and stays
  neutral above 20 % left, then tints the icon and reading amber at 20 % left
  and red at 10 %. Clicking it opens a popover styled like the host statistics
  dialogs (menu material, 16px radius,
  title rule, value rows) with every provider-reported window: remaining share,
  a bar, and the time until each resets. The popover refreshes immediately when
  opened, again every 60 seconds while open, and on demand with its refresh
  control; folded away it only reads once every five minutes. Escape, the close
  button, or a click outside the panel closes it and returns focus to the pill.
- **Follows the selected provider.** The pill exists only while the session's
  selected model runs on a provider this bundle can read; switching the
  composer's model seat to another provider removes it, and switching back
  restores it without a reload. The provider's label is part of the copy, so
  adding a provider does not change the layout.
- **Agent tool `provider_quota`.** Any session in this profile can ask for the
  current quota; the tool returns structured numbers per window plus a
  plain-text summary, and refreshes at most once every 30 seconds. It takes an
  optional `provider` argument and, when omitted, uses the only supported
  provider if there is exactly one; with several supported providers the caller
  must name one. The tool stays available even when another provider is
  selected, because an explicit quota question remains meaningful.
- **Authenticated Web channel.** The panel does not use a public HTTP route; it
  calls the `/provider-quota` RPC channel over the harness API bridge, so the
  host's existing Origin and browser-authentication checks apply.

## Adding another provider

Both halves keep a small registry:

1. `quota.js` — add an entry to `PROVIDERS` with a display label and a `read`
   function that resolves that provider's credential and normalizes its reply
   into `{ provider, label, fetchedAt, windows[] }`.
2. `client.js` — add the same provider id with its label to `QUOTA_PROVIDERS`.

The RPC channel and the agent tool both accept the provider id, caching is per
provider, and the pill then appears automatically while that provider is
selected. Providers without an entry are simply invisible to this bundle.

## Where the shipped OpenCode Go reader gets its credential

Read-only, in this order:

1. The harness credential store, resolving `OPENCODE_GO_API_KEY` and then
   `OPENCODE_API_KEY`. A key saved in the harness model settings lives here, because a
   stored value never enters the process environment.
2. `OPENCODE_GO_API_KEY` and then `OPENCODE_API_KEY` in the harness process environment.
3. `$XDG_DATA_HOME/opencode/auth.json`, then `~/.local/share/opencode/auth.json`:
   the `opencode-go` entry's API key, falling back to the `opencode` entry.

The key is sent only to `https://opencode.ai/zen/go/v1/usage` and never reaches
the browser or the session log.

## Where the shipped CommandCode GOAT reader gets its credential

Read-only, in this order:

1. The harness credential store, resolving `COMMANDCODE_GOAT_API_KEY`,
   `COMMAND_CODE_API_KEY`, and then `COMMANDCODE_API_KEY`. A key saved in the
   harness model settings lives here, because a stored value never enters the
   process environment.
2. The same names in the harness process environment.
3. `~/.commandcode/auth.json` (written by `cmd login`): its top-level `apiKey` or
   `api_key`.

A route key the billing API rejects can fall through to the next distinct
credential, so a Provider-API-scoped route key does not block a CLI or
environment key. The reader calls `https://api.commandcode.ai/alpha/whoami`,
`/alpha/billing/credits`, `/alpha/billing/subscriptions`, and
`/alpha/usage/summary`; `COMMANDCODE_API_URL` overrides the host. The key is
sent only to that host and never reaches the browser or the session log.

The rolling CommandCode windows are spend caps (`used / cap`). The monthly row is
not a provider-published window: it is the billing-period credit pool,
`spent / (spent + remaining)`, with the subscription period end as its reset.
When either half is missing the monthly row is omitted rather than invented.

## Limitations

- OpenCode Go percentages are whatever the provider reports; CommandCode's
  rolling percentages are computed from the provider's `used` and `cap`, and its
  monthly percentage from the credit pool. The harness does not otherwise
  estimate or reconcile them.
- The CommandCode billing calls are the undocumented `/alpha` endpoints its CLI
  uses; they may change without notice.
- A short window can reset while the popover is open; the displayed time is
  refreshed by the next read rather than by a live timer.
- No history, charts, or notifications — only the provider's current windows.
- The pill appears where the composer dock exists, which is inside a
  conversation. Profiles without the Web connection service still get the
  agent tool.
