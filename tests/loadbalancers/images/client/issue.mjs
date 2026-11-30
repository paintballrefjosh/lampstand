// Phase 0 trial: issue a certificate from Pebble with acme-client, using HTTP-01 (answered by the
// HAProxy nodes themselves) or DNS-01 (TXT through the fake Cloudflare API).
//
// usage: node issue.mjs http01 <name> [<name> ...]   (one order, HTTP-01 for every name)
//        node issue.mjs dns01 <name> [<name> ...]    (one order, DNS-01; "*.zone" allowed)
//
// Environment (set by compose.yaml): DIRECTORY_URL, CF_URL, CF_TOKEN. Node API credentials are the
// trial's test userlist (see scripts/lib.sh). Output: /run/lbtrial/issued/<first name>.{pem,key}
import acme from 'acme-client';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Resolver } from 'node:dns/promises';

const [method, ...names] = process.argv.slice(2);
if (!['http01', 'dns01'].includes(method) || names.length === 0) {
  console.error('usage: node issue.mjs <http01|dns01> <name> [<name> ...]');
  process.exit(2);
}
const DIR = process.env.DIRECTORY_URL || 'https://pebble:14000/dir';
const CF = process.env.CF_URL || 'http://cloudflare:8787/client/v4';
const CF_TOKEN = process.env.CF_TOKEN || 'trial-cf-token';
const RUN = '/run/lbtrial';
const ACCOUNT_KEY = `${RUN}/account.key`;
const DNS_SERVER = process.env.TEST_DNS || '10.211.77.53:8053'; // challtestsrv (fixed address in compose.yaml)
// node name -> address (a Docker network address, not the virtual IP)
const NODES = [['lb1', process.env.LB1_ADDR || '10.211.77.11'], ['lb2', process.env.LB2_ADDR || '10.211.77.12']];
const API_USER = 'admin';
const API_PASS = 'trial-api-pass-2026';
const MAP = '/etc/haproxy/maps/acme.map';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---- Data Plane API (HTTPS, basic auth, certificate pinned in ca-bundle.pem) ----
async function api(node, method, path, body) {
  const res = await fetch(`https://${node}:5555/v3/services/haproxy${path}`, {
    method,
    headers: { authorization: 'Basic ' + Buffer.from(`${API_USER}:${API_PASS}`).toString('base64'),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text };
}
// map entries on every node: create or replace (POST 201, or 409 when present -> PUT)
async function mapSet(key, value) {
  for (const [node] of NODES) {
    let r = await api(node, 'POST', '/runtime/maps/acme.map/entries', { key, value });
    if (r.status === 409) r = await api(node, 'PUT', `/runtime/maps/acme.map/entries/${encodeURIComponent(key)}`, { key, value });
    if (r.status >= 300) throw new Error(`${node} map set ${r.status} ${r.text}`);
  }
}
async function mapDelete(key) {
  for (const [node] of NODES) {
    const r = await api(node, 'DELETE', `/runtime/maps/acme.map/entries/${encodeURIComponent(key)}`);
    if (r.status !== 204 && r.status !== 404) log(`warning: ${node} map delete ${r.status} ${r.text}`);
  }
}

// ---- fake Cloudflare ----
async function cf(method, path, body) {
  const res = await fetch(CF + path, {
    method,
    headers: { authorization: `Bearer ${CF_TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json();
  if (!j.success) throw new Error(`cloudflare ${method} ${path}: ${JSON.stringify(j.errors)}`);
  return j.result;
}
async function zoneFor(name) {
  const base = name.replace(/^\*\./, '').toLowerCase();
  const parts = base.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const cand = parts.slice(i).join('.');
    const found = await cf('GET', `/zones?name=${cand}`);
    if (found.length) return found[0];
  }
  throw new Error(`no zone for ${name}`);
}

const dnsResolver = new Resolver();
dnsResolver.setServers([DNS_SERVER]);
async function waitForTxt(host, value, tries = 20) {
  for (let i = 0; i < tries; i++) {
    try {
      const recs = (await dnsResolver.resolveTxt(host)).map((r) => r.join(''));
      if (recs.includes(value)) return true;
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// ---- main ----
const mkClient = async () => {
  mkdirSync(RUN, { recursive: true });
  let accountKey;
  if (existsSync(ACCOUNT_KEY)) accountKey = readFileSync(ACCOUNT_KEY);
  else { accountKey = await acme.crypto.createPrivateEcdsaKey(); writeFileSync(ACCOUNT_KEY, accountKey); }
  return new acme.Client({ directoryUrl: DIR, accountKey });
};

const client = await mkClient();
await client.createAccount({ termsOfServiceAgreed: true, contact: [] });
log('account ready at', DIR);

const [key, csr] = await acme.crypto.createCsr({ commonName: names[0], altNames: names });
const order = await client.createOrder({ identifiers: names.map((value) => ({ type: 'dns', value })) });
log('order created', names.join(' '));
const authzs = await client.getAuthorizations(order);
const cleanup = [];
try {
  for (const authz of authzs) {
    const domain = authz.identifier.value;
    const wanted = method === 'http01' ? 'http-01' : 'dns-01';
    const challenge = authz.challenges.find((c) => c.type === wanted);
    if (!challenge) throw new Error(`${domain}: no ${wanted} challenge offered (wildcards need dns01)`);
    const keyAuth = await client.getChallengeKeyAuthorization(challenge);
    if (method === 'http01') {
      const token = challenge.token;
      const cfZone = await zoneFor(domain);
      // point the name at the active node so Pebble's validation lands on it (test records only)
      const a = await cf('POST', `/zones/${cfZone.id}/dns_records`, { type: 'A', name: domain, content: NODES[0][1], ttl: 60 });
      cleanup.push(async () => cf('DELETE', `/zones/${cfZone.id}/dns_records/${a.id}`));
      await mapSet(token, keyAuth);
      cleanup.push(() => mapDelete(token));
      for (const [node, ip] of NODES) {
        const r = await fetch(`http://${ip}/.well-known/acme-challenge/${token}`, { headers: { host: domain } });
        const body = await r.text();
        if (body !== keyAuth) throw new Error(`${node} does not answer the challenge (${r.status}): ${body.slice(0, 80)}`);
        log(`${node} answers http-01 for ${domain}`);
      }
    } else {
      const zone = await zoneFor(domain);
      const base = domain.replace(/^\*\./, '');
      const host = `_acme-challenge.${base}`;
      // getChallengeKeyAuthorization already returns base64url(SHA-256(token.thumbprint)) for dns-01,
      // which is the TXT value itself (RFC 8555 section 8.4). Hashing it again was the first bug.
      const value = keyAuth;
      const rec = await cf('POST', `/zones/${zone.id}/dns_records`, { type: 'TXT', name: host, content: value, ttl: 60 });
      cleanup.push(() => cf('DELETE', `/zones/${zone.id}/dns_records/${rec.id}`));
      if (!(await waitForTxt(host, value))) throw new Error(`TXT ${host} not visible on ${DNS_SERVER}`);
      log(`TXT ${host} visible on the zone's name server`);
    }
    await client.completeChallenge(challenge);
    await client.waitForValidStatus(challenge);
    log(`${domain}: ${wanted} valid`);
  }
  await client.waitForValidStatus(order);
  const cert = await client.finalizeOrder(order, csr);
  const pem = await client.getCertificate(cert);
  mkdirSync(`${RUN}/issued`, { recursive: true });
  const base = names[0].replace(/^\*\./, 'wildcard.');
  writeFileSync(`${RUN}/issued/${base}.pem`, pem);
  writeFileSync(`${RUN}/issued/${base}.key`, key);
  log(`issued ${names.join(' ')} -> run/issued/${base}.pem (${pem.split('-----BEGIN CERTIFICATE-----').length - 1} certs in chain)`);
} finally {
  for (const fn of cleanup.reverse()) {
    try { await fn(); } catch (e) { log('cleanup failed:', e.message); }
  }
}
