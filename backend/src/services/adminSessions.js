'use strict';

const { randomBytes } = require('node:crypto');

// Independent random handles, never cookie values. A revoked handle cannot
// be recreated by an older request saving its express-session at completion.
const prefix = 'summa:owner:v1:';
const ttl = 86400;
const valid = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);

function registry(client) {
  const local = new Map();
  function prune() {
    for (const [id, entry] of local) if (entry.expires <= Date.now()) local.delete(id);
  }
  async function remove(id) {
    if (!valid(id)) return false;
    return client ? Boolean(await client.del(prefix + id)) : local.delete(id);
  }
  async function read(id) {
    if (!valid(id)) return null;
    if (client) return JSON.parse(await client.get(prefix + id));
    prune();
    return local.get(id)?.value;
  }
  async function store(id, value, refresh) {
    if (client) return Boolean(await client.set(prefix + id, JSON.stringify(value),
      { EX: ttl, ...(refresh ? { XX: true } : { NX: true }) }));
    prune();
    if (refresh !== local.has(id)) return false;
    local.set(id, { value, expires: Date.now() + ttl * 1000 });
    return true;
  }
  async function register(req) {
    const id = randomBytes(16).toString('hex');
    const time = Date.now();
    const value = { stamp: req.session.accountStamp, started: time, last: time,
      ip: req.ip || '', host: req.hostname || '', device: (req.get?.('user-agent') || '').slice(0, 140) };
    if (!await store(id, value, false)) throw new Error('Registracija sesije nije uspjela.');
    req.session.ownerHandle = id;
  }
  async function active(session) {
    const id = session.ownerHandle;
    const value = await read(id);
    if (!value || value.stamp !== session.accountStamp) return false;
    if (Date.now() - value.last < 30000) return true;
    return store(id, { ...value, last: Date.now() }, true);
  }
  async function list(session) {
    const ids = new Set();
    if (client) {
      for await (const batch of client.scanIterator({ MATCH: prefix + '*', COUNT: 100 })) {
        for (const key of batch) ids.add(key.slice(prefix.length));
      }
    } else for (const id of local.keys()) ids.add(id);
    const rows = [];
    for (const id of ids) {
      const row = await read(id);
      if (row && row.stamp === session.accountStamp) {
        const { started, last, ip, host, device } = row;
        rows.push({ id, current: id === session.ownerHandle, started, last, ip, host, device });
      }
    }
    return rows.sort((a, b) => b.last - a.last);
  }
  return { register, active, list, remove };
}

const localRegistry = registry(null);
const forRequest = req => req.app?.locals?.ownerSessions || localRegistry;
module.exports = { registry, forRequest, valid };
