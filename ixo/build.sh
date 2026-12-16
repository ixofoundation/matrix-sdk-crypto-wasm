#!/bin/zsh
# IXO release build of @matrix-org/matrix-sdk-crypto-wasm. See IXO-FORK.md.
#
# usage: ixo/build.sh [<commit>]   (default: HEAD)
#
# Builds the npm package from a COMMITTED state of this repository: the commit
# is checked out into a separate build folder in the cache, so local changes in
# your working copy never reach a release. Output:
#   ixo/out/package/                      the package folder
#   ixo/out/<name>-<version>.tgz          the packed package (release asset)
#   ixo/out/build.log, sizes.json, served.wasm, SHA256SUMS
# The build fails if the wasm differs from WASM_SHA256 in ixo/VERSIONS (the
# hash of the tested build). After an intended source change, update that value.
#
# Pinned inputs are in ixo/VERSIONS. Cache (toolchain downloads, build
# checkouts, cargo target dir; about 2 GB):
#   IXO_WASM_CACHE, default ${XDG_CACHE_HOME:-$HOME/.cache}/ixo-crypto-wasm-build
set -eu
setopt pipefail
HERE=${0:A:h}
REPO=${HERE:h}
source $HERE/VERSIONS

COMMIT=$(git -C $REPO rev-parse --verify "${1:-HEAD}^{commit}")
git -C $REPO merge-base --is-ancestor $UPSTREAM_COMMIT $COMMIT \
  || { echo "$COMMIT does not contain upstream $UPSTREAM_TAG ($UPSTREAM_COMMIT)" >&2; exit 1; }

CACHE=${IXO_WASM_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/ixo-crypto-wasm-build}
OUT=$HERE/out
mkdir -p $CACHE/dl $CACHE/tools $CACHE/work $OUT
LOG=$OUT/build.log
: > $LOG
say() { print -r -- "[$(date +%H:%M:%S)] $*" | tee -a $LOG; }
say "IXO build of commit $COMMIT"

# ---------------------------------------------------------------- toolchain
fetch() { # url sha256 file
  local f=$CACHE/dl/$3
  if [[ ! -f $f ]]; then say "download $1"; curl -fsSL --retry 3 -o $f.part $1; mv $f.part $f; fi
  local got=$(shasum -a 256 $f | cut -d' ' -f1)
  [[ $got == $2 ]] || { echo "checksum mismatch for $f: $got != $2" >&2; exit 1; }
}
fetch $WASM_BINDGEN_URL $WASM_BINDGEN_SHA256 ${WASM_BINDGEN_URL:t}
fetch $BINARYEN_URL $BINARYEN_SHA256 ${BINARYEN_URL:t}
WBG_DIR=$CACHE/tools/${${WASM_BINDGEN_URL:t}%.tar.gz}
BINARYEN_DIR=$CACHE/tools/binaryen-$BINARYEN_VERSION
[[ -x $WBG_DIR/wasm-bindgen ]] || tar -xzf $CACHE/dl/${WASM_BINDGEN_URL:t} -C $CACHE/tools
[[ -x $BINARYEN_DIR/bin/wasm-opt ]] || tar -xzf $CACHE/dl/${BINARYEN_URL:t} -C $CACHE/tools
WBG=$WBG_DIR/wasm-bindgen
WASM_OPT=$BINARYEN_DIR/bin/wasm-opt
[[ "$($WBG --version)" == "wasm-bindgen $WASM_BINDGEN_VERSION"* ]] || { echo "wrong wasm-bindgen: $($WBG --version)" >&2; exit 1; }
[[ "$($WASM_OPT --version)" == *"$BINARYEN_VERSION"* ]] || { echo "wrong wasm-opt: $($WASM_OPT --version)" >&2; exit 1; }

export PATH="$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN=$RUST_TOOLCHAIN
if ! rustup run $RUST_TOOLCHAIN rustc --version >/dev/null 2>&1; then
  echo "Rust $RUST_TOOLCHAIN missing: rustup toolchain install $RUST_TOOLCHAIN --profile minimal --target wasm32-unknown-unknown" >&2; exit 1
fi
[[ "$(rustc --version)" == "$RUSTC_VERSION_LINE" ]] || { echo "wrong rustc: $(rustc --version)" >&2; exit 1; }
rustup target list --installed --toolchain $RUST_TOOLCHAIN | grep -qx wasm32-unknown-unknown \
  || { echo "rustup target add wasm32-unknown-unknown --toolchain $RUST_TOOLCHAIN" >&2; exit 1; }

[[ -x $HERE/tools/node_modules/.bin/babel ]] || (cd $HERE/tools && npm ci --no-audit --no-fund >> $LOG 2>&1)

# The published package: reference for the API check and the sanity exchange.
PUB=$CACHE/published
if [[ ! -f $PUB/package/package.json ]]; then
  mkdir -p $PUB
  (cd $PUB && npm pack $PUBLISHED_SPEC --json > pack.json)
  grep -q "\"integrity\": \"$PUBLISHED_INTEGRITY\"" $PUB/pack.json || { echo "published package integrity mismatch" >&2; exit 1; }
  tar -xzf $PUB/matrix-org-matrix-sdk-crypto-wasm-$UPSTREAM_VERSION.tgz -C $PUB
fi

# ---------------------------------------------------------------- sources
# A clean checkout of the commit (a git worktree of this repo inside the cache).
WORK=$CACHE/work/src
if [[ -d $WORK ]]; then
  git -C $WORK checkout -q --detach -f $COMMIT
  git -C $WORK clean -q -fdx
else
  git -C $REPO worktree add -q --detach $WORK $COMMIT
fi
[[ "$(git -C $WORK rev-parse HEAD)" == $COMMIT ]] || { echo "build checkout is not at $COMMIT" >&2; exit 1; }
VERSION=$(node -p "require('$WORK/package.json').version")
# What the release changes in the upstream source (the build kit and docs are left out).
git -C $WORK diff $UPSTREAM_COMMIT HEAD -- . ':(exclude)ixo' ':(exclude)IXO-FORK.md' ':(exclude)README.md' ':(exclude).github' ':(exclude)package.json' > $OUT/source.diff

# ---------------------------------------------------------------- cargo
export CARGO_TARGET_DIR=$CACHE/target/release
# Setting this replaces the repo's .cargo/config.toml target rustflags, so the
# getrandom backend flag from there is repeated here. The path remaps shorten
# the source paths kept in panic messages and make the output independent of
# the build machine's paths (rustc uses the LAST matching prefix).
FLAGS=(--cfg 'getrandom_backend="wasm_js"')
FLAGS+=(--remap-path-prefix=$HOME=home)
REG=$(print -l ${CARGO_HOME:-$HOME/.cargo}/registry/src/index.crates.io-*(N/) | head -1)
[[ -n $REG ]] && FLAGS+=(--remap-path-prefix=$REG=crates)
FLAGS+=(--remap-path-prefix=$WORK=matrix-sdk-crypto-wasm)
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="${(j: :)FLAGS}"
# getVersions() reports the upstream tag and commit this build is based on
# (build.rs would otherwise embed the IXO commit, so every docs-only commit
# would change the binary). The IXO identity is the package version.
export VERGEN_GIT_DESCRIBE=$UPSTREAM_TAG
export VERGEN_GIT_SHA=${UPSTREAM_COMMIT[1,7]}
say "cargo build (flags: $CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS)"
START=$SECONDS
(cd $WORK && cargo build --release --locked --target wasm32-unknown-unknown) >> $LOG 2>&1 \
  || { grep -E '^error' -A12 $LOG | head -80; exit 1; }
say "cargo done in $(( SECONDS - START )) s"
cp $CARGO_TARGET_DIR/wasm32-unknown-unknown/release/matrix_sdk_crypto_wasm.wasm $OUT/cargo.wasm

# ---------------------------------------------------------------- wasm-bindgen + wasm-opt
# The same steps as upstream's scripts/build.sh (wasm-pack build --target bundler
# --weak-refs --release, whose release profile runs `wasm-opt -Oz -g`).
mkdir -p $OUT/pkg
for f in $OUT/pkg/*(N); do rm -- $f; done
$WBG $OUT/cargo.wasm --target bundler --weak-refs --typescript --out-name matrix_sdk_crypto_wasm --out-dir $OUT/pkg >> $LOG 2>&1
rm -- $OUT/pkg/matrix_sdk_crypto_wasm.js   # upstream ships its own loaders instead
$WASM_OPT -Oz -g $OUT/pkg/matrix_sdk_crypto_wasm_bg.wasm -o $OUT/oz-g.wasm >> $LOG 2>&1
cp $OUT/oz-g.wasm $OUT/pkg/matrix_sdk_crypto_wasm_bg.wasm
# What the apps serve: debug custom sections dropped (the apps strip it the same way).
node $HERE/tools/strip-file.mjs $OUT/oz-g.wasm $OUT/served.wasm >> $LOG
# Same Babel step as upstream; with no config file this reproduces the
# published pkg/*.cjs byte for byte (checked on the published .js).
(cd $OUT/pkg && $HERE/tools/node_modules/.bin/babel matrix_sdk_crypto_wasm_bg.js --out-dir . --out-file-extension .cjs \
  --no-babelrc --plugins $HERE/tools/node_modules/@babel/plugin-transform-modules-commonjs) >> $LOG 2>&1

# ---------------------------------------------------------------- checks
node $HERE/tools/measure.mjs --json $OUT/sizes.json $OUT/cargo.wasm $OUT/oz-g.wasm $OUT/served.wasm $OUT/pkg/matrix_sdk_crypto_wasm_bg.js | tee -a $LOG
node $HERE/tools/sanity.mjs $OUT/pkg $PUB/package/pkg | tee -a $LOG
node $HERE/tools/check-exports.mjs dropin $OUT/pkg $CACHE | tee -a $LOG
GOT=$(shasum -a 256 $OUT/pkg/matrix_sdk_crypto_wasm_bg.wasm | cut -d' ' -f1)
if [[ $GOT != $WASM_SHA256 ]]; then
  echo "wasm sha256 $GOT differs from WASM_SHA256 in ixo/VERSIONS ($WASM_SHA256)." >&2
  echo "If the source change is intended, test the new build and update WASM_SHA256." >&2
  exit 1
fi
say "wasm sha256 $GOT = WASM_SHA256 (the tested build)"

# ---------------------------------------------------------------- package
node $HERE/tools/make-package.mjs $WORK $OUT $VERSION $COMMIT | tee -a $LOG
(cd $OUT && shasum -a 256 *.tgz pkg/matrix_sdk_crypto_wasm_bg.wasm served.wasm > SHA256SUMS && cat SHA256SUMS) | tee -a $LOG
say "done: $OUT"
