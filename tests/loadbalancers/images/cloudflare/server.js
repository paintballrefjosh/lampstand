// Fake Cloudflare API for the load balancer trial. Node built-ins only, no dependencies.
//
// Implements the subset Lampstand will use, with Cloudflare's response envelope:
//   GET    /client/v4/user/tokens/verify
//   GET    /client/v4/zones?name=<zone>
//   GET    /client/v4/zones/:id
//   GET    /client/v4/zones/:id/dns_records?type=&name=
//   POST   /client/v4/zones/:id/dns_records
//   GET    /client/v4/zones/:id/dns_records/:rid
//   PUT    /client/v4/zones/:id/dns_records/:rid
//   DELETE /client/v4/zones/:id/dns_records/:rid
//
// Every record is also written into the test DNS server (pebble-challtestsrv management API) so
// that Pebble, and anything else that asks that DNS server, sees it. TXT and A are supported; other
// types are stored and answered but not served by DNS. Auth: "Authorization: Bearer $CF_TOKEN".
// Records are kept in memory: a restart empties them (by design, the trial starts clean).
'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const TOKEN = process.env.CF_TOKEN || 'trial-cf-token';
const ZONE_NAME = (process.env.CF_ZONE_NAME || 'lbtrial.test').toLowerCase();
const ZONE_ID = crypto.createHash('md5').update(ZONE_NAME).digest('hex');
const CHALL = (process.env.CHALL_MGMT || 'http://challtestsrv:8055').replace(/\/$/, '');
const PORT = Number(process.env.PORT || 8787);

const zones = new Map([[ZONE_ID, { id: ZONE_ID, name: ZONE_NAME, status: 'active', paused: false, type: 'full' }]]);
const records = new Map(); // id -> record
let seq = 0;
const now = () => new Date().toISOString();

function envelope(result, extra = {}) {
  return { success: true, errors: [], messages: [], result, ...extra };
}
function fail(res, status, code, message) {
  send(res, status, { success: false, errors: [{ code, message }], messages: [], result: null });
}
function send(res, status, body) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}
function listPage(res, items, url) {
  const per = Math.min(Number(url.searchParams.get('per_page') || 100), 5000);
  const page = Math.max(Number(url.searchParams.get('page') || 1), 1);
  const slice = items.slice((page - 1) * per, page * per);
  send(res, 200, envelope(slice, {
    result_info: { page, per_page: per, count: slice.length, total_count: items.length,
      total_pages: Math.max(1, Math.ceil(items.length / per)) },
  }));
}

// Mirror the record set for one name into the test DNS server. challtestsrv APPENDS values on
// set-txt / add-a (verified: two set-txt calls give two TXT records), so the name is cleared first
// and every current value is written again.
async function syncChall(name) {
  const mine = [...records.values()].filter((r) => r.name === name);
  const host = name + '.';
  const post = (path, body) => fetch(CHALL + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then((r) => { if (!r.ok) throw new Error(`challtestsrv ${path} -> ${r.status}`); });
  await post('/clear-txt', { host });
  for (const r of mine.filter((x) => x.type === 'TXT')) await post('/set-txt', { host, value: r.content });
  await post('/clear-a', { host });
  const addrs = mine.filter((x) => x.type === 'A').map((x) => x.content);
  if (addrs.length) await post('/add-a', { host, addresses: addrs });
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { __invalid: true }; }
}

function normaliseName(name) {
  const n = String(name || '').trim().toLowerCase().replace(/\.$/, '');
  return n === ZONE_NAME || n.endsWith('.' + ZONE_NAME) ? n : null;
}

function validateRecord(b) {
  const types = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'CAA', 'SRV'];
  if (!types.includes(b.type)) return 'Invalid type';
  const name = normaliseName(b.name);
  if (!name) return 'Record name must be in the zone';
  if (typeof b.content !== 'string' || !b.content) return 'content is required';
  if (b.type === 'A' && !/^(\d{1,3}\.){3}\d{1,3}$/.test(b.content)) return 'Invalid IPv4 address';
  if (b.type === 'TXT' && b.content.length > 2048) return 'TXT content too long';
  return null;
}

function toCf(r) {
  return { id: r.id, zone_id: ZONE_ID, zone_name: ZONE_NAME, name: r.name, type: r.type,
    content: r.content, proxiable: false, proxied: false, ttl: r.ttl, locked: false,
    meta: { auto_added: false, managed_by_apps: false, managed_by_argo_tunnel: false },
    comment: r.comment || null, tags: [], created_on: r.created_on, modified_on: r.modified_on };
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    return fail(res, 403, 10000, 'Authentication error');
  }
  const p = url.pathname.replace(/\/+$/, '');
  if (req.method === 'GET' && p === '/client/v4/user/tokens/verify') {
    return send(res, 200, envelope({ id: 'trial-token', status: 'active', not_before: null, expires_on: null }));
  }
  if (req.method === 'GET' && p === '/client/v4/zones') {
    const name = url.searchParams.get('name');
    const list = [...zones.values()].filter((z) => !name || z.name === name.toLowerCase());
    return listPage(res, list, url);
  }
  const m = p.match(/^\/client\/v4\/zones\/([^/]+)(?:\/dns_records(?:\/([^/]+))?)?$/);
  if (!m) return fail(res, 404, 7003, 'Could not route to /client/v4' + p + ', perhaps your object identifier is invalid?');
  const [, zid, rid] = m;
  const zone = zones.get(zid);
  if (!zone) return fail(res, 404, 1001, 'Zone not found');
  const isRecords = p.includes('/dns_records');
  if (!isRecords) {
    if (req.method !== 'GET') return fail(res, 405, 7000, 'Method not allowed');
    return send(res, 200, envelope(zone));
  }
  if (!rid) {
    if (req.method === 'GET') {
      let list = [...records.values()].filter((r) => r.zone_id === zid);
      const type = url.searchParams.get('type');
      const name = url.searchParams.get('name');
      if (type) list = list.filter((r) => r.type === type);
      if (name) list = list.filter((r) => r.name === name.toLowerCase().replace(/\.$/, ''));
      return listPage(res, list.map(toCf), url);
    }
    if (req.method === 'POST') {
      const b = await readBody(req);
      if (b.__invalid) return fail(res, 400, 6003, 'Invalid request headers');
      const err = validateRecord(b);
      if (err) return fail(res, 400, 9007, err);
      const id = crypto.randomBytes(16).toString('hex');
      const r = { id, zone_id: zid, name: normaliseName(b.name), type: b.type, content: b.content,
        ttl: b.ttl || 1, comment: b.comment, created_on: now(), modified_on: now() };
      records.set(id, r);
      await syncChall(r.name);
      return send(res, 200, envelope(toCf(r)));
    }
  } else {
    const r = records.get(rid);
    if (!r || r.zone_id !== zid) return fail(res, 404, 81044, 'Record does not exist.');
    if (req.method === 'GET') return send(res, 200, envelope(toCf(r)));
    if (req.method === 'PUT') {
      const b = await readBody(req);
      if (b.__invalid) return fail(res, 400, 6003, 'Invalid request headers');
      const merged = { ...r, ...b };
      const err = validateRecord(merged);
      if (err) return fail(res, 400, 9007, err);
      const old = r.name;
      Object.assign(r, { name: normaliseName(merged.name), type: merged.type, content: merged.content,
        ttl: merged.ttl || 1, comment: merged.comment, modified_on: now() });
      await syncChall(r.name);
      if (old !== r.name) await syncChall(old);
      return send(res, 200, envelope(toCf(r)));
    }
    if (req.method === 'DELETE') {
      records.delete(rid);
      await syncChall(r.name);
      return send(res, 200, envelope({ id: rid }));
    }
  }
  return fail(res, 405, 7000, 'Method not allowed');
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    fail(res, 500, 10001, 'Internal error: ' + e.message);
  });
}).listen(PORT, '0.0.0.0', () => console.log(`fake cloudflare for ${ZONE_NAME} on ${PORT}`));
