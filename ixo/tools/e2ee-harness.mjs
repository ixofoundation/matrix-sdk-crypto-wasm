// Two-or-more-device end-to-end encryption harness for the crypto wasm
// bindings, with an in-memory fake homeserver. Runs in Node and in a browser.
// Every machine is given its own bindings namespace `S`, so one machine can
// run the published wasm and another the IXO build in the same process: only
// JSON strings cross between them, exactly as over a real homeserver.
//
// Used by tools/sanity.mjs (Node, at build time) and bench/ (Chromium).

export class FakeServer {
  constructor() {
    this.deviceKeys = new Map(); // userId -> Map(deviceId -> device_keys)
    this.otks = new Map(); // `${user}|${device}` -> Map(keyId -> key)
    this.fallback = new Map(); // `${user}|${device}` -> Map(keyId -> key)
    this.crossSigning = new Map(); // userId -> { master_key, self_signing_key, user_signing_key }
    this.inbox = new Map(); // `${user}|${device}` -> events[]
    this.changed = new Set(); // users whose devices changed since the last sync
  }

  key(u, d) {
    return `${u}|${d}`;
  }

  /** Handles one outgoing request of machine (userId, deviceId); returns the response JSON string. */
  handle(S, userId, deviceId, req) {
    const T = S.RequestType;
    const body = req.body !== undefined ? JSON.parse(req.body) : undefined;
    const k = this.key(userId, deviceId);
    switch (req.type) {
      case T.KeysUpload: {
        if (body.device_keys) {
          if (!this.deviceKeys.has(userId)) this.deviceKeys.set(userId, new Map());
          this.deviceKeys.get(userId).set(deviceId, body.device_keys);
          this.changed.add(userId);
        }
        if (!this.otks.has(k)) this.otks.set(k, new Map());
        for (const [id, v] of Object.entries(body.one_time_keys || {})) this.otks.get(k).set(id, v);
        if (body.fallback_keys) this.fallback.set(k, new Map(Object.entries(body.fallback_keys)));
        return JSON.stringify({ one_time_key_counts: { signed_curve25519: this.otks.get(k).size } });
      }
      case T.KeysQuery: {
        const out = { device_keys: {}, failures: {}, master_keys: {}, self_signing_keys: {}, user_signing_keys: {} };
        for (const u of Object.keys(body.device_keys)) {
          out.device_keys[u] = Object.fromEntries(this.deviceKeys.get(u) || []);
          const cs = this.crossSigning.get(u);
          if (cs) {
            out.master_keys[u] = cs.master_key;
            out.self_signing_keys[u] = cs.self_signing_key;
            if (u === userId && cs.user_signing_key) out.user_signing_keys[u] = cs.user_signing_key;
          }
        }
        return JSON.stringify(out);
      }
      case T.KeysClaim: {
        const out = { one_time_keys: {}, failures: {} };
        for (const [u, devs] of Object.entries(body.one_time_keys)) {
          for (const d of Object.keys(devs)) {
            const pool = this.otks.get(this.key(u, d));
            let entry = pool && pool.size ? pool.entries().next().value : undefined;
            if (entry) pool.delete(entry[0]);
            else {
              const fb = this.fallback.get(this.key(u, d));
              entry = fb && fb.size ? fb.entries().next().value : undefined;
            }
            if (entry) ((out.one_time_keys[u] ||= {})[d] = { [entry[0]]: entry[1] });
          }
        }
        return JSON.stringify(out);
      }
      case T.ToDevice: {
        for (const [u, devs] of Object.entries(body.messages)) {
          const targets = Object.keys(devs).includes('*') ? [...(this.deviceKeys.get(u) || new Map()).keys()] : Object.keys(devs);
          for (const d of targets) {
            const content = devs[d] ?? devs['*'];
            const ik = this.key(u, d);
            if (!this.inbox.has(ik)) this.inbox.set(ik, []);
            this.inbox.get(ik).push({ sender: userId, type: req.event_type, content });
          }
        }
        return '{}';
      }
      case T.SignatureUpload:
        return JSON.stringify({ failures: {} });
      default:
        throw new Error(`fake server: unhandled request type ${req.type}`);
    }
  }

  uploadSigningKeys(userId, body) {
    this.crossSigning.set(userId, body);
    this.changed.add(userId);
  }

  takeInbox(userId, deviceId) {
    const k = this.key(userId, deviceId);
    const events = this.inbox.get(k) || [];
    this.inbox.set(k, []);
    return events;
  }
}

/** A device: a machine plus the bindings namespace it runs on. */
export class Device {
  constructor(S, server, userId, deviceId, machine) {
    Object.assign(this, { S, server, userId, deviceId, machine });
  }

  static async create(S, server, userId, deviceId, store) {
    let machine;
    if (store?.handle) machine = await S.OlmMachine.initFromStore(new S.UserId(userId), new S.DeviceId(deviceId), store.handle);
    else machine = await S.OlmMachine.initialize(new S.UserId(userId), new S.DeviceId(deviceId), store?.name, store?.passphrase);
    const dev = new Device(S, server, userId, deviceId, machine);
    await dev.flush();
    return dev;
  }

  /** Sends every outgoing request to the fake server until there are none left. */
  async flush(max = 10) {
    for (let i = 0; i < max; i++) {
      const reqs = await this.machine.outgoingRequests();
      if (!reqs.length) return;
      for (const r of reqs) {
        const resp = this.server.handle(this.S, this.userId, this.deviceId, r);
        await this.machine.markRequestAsSent(r.id, r.type, resp);
      }
    }
  }

  /** One /sync: to-device events from the inbox, device list changes, key counts. */
  async sync() {
    const S = this.S;
    const events = this.server.takeInbox(this.userId, this.deviceId);
    const changed = [...this.server.changed].map((u) => new S.UserId(u));
    const otk = this.server.otks.get(this.server.key(this.userId, this.deviceId));
    const counts = new Map([['signed_curve25519', otk ? otk.size : 0]]);
    const processed = await this.machine.receiveSyncChanges(
      JSON.stringify(events),
      new S.DeviceLists(changed, []),
      counts,
      new Set(),
      new S.DecryptionSettings(S.TrustRequirement.Untrusted),
    );
    await this.flush();
    return processed;
  }

  /** Shares the room key of `roomId` with every device of `users` (Olm session set-up included). */
  async shareRoomKey(roomId, users, configure) {
    const S = this.S;
    // Arrays of UserId are moved into the wasm (consumed): fresh ones per call.
    const ids = () => users.map((u) => new S.UserId(u));
    await this.machine.updateTrackedUsers(ids());
    await this.flush();
    const claim = await this.machine.getMissingSessions(ids());
    if (claim) await this.machine.markRequestAsSent(claim.id, claim.type, this.server.handle(S, this.userId, this.deviceId, claim));
    const settings = new S.EncryptionSettings();
    if (configure) configure(settings);
    const reqs = await this.machine.shareRoomKey(new S.RoomId(roomId), ids(), settings);
    for (const r of reqs) await this.machine.markRequestAsSent(r.id, r.type, this.server.handle(S, this.userId, this.deviceId, r));
    return reqs.length;
  }

  /** Encrypts a text message; returns the m.room.encrypted event as the server would deliver it. */
  async encrypt(roomId, text, n = 0) {
    const ct = await this.machine.encryptRoomEvent(new this.S.RoomId(roomId), 'm.room.message', JSON.stringify({ msgtype: 'm.text', body: text }));
    return {
      type: 'm.room.encrypted',
      content: JSON.parse(ct),
      sender: this.userId,
      event_id: `$${this.deviceId}-${n}-${Math.random().toString(36).slice(2)}`,
      origin_server_ts: Date.now(),
      room_id: roomId,
    };
  }

  /** Decrypts an m.room.encrypted event; returns the clear body text. */
  async decrypt(roomId, event) {
    const S = this.S;
    const res = await this.machine.decryptRoomEvent(JSON.stringify(event), new S.RoomId(roomId), new S.DecryptionSettings(S.TrustRequirement.Untrusted));
    return JSON.parse(res.event).content.body;
  }
}

/**
 * Alice (on SA) and Bob (on SB) exchange Megolm messages both ways.
 * Returns what was checked. Throws on any mismatch.
 */
export async function exchange(SA, SB, { roomId = '!room:example.org', messages = 3 } = {}) {
  const server = new FakeServer();
  const alice = await Device.create(SA, server, '@alice:example.org', 'ALICEDEV');
  const bob = await Device.create(SB, server, '@bob:example.org', 'BOBDEV');
  await alice.sync();
  await bob.sync();
  const checks = [];
  for (const [from, to, label] of [[alice, bob, 'alice->bob'], [bob, alice, 'bob->alice']]) {
    await from.shareRoomKey(roomId, [to.userId]);
    await to.sync();
    for (let i = 0; i < messages; i++) {
      const text = `${label} #${i} ${'x'.repeat(i * 7)}`;
      const ev = await from.encrypt(roomId, text, i);
      const got = await to.decrypt(roomId, ev);
      if (got !== text) throw new Error(`${label}: decrypted "${got}", expected "${text}"`);
    }
    checks.push(`${label}: ${messages} megolm messages decrypted`);
  }
  return { checks, alice, bob, server };
}
