// Loads a wasm-bindgen `pkg/` folder (glue + wasm) in Node without the
// package's loaders, so two builds can live in one process.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
let n = 0;
export async function loadPkg(pkgDir, wasmFile = pkgDir + '/matrix_sdk_crypto_wasm_bg.wasm') {
  const S = await import(pathToFileURL(pkgDir + '/matrix_sdk_crypto_wasm_bg.js').href + `?instance=${++n}`) // a fresh module per load;
  const { instance } = await WebAssembly.instantiate(readFileSync(wasmFile), { './matrix_sdk_crypto_wasm_bg.js': S });
  S.__wbg_set_wasm(instance.exports);
  instance.exports.__wbindgen_start();
  return S;
}
