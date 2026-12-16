// usage: node measure.mjs [--json out.json] <file>...  -> raw / gzip -9 / brotli 11 (sizes in bytes)
import { readFileSync, writeFileSync } from 'node:fs';
import zlib from 'node:zlib';
const args = process.argv.slice(2);
let json = null;
if (args[0] === '--json') { json = args[1]; args.splice(0, 2); }
export function sizes(b) {
  return {
    raw: b.length,
    gzip: zlib.gzipSync(b, { level: 9 }).length,
    brotli: zlib.brotliCompressSync(b, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length },
    }).length,
  };
}
const out = {};
for (const f of args) {
  const s = sizes(readFileSync(f));
  out[f.split('/').pop()] = s;
  console.log(`${f.split('/').slice(-2).join('/').padEnd(50)} raw ${String(s.raw).padStart(9)}  gz9 ${String(s.gzip).padStart(9)}  br11 ${String(s.brotli).padStart(9)}`);
}
if (json) writeFileSync(json, JSON.stringify(out, null, 2) + '\n');
