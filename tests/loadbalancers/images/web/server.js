// Tiny backend for the trial: answers with its name and the Host it was asked for.
// Node built-ins only.
const http = require('node:http');
const name = process.env.WEB_NAME || 'web';
http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain', 'x-backend': name });
  res.end(`${name} host=${req.headers.host || ''} path=${req.url}\n`);
}).listen(8080, '0.0.0.0', () => console.log(`${name} listening on 8080`));
