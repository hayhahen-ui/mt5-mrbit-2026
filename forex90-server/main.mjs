import { createServer } from 'node:http';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, createScanner, intervalMs } from './scanner.mjs';

// Preload only the dedicated public bundle. Never translate request paths to files.
function publicFiles(dir) {
  const files = new Map();
  if (!dir) return files;
  const assets = join(dir, 'assets');
  if (!lstatSync(dir).isDirectory() || !lstatSync(assets).isDirectory()) throw Error('Invalid static directory');
  function add(route, file, mime) {
    if (!lstatSync(file).isFile()) throw Error('Expected a regular file');
    files.set(route,{ body:readFileSync(file,'utf8'), mime });
  }
  add('/', join(dir,'index.html'), 'text/html');
  if (!files.get('/').body.includes('<meta name="forex90-view" content="readonly">'))
    throw Error('Expected read-only dashboard');
  for (const name of readdirSync(assets)) {
    if (/^[a-zA-Z0-9_-]+\.(?:m?js|css)$/.test(name))
      add('/assets/'+name,join(assets,name),name.endsWith('.css') ? 'text/css' : 'text/javascript');
  }
  return files;
}

const { port, webDir } = config(process.env);
const files = publicFiles(webDir);
const scanner = createScanner(process.env);
const server = createServer((req,res) => {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  function send(status,value,mime='application/json') {
    res.writeHead(status,{ 'Content-Type':mime+'; charset=utf-8' });
    res.end(mime === 'application/json' ? JSON.stringify(value) : value);
  }
  if (!['GET','HEAD'].includes(req.method)) {
    res.setHeader('Allow','GET, HEAD');
    return send(405,{ error:'method' });
  }
  const file = files.get(req.url);
  if (file) return send(200,file.body,file.mime);
  if (!['/api/forex90/snapshot','/healthz'].includes(req.url)) return send(404,{ error:'not found' });
  const s = scanner.snapshot();
  if (!s) return send(503,{ error:'starting' });
  if (req.url === '/healthz') {
    const ok = !s.reasons.includes('SNAPSHOT_STALE') && !s.reasons.includes('SCAN_ERROR');
    return send(ok ? 200 : 503,{ ok, ready:false, quoteCount:s.quotes.length, status:s.status, mode:s.mode, sequence:s.sequence,
      generatedAt:s.generatedAt, instanceId:s.instanceId });
  }
  return send(200,s);
});

let stopping = false, timer;
async function run() {
  const s = await scanner.cycle();
  // One bounded record per cycle, never provider payloads, prices, credentials or exception text.
  console.log(JSON.stringify({
    event:'forex90.cycle', instanceId:s.instanceId, sequence:s.sequence, generatedAt:s.generatedAt,
    mode:s.mode, status:s.status, quoteCount:s.quotes.length, signalCount:s.signals.length,
    reasons:s.reasons,
    symbols:s.trace.map(({ symbol, reasons, samples }) => {
      const q = s.quotes.find(row => row.symbol === symbol);
      return { symbol, samples, sourceAt:q?.sourceAt ?? null, receivedAt:q?.receivedAt ?? null,
        reasons:reasons.filter(reason => !s.reasons.includes(reason)) };
    }),
  }));
  if (!stopping) timer = setTimeout(run,intervalMs);
}
function stop() {
  stopping = true;
  clearTimeout(timer);
  server.close();
}
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
// Bind before polling: a second process on this port may not consume a provider request.
server.listen(port,process.env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1', run);
