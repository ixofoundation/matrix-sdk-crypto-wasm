// usage: node sanity.mjs <pkg-dir> [<published-pkg-dir>]
// Node smoke test of a build: OlmMachine set-up, outgoing requests,
// cross-signing bootstrap, and a two-device Olm + Megolm exchange both ways.
// With a published pkg dir: the same exchange between the published wasm and
// this build, in both directions.
import { exchange } from './e2ee-harness.mjs';
import { loadPkg } from './load-node.mjs';
const [pkg, published] = process.argv.slice(2);
const S = await loadPkg(pkg);
const m = await S.OlmMachine.initialize(new S.UserId('@alice:example.org'), new S.DeviceId('DEVICEID'));
const reqs = await m.outgoingRequests();
const boot = await m.bootstrapCrossSigning(true);
const status = await m.crossSigningStatus();
if (!status.hasMaster || !status.hasSelfSigning || !status.hasUserSigning) throw new Error('cross-signing bootstrap incomplete');
console.log(`sanity: ${S.getVersions().matrix_sdk_crypto} vodozemac ${S.getVersions().vodozemac}; outgoingRequests ${reqs.map((r) => r.constructor.name).join('+')}; bootstrapCrossSigning ok (${boot.constructor.name})`);
for (const c of (await exchange(S, S)).checks) console.log('sanity: same build, ' + c);
if (published) {
  const P = await loadPkg(published);
  for (const c of (await exchange(P, S)).checks) console.log('sanity: published=alice, this build=bob, ' + c);
  for (const c of (await exchange(S, P)).checks) console.log('sanity: this build=alice, published=bob, ' + c);
}
