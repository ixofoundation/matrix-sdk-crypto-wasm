// usage: node strip-file.mjs <in.wasm> <out.wasm>
// Drops the debug custom sections the apps drop before serving (name,
// producers, DWARF, source map), with Yo's checked stripper, and proves the
// result has the same code, imports and exports.
import { readFileSync, writeFileSync } from 'node:fs';
import { checkStripped, stripWasm } from './wasm-strip.mjs';
const [src, dst] = process.argv.slice(2);
const original = new Uint8Array(readFileSync(src));
const { bytes, dropped, kept } = stripWasm(original);
checkStripped(original, bytes);
writeFileSync(dst, bytes);
console.log(`strip: ${src.split('/').pop()} -> ${dst.split('/').pop()}: dropped ${dropped.map((d) => `${d.name} (${d.size} B)`).join(', ') || 'nothing'}; kept ${kept.map((k) => k.name).join(', ') || 'none'}`);
