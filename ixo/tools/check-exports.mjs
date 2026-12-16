// usage: node check-exports.mjs <profile> <pkg-dir> <cache-dir>
// Compares the API of a build with the published 18.9.2 package:
//   - the wasm module's exports (name + kind),
//   - the JS glue's exports, and every exported class's static and prototype
//     members (what callers can reach),
//   - the TypeScript declarations (line diff count only).
// dropin/stock: any difference fails the build. portal/yo: nothing may be
// added; the removed members must equal profiles/<profile>.removed.txt
// exactly (so a profile can never lose a binding silently).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [profile, pkg, cache] = process.argv.slice(2);
const HERE = dirname(fileURLToPath(import.meta.url));
const published = join(cache, 'published/package/pkg');

function wasmExports(dir) {
  const m = new WebAssembly.Module(readFileSync(join(dir, 'matrix_sdk_crypto_wasm_bg.wasm')));
  return WebAssembly.Module.exports(m).map((e) => `wasm:${e.name}:${e.kind}`);
}
let n = 0;
async function jsSurface(dir) {
  const mod = await import(pathToFileURL(join(dir, 'matrix_sdk_crypto_wasm_bg.js')).href + `?check=${++n}`);
  const out = [];
  // A member that is a loud stub (tools/metadce.mjs --stub-missing) is listed
  // as `stub:js:...`, so it counts as removed from the working API.
  const isStub = (f) => typeof f === 'function' && /__ixoGone|is not included in this build of @matrix-org/.test(Function.prototype.toString.call(f));
  const tag = (key, ...fns) => out.push((fns.some(isStub) ? 'stub:' : '') + key);
  for (const [name, v] of Object.entries(mod)) {
    if (name.startsWith('__wbg') || name.startsWith('__wbindgen')) continue; // glue internals (hashed names)
    tag(`js:${name}`, v);
    if (typeof v === 'function' && v.prototype) {
      for (const s of Object.getOwnPropertyNames(v)) if (!['length', 'name', 'prototype'].includes(s)) tag(`js:${name}.${s}`, v, v[s]);
      for (const p of Object.getOwnPropertyNames(v.prototype)) {
        if (p === 'constructor') continue;
        const d = Object.getOwnPropertyDescriptor(v.prototype, p);
        tag(`js:${name}#${p}`, v, d.value, d.get);
      }
      for (const p of Object.getOwnPropertySymbols(v.prototype)) tag(`js:${name}#${String(p)}`, v);
    } else if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) out.push(`js:${name}.${k}`);
    }
  }
  return out;
}
// Wasm exports the published glue never calls (e.g. a C symbol of the `ring`
// crate that leaks as an export) are not part of the API either.
const pubGlue = readFileSync(join(published, 'matrix_sdk_crypto_wasm_bg.js'), 'utf8');
const glueInternal = (s) => /^wasm:(__|wasm_bindgen_)/.test(s) || (s.startsWith('wasm:') && !pubGlue.includes(`wasm.${s.split(':')[1]}`));

const a = new Set([...wasmExports(published), ...(await jsSurface(published))]);
const b = new Set([...wasmExports(pkg), ...(await jsSurface(pkg))]);
const removed = [...a].filter((x) => !b.has(x)).sort();
const added = [...b].filter((x) => !a.has(x)).sort();
// Hashed glue-internal wasm exports (closures, destructors with hashes) may be
// renamed between builds; they are only called by the matching glue file.
const removedPublic = removed.filter((x) => !glueInternal(x));
const addedPublic = added.filter((x) => !glueInternal(x) && !x.startsWith('stub:'));
const stubbed = added.filter((x) => x.startsWith('stub:')).map((x) => x.slice(5));
// Members of a class that is itself a stub need no stub of their own: no
// instance of a stubbed class can exist (its constructor throws, the wasm
// never makes one).
const classOf = (x) => x.replace(/[#.].*$/, '');
const missingJs = removedPublic.filter((x) => x.startsWith('js:') && !stubbed.includes(x) && !stubbed.includes(classOf(x)));

const dts = (d) => readFileSync(join(d, 'matrix_sdk_crypto_wasm.d.ts'), 'utf8').split('\n');
const da = new Set(dts(published)), db = new Set(dts(pkg));
const dtsRemoved = [...da].filter((l) => !db.has(l)).length, dtsAdded = [...db].filter((l) => !da.has(l)).length;

writeFileSync(join(pkg, '..', 'api-diff.txt'), [
  `# ${profile} vs published 18.9.2`,
  `# public members: ${a.size} published, ${b.size} this build`,
  ...removedPublic.map((x) => `- ${x}`),
  ...stubbed.map((x) => `~ ${x} (loud stub)`),
  ...addedPublic.map((x) => `+ ${x}`),
  `# glue-internal wasm exports renamed/removed: ${removed.length - removedPublic.length}, added: ${added.length - addedPublic.length}`,
  `# d.ts lines only in published: ${dtsRemoved}, only in this build: ${dtsAdded}`,
].join('\n') + '\n');

let ok = true;
if (addedPublic.length) { ok = false; console.log(`check-exports: FAIL, ${addedPublic.length} members added: ${addedPublic.slice(0, 10).join(', ')}`); }
if (profile === 'dropin' || profile === 'stock' || profile === 'nox509') {
  if (removedPublic.length) { ok = false; console.log(`check-exports: FAIL, ${removedPublic.length} members missing: ${removedPublic.slice(0, 20).join(', ')}`); }
} else {
  // Profiles: every JS name must still exist (as a loud stub if removed), and
  // the set of stubs must equal the reviewed list in profiles/<profile>.removed.txt.
  if (missingJs.length) { ok = false; console.log(`check-exports: FAIL, ${missingJs.length} JS members missing without a stub: ${missingJs.slice(0, 20).join(', ')}`); }
  const allow = join(HERE, '..', 'profiles', `${profile}.removed.txt`);
  const got = [...stubbed].sort();
  writeFileSync(join(pkg, '..', 'stubbed.txt'), got.join('\n') + '\n');
  const want = existsSync(allow) ? readFileSync(allow, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).sort() : null;
  if (!want) { ok = false; console.log(`check-exports: FAIL, no ${allow}; this build's stubs are in out/.../stubbed.txt`); }
  else if (JSON.stringify(want) !== JSON.stringify(got)) {
    ok = false;
    const extra = got.filter((x) => !want.includes(x)), missing = want.filter((x) => !got.includes(x));
    console.log(`check-exports: FAIL, removed members differ from ${allow}: not listed ${extra.slice(0, 20).join(', ')}; listed but present ${missing.slice(0, 20).join(', ')}`);
  }
}
console.log(`check-exports: ${profile}: ${b.size} public members (published ${a.size}), removed ${removedPublic.length} (JS stubs ${stubbed.length}), added ${addedPublic.length}; glue-internal changes ${removed.length - removedPublic.length}/${added.length - addedPublic.length}; d.ts lines -${dtsRemoved} +${dtsAdded} -> ${ok ? 'OK' : 'FAIL'}`);
if (!ok) process.exit(1);
