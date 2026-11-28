# Open-source and publish plan — dsh-provider-quota

Status: **Phases 1, 2 and 4 done** (2026-11-28) — repository scaffolded and pushed,
nothing published to npm yet. Remaining: the one interactive npm publish, trusted
publisher setup, then the first CI release.

| Step | State |
|---|---|
| Repo scaffold, metadata, LICENSE/README/CHANGELOG/SECURITY, workflows | done |
| Clean docs screenshots (`docs/media/`, excluded from npm tarball) | done |
| `npm run check` green; tarball audited (11 files, no PNGs) | done |
| Git history, `v0.1.0` tag, public repo, `npm-publish` environment | done |
| First npm publish (interactive 2FA) | **yours to run** |
| `npm trust github …` + disallow tokens | **yours to run** |
| GitHub Release `v0.1.0`, then 0.1.1 provenance release | after the two steps above |


Targets:

| Artifact | Value |
|---|---|
| GitHub repo | `github.com/dli7319/dsh-provider-quota` (public) |
| npm package | `@david18284/dsh-provider-quota` (public, npm provenance) |
| Published version | see [Versioning](#8-versioning-and-release-discipline) |
| License | MIT |
| Publish path | GitHub Actions → npm **Trusted Publishing (OIDC) + provenance**, no long-lived tokens |
| Current local name | `@local/dsh-provider-quota` (linked dev install) |

References: [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/),
[`npm trust`](https://docs.npmjs.com/cli/v11/commands/npm-trust/),
[npm provenance](https://docs.npmjs.com/generating-provenance-statements/).

## 0. Preflight (already verified read-only)

| Check | Result |
|---|---|
| `npm whoami` | `david18284` — authenticated to registry.npmjs.org |
| `npm view @david18284/dsh-provider-quota` | `404` — name is free |
| `gh auth status` | logged in as `dli7319`, scopes include `repo` |
| `gh repo view dli7319/dsh-provider-quota` | does not exist — free |
| Installed DSH | `0.2.2-rc.5`, requires Node `>=24.9.0` |
| `npm pack --dry-run` | 11 files, ~104 KB packed / ~134 KB unpacked |
| Current `package.json` | `private: true`, scoped `@local/…`, no `license`/`repository`/`engines` — must change |

There is **no test suite**. Add a tiny `npm run check` (syntax + JSON validation) so CI has something to gate on.

## 1. Publishing model (answer to "OIDC + provenance via GitHub Actions")

- Steady state: every release is published by `.github/workflows/release.yml` on a GitHub
  Release/tag. The job declares `permissions: id-token: write`, uses
  `actions/setup-node` with `registry-url: https://registry.npmjs.org`, and runs
  `npm publish --access public`. npm exchanges the GitHub OIDC token for a short-lived
  publish credential; **provenance attestation is generated automatically** for trusted
  publishing (the `--provenance` flag is optional).
- No `NPM_TOKEN` secret exists after bootstrap. Publish access is then set to
  "Require 2FA and disallow tokens".
- Provenance requires **GitHub-hosted runners**, a **public repository**, and a
  `package.json` `repository` URL that matches the building repo exactly.

### The one unavoidable bootstrap exception

npm cannot attach a trusted publisher to a package that does not exist yet: the
settings page (and `npm trust`) require an existing package. So version **0.1.0**
must be published once by a human with an interactive 2FA session, or staged and
promoted. Two acceptable first-publish paths:

1. **Interactive local publish (recommended, simplest)**
   `npm login` (2 h session, 2FA enforced) → `npm publish --access public`.
   No token is stored anywhere; provenance is absent for this one version only.
2. **Staged publish, then promote**
   `npm stage publish --access public` from the same interactive session, then
   promote it on npmjs.com. Same trust model, adds a review step.

After that, configure the trusted publisher (CLI or website) and never publish
locally again.

## 2. Phase 1 — repository and package metadata (no network writes)

Create these files in the package directory, which becomes the repo root:

- [ ] `LICENSE` — MIT, copyright line (needs name + year).
- [ ] `README.md` — what it is, screenshot (raw.githubusercontent URL), requirements,
      install, usage (pill, popover, `provider_quota` tool), supported providers,
      privacy/credential notes, "unofficial OpenCode Go endpoint" caveat, development
      (linked install), license.
- [ ] `.gitignore` — `node_modules/`, `*.tgz`, `.DS_Store`, editor files.
- [ ] `CHANGELOG.md` — Keep a Changelog, `0.1.0` entry.
- [ ] `SECURITY.md` — how to report a vulnerability (GitHub private advisories).
- [ ] `.github/workflows/release.yml` — the OIDC publish workflow (below).
- [ ] `.github/workflows/check.yml` (optional) — `npm run check` on push/PR.
- [ ] `scripts/check.mjs` + `"check": "node scripts/check.mjs"` — `node --check` each JS
      file, parse each JSON/YAML-ish file that is data, assert manifest invariants
      (name/version/files/dsh keys).
- [ ] Re-generate or sanitize screenshots; move them to `docs/media/` and keep them
      **out of the npm tarball** (README references them by raw GitHub URL).

### `package.json` changes (exact shape)

```jsonc
{
  "name": "@david18284/dsh-provider-quota",
  "version": "0.1.0",
  "description": "Provider subscription quota for DeepSeek Harness …",
  "license": "MIT",
  "author": "David Li <…>",
  "private": false,                       // or drop the key entirely
  "repository": {
    "type": "git",
    "url": "git+https://github.com/dli7319/dsh-provider-quota.git"
  },
  "bugs": { "url": "https://github.com/dli7319/dsh-provider-quota/issues" },
  "homepage": "https://github.com/dli7319/dsh-provider-quota#readme",
  "keywords": [
    "dsh-plugin", "deepseek-harness", "dsh", "quota", "usage",
    "opencode", "opencode-go", "agent-tool"
  ],
  "engines": {
    "dsh": ">=0.2.2-rc.5 <0.3.0",
    "node": ">=24.9.0"
  },
  "publishConfig": { "access": "public" },
  "files": [
    "index.js", "quota.js", "client.js", "cordis.patch.yml",
    "locale", "icon.svg", "docs/DETAIL.md",
    "!docs/**/*.png"                    // screenshots stay in git, not in the tarball
  ]
}
```

Notes:

- `engines.dsh` is read first by DSH compatibility checks; it must cover the releases
  you support. `engines.node` mirrors DSH's own floor.
- npm always ships `README.md` and `LICENSE` even when they are not in `files`.
- Keep the `@local/` linked install for development; it is a different package name,
  so it can coexist in a profile — **but not both at once in the same profile**, because
  both would insert the same plugin row/UI ids. Registry testing goes in a scratch profile.

## 3. Phase 2 — first publish bootstrap (one-time, human 2FA)

Prerequisities: npm 2FA enabled on `david18284`; membership of the `@david18284`
scope/org; clean working tree; `npm run check` green.

```bash
# 1. Clean build + inspect exactly what will ship
npm run check
npm pack --dry-run
npm pack --json | jq '.["@david18284/dsh-provider-quota"].files[].path'

# 2. Interactive session (2 h, 2FA enforced) and first publish
npm login
npm publish --access public

# 3. Verify
npm view @david18284/dsh-provider-quota version dist-tags repository
```

Acceptance: version `0.1.0` is on npm, tarball contents match the allowlist, no
screenshots, README/license present. Provenance is *expected to be absent* for this
manual publish; that is fixed from 0.1.1 onward.

## 4. Phase 3 — attach the trusted publisher, then close the token door

```bash
# CLI form (npm >= 11.15 required; this machine has 12.2.3)
npm trust github @david18284/dsh-provider-quota \
  --file release.yml \
  --repo dli7319/dsh-provider-quota \
  --env npm-publish \
  --allow-publish \
  -y

npm trust list @david18284/dsh-provider-quota
```

Website equivalent: npmjs.com → `@david18284/dsh-provider-quota` →
**Settings → Trusted Publisher → GitHub Actions**, with

| Field | Value |
|---|---|
| Organization or user | `dli7319` |
| Repository | `dsh-provider-quota` |
| Workflow filename | `release.yml` |
| Environment | `npm-publish` |

Then set **Publishing access** → "Require two-factor authentication and disallow
tokens". Consequence: local `npm publish` now requires interactive 2FA; CI publishes
through OIDC only.

## 5. Phase 4 — GitHub repository

```bash
cd dsh-provider-quota
git init -b main
git add -A
git commit -m "feat: provider quota pill, popover, and provider_quota tool (0.1.0)"
gh repo create dli7319/dsh-provider-quota --public --source=. --remote=origin --push
```

On GitHub: create environment **`npm-publish`** (Settings → Environments); optionally
add a required reviewer or a tag protection rule for `v*`. Branch protection on `main`
is optional for a solo maintainer; at minimum require the check workflow.

## 6. Phase 5 — the release workflow (exact file)

`.github/workflows/release.yml`:

```yaml
name: release

on:
  release:
    types: [published]
  workflow_dispatch:
    inputs:
      version:
        description: "Version to publish (must match package.json)"
        required: false

permissions:
  contents: read
  id-token: write   # OIDC trusted publishing + provenance

concurrency:
  group: npm-publish
  cancel-in-progress: false

jobs:
  publish:
    runs-on: ubuntu-24.04
    environment: npm-publish
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 24
          registry-url: https://registry.npmjs.org

      - name: Install toolchain and run checks
        run: npm run check

      - name: Verify published version matches the release tag
        if: github.event_name == 'release'
        run: |
          pkg="$(node -p "require('./package.json').version")"
          test "v${pkg}" = "${GITHUB_REF_NAME}" \
            || { echo "tag ${GITHUB_REF_NAME} != package ${pkg}"; exit 1; }

      - name: Skip an already-published version
        id: probe
        run: |
          version="$(node -p "require('./package.json').version")"
          if npm view "@david18284/dsh-provider-quota@${version}" version >/dev/null 2>&1; then
            echo "already-published=true" >> "$GITHUB_OUTPUT"
          else
            echo "already-published=false" >> "$GITHUB_OUTPUT"
          fi

      - name: Publish with provenance (OIDC, no token)
        if: steps.probe.outputs.already-published == 'false'
        run: npm publish --access public
        env:
          NPM_CONFIG_PROVENANCE: "true"
```

Why the guard: 0.1.0 is published by hand before the trusted publisher exists; tagging
that same commit must not make CI fail on "cannot publish over existing version". The
guard also makes re-runs safe. Note `NODE_AUTH_TOKEN` is intentionally absent — npm
detects the OIDC environment first.

## 7. Phase 6 — verification after the first CI release (0.1.1)

- [ ] `npm view @david18284/dsh-provider-quota version` shows the new version.
- [ ] npmjs package page shows a **Provenance** badge; the attestation names
      `dli7319/dsh-provider-quota` and `release.yml` (verify with
      `npm audit signatures` in a temp dir, or the "Provenance" link).
- [ ] `npm view … dist.integrity` matches the tarball installed in a scratch profile.
- [ ] **Consumer install test** in a throwaway DSH profile, from the registry:
      `dsh plugin --profile quota-test add @david18284/dsh-provider-quota`, boot it,
      confirm the pill appears for `opencode-go`, the popover renders, and
      `provider_quota` is in the tool list — this validates the npm artifact, not the
      linked workspace copy.
- [ ] Plugin Manager bundle detail shows the title, description, and icon.
- [ ] Engine gate: on a DSH outside the `engines.dsh` range the install is refused
      with a requirements message (spot-check optional).

## 8. Versioning and release discipline

- Start at **0.1.0**; SemVer while the endpoint and UI settle. Breaking rename →
  `0.2.0`/`1.0.0`; provider additions → minor.
- Release flow: bump `version` + `CHANGELOG` in a PR → merge → create GitHub Release
  `vX.Y.Z` → workflow publishes → verify provenance → announce.
- Never reuse a version; deprecate bad ones with `npm deprecate` rather than unpublish.
- Keep the linked `@local/` install out of profiles that run the registry version.

## 9. Risks, caveats, and open questions

| Risk | Mitigation |
|---|---|
| `@david18284` scope ownership must be confirmed (org membership) | Check npmjs.com org page before the first publish; can't publish to a scope you don't own |
| Trusted publisher cannot exist before the package | Interactive 2FA bootstrap publish (Phase 2), then `npm trust` |
| Provenance requires public repo + matching `repository` | Repo public from the start; exact URL/case in `package.json` |
| Screenshots contain session titles/token counts | Regenerate from a clean throwaway session; keep out of the tarball |
| OpenCode Go usage endpoint is undocumented | Label the provider reader experimental in README; a provider break should only degrade that provider |
| Credential handling is a security-sensitive surface | README states: key stays in the host process, read-only, sent only to the provider endpoint; no key in logs/browser |
| Node engine mismatch | `engines.node >= 24.9.0`, same as DSH |
| Name squatting / accidental 404 reverts | First publish reserves the name; enable 2FA-only publishing afterwards |

## 10. Execution checklist (ordered)

1. [ ] Confirm decisions in §11.
2. [ ] Phase 1 files + `package.json` metadata; `npm run check`; `git init`.
3. [ ] Create GitHub repo, push, add `npm-publish` environment.
4. [ ] `npm login` + `npm publish --access public` for 0.1.0 (human 2FA).
5. [ ] `npm trust github …` + disallow tokens.
6. [ ] Tag `v0.1.0` and publish the GitHub Release (workflow skips already-published 0.1.0).
7. [ ] Bump to 0.1.1, tag, release → first CI/provenance publish; verify §7.
8. [ ] Registry consumer install test in a scratch profile.
9. [ ] Optional: submit to the DSH plugin market index / add repo topics
       `dsh-plugin`, `deepseek-harness`.

## 11. Decisions needed from you

1. **License holder line** — MIT with which name/copyright? (e.g. `Copyright (c) 2026 David Li`)
2. **Repo visibility** — public (required for provenance)?
3. **First version** — `0.1.0`?
4. **npm scope** — is the `@david18284` org yours on npmjs.com?
5. **First publish** — you run the interactive `npm login` + `npm publish` (2FA), or
   should the plan use `npm stage publish` and promote on the website?
6. **Screenshots** — regenerate clean ones, or omit them from the README?

Once 1–6 are answered I can execute Phases 1 and 4 (all local files, git history, and
repo creation) and leave the two interactive npm steps for you.
