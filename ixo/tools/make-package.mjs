// usage: node make-package.mjs <build-checkout> <out-dir> <version> <commit>
// Assembles the npm package with the published package's layout (same files,
// same loaders from the checkout, the new pkg/), plus NOTICE-IXO.md, and packs
// it into <out-dir>. The package keeps its npm name, so it replaces the
// published one with no code change in the apps.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const [work, out, version, commit] = process.argv.slice(2);
const dir = join(out, 'package');
if (existsSync(dir)) for (const f of readdirSync(dir, { recursive: true }).reverse()) {
  const p = join(dir, f);
  try { rmSync(p); } catch { /* folder: removed when empty below */ }
}
mkdirSync(join(dir, 'pkg'), { recursive: true });
for (const f of readdirSync(out)) if (f.endsWith('.tgz')) rmSync(join(out, f));

const upstream = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8'));
for (const f of upstream.files) {
  const src = f.startsWith('pkg/') ? join(out, f) : join(work, f);
  copyFileSync(src, join(dir, f));
}
copyFileSync(join(work, 'LICENSE'), join(dir, 'LICENSE'));
copyFileSync(join(work, 'README.md'), join(dir, 'README.md'));

const diff = readFileSync(join(out, 'source.diff'), 'utf8');
const changes = [
  'The `experimental-x509-identity-verification` and `rust-x509-verifier-impl` features of matrix-sdk-crypto are off, so the X.509 / CMS / rustls / ring / webpki stack is not compiled in. `OlmMachine.initialize` and `OlmMachine.initFromStore` keep their parameters; passing `caCertsPem`, `x509Signer` or `x509Validity` now rejects with an error instead of enabling X.509.',
  'Rust `tracing` is compiled out (`release_max_level_off`): the wasm writes no Rust log lines to the JS logger. Errors still reach JS as exceptions and rejected promises.',
  'Source paths kept in panic messages are shortened (`--remap-path-prefix`).',
  '`getVersions()` reports the upstream tag and commit this build is based on (`git_description` v18.9.2, `git_sha` d9d901f).',
];
writeFileSync(join(dir, 'NOTICE-IXO.md'), [
  `# IXO build ${version}`,
  '',
  `Built from https://github.com/ixofoundation/matrix-sdk-crypto-wasm commit ${commit},`,
  'a fork of https://github.com/matrix-org/matrix-sdk-crypto-wasm tag v18.9.2 (Apache-2.0, see LICENSE),',
  'with `ixo/build.sh`. See IXO-FORK.md in that repository. Changes to the upstream source and build:',
  '',
  ...changes.map((c) => `- ${c}`),
  '',
  'API difference to the published 18.9.2 package:',
  '',
  '```',
  readFileSync(join(out, 'api-diff.txt'), 'utf8').trim(),
  '```',
  '',
  'Source diff applied to the tag:',
  '',
  '```diff',
  diff.trim(),
  '```',
  '',
].join('\n'));

const pkg = { ...upstream, version };
delete pkg.devDependencies;
delete pkg.scripts;
delete pkg.packageManager;
pkg.description = `${upstream.description} (IXO build: see NOTICE-IXO.md)`;
pkg.files = [...upstream.files, 'NOTICE-IXO.md'];
writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 4) + '\n');

const res = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: dir, encoding: 'utf8' }));
console.log(`package: ${join(out, res[0].filename)} (${res[0].size} B packed, ${res[0].entryCount} files, ${res[0].integrity})`);
