# IXO build of matrix-sdk-crypto-wasm (18.9.2-ixo.1)

This branch is upstream **v18.9.2** of `@matrix-org/matrix-sdk-crypto-wasm` with two small build changes that make
the wasm smaller, plus a pinned, reproducible release build. The JavaScript API is the same as the published 18.9.2
package, so it is a drop-in replacement and keeps the npm name.

- Upstream: https://github.com/matrix-org/matrix-sdk-crypto-wasm, tag `v18.9.2`
  (commit `d9d901fa9d54a25be986fbb87f6a3b749c83cff0`).
- This fork: https://github.com/ixofoundation/matrix-sdk-crypto-wasm, branch `v18.9.2-ixo`, release tag
  `v18.9.2-ixo.1`.
- Used by the IXO matrix-js-sdk fork (https://github.com/ixofoundation/matrix-js-sdk, `v45.2.0-ixo.4`) in the IXO
  Portal, the Yo wallet and Jambo (ixofoundation/jambo). Jambo's build rewrites two lines of `index.mjs` (the wasm
  URL, and the `initAsync` memo so a failed download can be retried) and fails if they change: tell its maintainers
  before changing either.

## What changed and why

| Change                                                                                                                                                                         | Effect                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| The `experimental-x509-identity-verification` and `rust-x509-verifier-impl` features of matrix-sdk-crypto are off (`Cargo.toml`; `Cargo.lock` only loses packages; `src/machine.rs`, `src/x509_signer.rs`) | The X.509, CMS, rustls, ring and webpki code is not compiled in. Neither app uses X.509 identity verification.                                  |
| Rust `tracing` is compiled out (`release_max_level_off` in `Cargo.toml`)                                                                                                     | The wasm writes no Rust log lines to the JS logger. Errors still reach JS as exceptions and rejected promises.                                   |
| Release build: `ixo/build.sh` with `--remap-path-prefix`                                                                                                                       | Shorter source paths in panic messages, and the output does not depend on the build machine's paths.                                            |

Size of the wasm as the apps serve it (debug sections stripped): published 18.9.2 4,791,631 B raw / 1,284,355 B
brotli; this build 3,960,316 B raw / **1,065,376 B brotli (-17 %)**. Speed: every crypto operation within noise of
the published build in headless Chromium; `initAsync` about 10 % faster.

## API difference

- Every export, class and member of the published 18.9.2 package is present, with the same TypeScript declarations
  (checked by `ixo/tools/check-exports.mjs` on every build). One leaked C symbol export of `ring` is gone; the JS glue
  never called it.
- `OlmMachine.initialize` and `OlmMachine.initFromStore` keep their `caCertsPem`, `x509Signer` and `x509Validity`
  parameters, but passing any of them now **rejects** with "X.509 identity verification is not included in this build
  ..." instead of enabling X.509.
- `getVersions()` reports the upstream base: `git_description` `v18.9.2`, `git_sha` `d9d901f`. The IXO identity is
  the package version `18.9.2-ixo.1`.
- Store and wire formats are unchanged (same crate versions and lockfile). Checked: Olm and Megolm both ways between
  this build and the published wasm, and an IndexedDB crypto store moved published -> IXO -> published -> IXO with all
  history readable.

## Reproducible build

The release package is built only by `ixo/build.sh`, from a **committed** state of this repository (it checks the
commit out into a build folder, so local changes cannot reach a release). Pinned inputs are in `ixo/VERSIONS`:

- Rust **1.99.1** (`rustc 1.99.1 (58cf8f9c3 2026-10-13)`, the compiler named in the published wasm), target
  `wasm32-unknown-unknown`; crates from crates.io with the checksums in `Cargo.lock`, `cargo build --locked`, upstream's
  release profile (`opt-level = "z"`, fat LTO, one codegen unit).
- wasm-bindgen CLI **0.2.128** (= the crate in `Cargo.lock`), SHA-256 pinned (trust on first use: no official checksum
  is published).
- binaryen **version_124** (`wasm-opt -Oz -g`, as upstream's wasm-pack profile), SHA-256 equal to the release's.
- Babel 7.28.6 / 7.29.0 for `pkg/*.cjs` (`ixo/tools/package.json`), which reproduces upstream's `.cjs` byte for byte.
- The prebuilt tools are downloaded for **macOS arm64** (`ixo/VERSIONS`). Another platform needs the matching
  downloads and hashes added there.

```sh
rustup toolchain install 1.99.1 --profile minimal --target wasm32-unknown-unknown   # once
ixo/build.sh            # builds HEAD; or: ixo/build.sh <commit>
```

Output in `ixo/out/` (git-ignored): `matrix-org-matrix-sdk-crypto-wasm-<version>.tgz` (the release asset), the package
folder, `served.wasm`, `sizes.json`, `build.log`, `SHA256SUMS`. A first build takes about 5 to 15 minutes; the cache
(`IXO_WASM_CACHE`, default `~/.cache/ixo-crypto-wasm-build`, about 2 GB) makes later builds quick.

## Checks run by every build

1. SHA-256 of every downloaded tool, and the exact versions of rustc, wasm-bindgen and wasm-opt.
2. `ixo/tools/sanity.mjs` (Node): OlmMachine set-up, cross-signing bootstrap, Olm and Megolm messages both ways within
   the build and against the published 18.9.2 wasm in both directions.
3. `ixo/tools/check-exports.mjs`: the API equals the published package (see "API difference").
4. The wasm's SHA-256 must equal `WASM_SHA256` in `ixo/VERSIONS`, the hash of the build tested in both apps
   (`7f804f91...a37911e5`). The build fails otherwise. After an intended source change, test the new build in both
   apps and then update that value in the same pull request.

Upstream's own Rust and JS test suites were not run for this release; the
matrix-js-sdk test suite (all crypto integration tests), the Yo wallet unit tests and its end-to-end People suite on a
local Synapse, and the Portal's end-to-end Matrix suites ran against this build.

## Upgrading to a newer upstream version

1. `git fetch upstream --tags`; create the version branch at the new tag (`git switch -c v<NEW>-ixo v<NEW>`) and push
   it, so pull requests show only IXO's changes.
2. On a work branch from it, cherry-pick the IXO commits of `v18.9.2..v18.9.2-ixo.1` and resolve conflicts. Check
   that the X.509 feature names and the `tracing` dependency still exist in `Cargo.toml`.
3. Update `ixo/VERSIONS`: upstream tag and commit, the rustc version named in the published wasm's `producers` section,
   the wasm-bindgen version from `Cargo.lock`, `PUBLISHED_SPEC` and `PUBLISHED_INTEGRITY`. Run `ixo/build.sh`; it
   fails on the wasm hash: test the new build in both apps, then set `WASM_SHA256`.
4. Notes for that move:
   - **Upstream strips its binary itself since 19.1.0**: the published wasm no longer carries the large `name` section.
     The apps' own strip steps then find nothing to remove (fine), and the size comparison must use the published
     19.x file as published.
   - **Newer matrix-js-sdk versions depend on wasm 19.x.** Moving the SDK fork past 45.x means moving this fork to
     19.x first, and the version pin in the SDK fork's `package.json` with it.
5. Version `<NEW>-ixo.1`, release as below.

## How to release

1. Pull request from a work branch into `v18.9.2-ixo` in `ixofoundation/matrix-sdk-crypto-wasm` (never into `main`,
   never into matrix-org). Bump `version` in `package.json` (`18.9.2-ixo.N`).
2. Merge. On the merged commit run `ixo/build.sh` (it refuses a wasm that differs from the tested one).
3. Tag the merged commit `v18.9.2-ixo.N` (signed) and push the tag.
4. Create the GitHub release for the tag with `ixo/out/matrix-org-matrix-sdk-crypto-wasm-18.9.2-ixo.N.tgz` and the
   `SHA256SUMS` lines in the notes.
5. The apps install the release asset by URL (`overrides` in both apps, so there is one copy); see the SDK fork's
   `IXO-FORK.md`, "How the apps install it".

This branch has no npm release workflow: upstream's `.github/workflows/release.yml` publishes to npm on any tag
matching `v[0-9]+.*`, which our tags match, so it is removed here. GitHub Actions are switched off for this
repository; keep them off unless the remaining workflows are reviewed.

## Licence

Apache-2.0, as upstream (`LICENSE`). The changes are listed above and in `NOTICE-IXO.md` inside every released
package, which also carries the full source diff against the upstream tag. The scripts in `ixo/` are IXO's;
`ixo/tools/wasm-strip.mjs` is taken unchanged from the Yo wallet.
