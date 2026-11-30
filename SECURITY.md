# Security policy

## Supported versions

Only the latest published version receives fixes.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting:
<https://github.com/dli7319/dsh-provider-quota/security/advisories/new>

Do not open a public issue for a security problem. Include the affected version, a description of
the impact, and reproduction steps or a proof of concept.

## Scope notes

- The plugin reads a provider API key from the local OpenCode credential file (or
  `OPENCODE_API_KEY`), from the CommandCode CLI's `~/.commandcode/auth.json` (or
  `COMMAND_CODE_API_KEY`), or from the harness credential store, inside the harness host process.
  It never forwards the key to the browser or writes it to the session log. Reports involving
  credential handling are in scope.
- The browser half talks to the host through the harness's authenticated RPC bridge; there is no
  public HTTP route for quota data.
- Quota values are whatever the provider reports; the plugin does not verify them. CommandCode's
  monthly row is derived from the provider's billing-period spend and remaining credits.
