#!/usr/bin/env node
/**
 * Repository check for @david18284/dsh-provider-quota.
 *
 * Runs without dependencies: syntax-checks the shipped JavaScript, parses the
 * JSON data files, and asserts the manifest invariants DSH relies on when it
 * installs this bundle (bundle patch row, client module id, engines, and the
 * published file allowlist). Exits non-zero on the first failing group.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []

const pass = (message) => console.log(`ok   ${message}`)
const fail = (message) => {
  failures.push(message)
  console.error(`FAIL ${message}`)
}
const read = (relative) => readFileSync(join(root, relative), 'utf8')
const readJson = (relative) => JSON.parse(read(relative))

// 1. Shipped JavaScript parses as an ES module in this package's scope.
for (const file of ['index.js', 'quota.js', 'client.js']) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' })
  if (result.status === 0) pass(`syntax ${file}`)
  else fail(`syntax ${file}: ${(result.stderr || result.error || '').toString().trim()}`)
}

// 2. Data files parse.
for (const file of ['package.json', 'locale/en.json', 'locale/zh.json']) {
  try {
    readJson(file)
    pass(`json ${file}`)
  } catch (error) {
    fail(`json ${file}: ${error.message}`)
  }
}

const pkg = readJson('package.json')
const expectName = '@david18284/dsh-provider-quota'
const expectRepo = 'git+https://github.com/dli7319/dsh-provider-quota.git'

// 3. Publish identity.
if (pkg.name === expectName) pass(`package name ${expectName}`)
else fail(`package name must be ${expectName}, found ${JSON.stringify(pkg.name)}`)
if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version ?? '')) pass(`version ${pkg.version}`)
else fail(`version must be semver, found ${JSON.stringify(pkg.version)}`)
if (pkg.private !== true) pass('publishable (no private:true)')
else fail('package.json must not set private:true')
if (pkg.publishConfig?.access === 'public') pass('publishConfig.access public')
else fail('publishConfig.access must be "public"')
if (pkg.license === 'MIT') pass('license MIT')
else fail(`license must be MIT, found ${JSON.stringify(pkg.license)}`)
if (pkg.repository?.url === expectRepo) pass('repository matches the provenance source')
else fail(`repository.url must be ${expectRepo}`)

// 4. DSH compatibility fences.
if (pkg.engines?.dsh === '>=0.2.2-rc.5 <0.3.0') pass('engines.dsh range')
else fail(`engines.dsh must be ">=0.2.2-rc.5 <0.3.0", found ${JSON.stringify(pkg.engines?.dsh)}`)
if (pkg.engines?.node === '>=24.9.0') pass('engines.node range')
else fail(`engines.node must be ">=24.9.0", found ${JSON.stringify(pkg.engines?.node)}`)

// 5. Bundle patch inserts this package under the expected row id.
if (!existsSync(join(root, 'cordis.patch.yml'))) fail('cordis.patch.yml is missing')
else {
  const patch = read('cordis.patch.yml')
  if (patch.includes('id: provider-quota')) pass('bundle row id provider-quota')
  else fail('cordis.patch.yml must insert row id "provider-quota"')
  if (patch.includes(`name: '${pkg.name}'`)) pass('bundle row names this package')
  else fail(`cordis.patch.yml must name ${pkg.name}`)
}

// 6. Manifest wiring.
if (pkg.dsh?.bundle?.patch === './cordis.patch.yml') pass('dsh.bundle.patch')
else fail('dsh.bundle.patch must be "./cordis.patch.yml"')
if (pkg.dsh?.client?.platform === 'web') pass('dsh.client.platform web')
else fail('dsh.client.platform must be "web"')
const client = read('client.js')
if (client.includes(`id: '${pkg.name}'`)) pass('client module id matches package name')
else fail('client.js module id must match the package name')

// Both halves keep a provider registry; a provider that exists in only one is
// invisible to the pill or has no Host reader, so assert they stay in step.
const quota = read('quota.js')
for (const providerId of ['opencode-go', 'commandcode-goat']) {
  if (quota.includes(`'${providerId}'`)) pass(`quota.js registers ${providerId}`)
  else fail(`quota.js must register ${providerId}`)
  if (client.includes(`'${providerId}'`)) pass(`client.js renders ${providerId}`)
  else fail(`client.js must render ${providerId}`)
}

// 7. Published file allowlist: every runtime file ships, screenshots do not.
const files = pkg.files ?? []
for (const required of ['index.js', 'quota.js', 'client.js', 'cordis.patch.yml', 'locale', 'docs/DETAIL.md', 'icon.svg']) {
  if (files.includes(required)) pass(`files includes ${required}`)
  else fail(`files must include ${required}`)
}
if (files.every((entry) => !/\.(png|jpe?g|webp)$/i.test(entry) && !entry.includes('media'))) {
  pass('screenshots excluded from the npm tarball')
} else fail('files must not ship screenshots or media')

// 8. No development-only identifiers leak into shipped sources.
for (const file of ['index.js', 'quota.js', 'client.js', 'cordis.patch.yml']) {
  const text = read(file)
  if (text.includes('@local/')) fail(`${file} still references a @local/ development name`)
  if (text.includes('opencode_go_quota')) fail(`${file} still references the retired tool name`)
}
pass('shipped sources carry publish names only')

// 9. Repository documents.
for (const file of ['README.md', 'LICENSE', 'CHANGELOG.md', 'SECURITY.md']) {
  if (existsSync(join(root, file))) pass(`${file} present`)
  else fail(`${file} is missing`)
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
