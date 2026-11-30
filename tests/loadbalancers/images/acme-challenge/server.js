// The HTTP-01 answerer of the ACME harness (tests/loadbalancers/compose.acme.yaml). Stands in for one HAProxy node: port 80
// answers /.well-known/acme-challenge/<token> from a map; port 8080 is the test's management API (PUT/DELETE tokens/<token>,
// GET tokens). Node built-ins only. Entries are kept in memory.
'use strict';
const http = require('node:http');

const answers = new Map();
const PORT = Number(process.env.PORT || 80);
const MGMT = Number(process.env.MGMT_PORT || 8080);
const PREFIX = '/.well-known/acme-challenge/';

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  if (req.method !== 'GET' || !path.startsWith(PREFIX)) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('notfound');
  }
  const value = answers.get(path.slice(PREFIX.length));
  if (value === undefined) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('notfound');
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(value);
}).listen(PORT, '0.0.0.0', () => console.log(`challenge answers on ${PORT}`));

http.createServer(async (req, res) => {
  const path = (req.url || '/').split('?')[0];
  const m = path.match(/^\/tokens(?:\/([A-Za-z0-9_-]+))?$/);
  if (!m) {
    res.writeHead(404);
    return res.end();
  }
  const token = m[1];
  if (req.method === 'PUT' && token) {
    answers.set(token, await readBody(req));
    res.writeHead(204);
    return res.end();
  }
  if (req.method === 'DELETE' && token) {
    answers.delete(token);
    res.writeHead(204);
    return res.end();
  }
  if (req.method === 'GET' && !token) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify([...answers.keys()]));
  }
  res.writeHead(405);
  res.end();
}).listen(MGMT, '0.0.0.0', () => console.log(`challenge management on ${MGMT}`));
