// Prototype of a connection-reusing getrollouts client, for measurement only.
// Flow per sandbox, like the TTI benchmark: create, then run `node -v`, then kill (not timed).
// Difference to the E2B SDK path: one HTTP/2 connection to the API for everything
// (create and command via the REST endpoint), no per-sandbox hostname, no extra TLS handshakes.
//
// COUNT_CONNECT=1 starts every sandbox's clock before the connection exists, like the TTI
// benchmark does (it builds the provider inside each task, right before timing starts): all
// sandboxes then wait for the one DNS lookup, TCP and TLS handshake.
//
// Usage: E2B_API_KEY=... [COUNT_CONNECT=1] node h2burst.mjs <concurrency> [label] [host]
import http2 from 'node:http2';
import dns from 'node:dns';
import { performance } from 'node:perf_hooks';

const N = Number(process.argv[2] || 100);
const LABEL = process.argv[3] || `h2burst${N}`;
const HOST = process.argv[4] || process.env.GETROLLOUTS_API_HOST || 'api.getrollouts.dev';
const KEY = process.env.E2B_API_KEY;
const COUNT_CONNECT = process.env.COUNT_CONNECT === '1';
if (!KEY) { console.error('E2B_API_KEY missing'); process.exit(2); }

let session;
let dnsMs = null;
// DNS lookup timed on its own (same resolver path as a normal connect)
const lookup = (host, opts, cb) => {
  const t = performance.now();
  dns.lookup(host, opts, (...r) => { dnsMs = performance.now() - t; cb(...r); });
};
const connect = () => new Promise((resolve, reject) => {
  const t0 = performance.now();
  session = http2.connect(`https://${HOST}`, { lookup });
  session.once('connect', () => resolve(performance.now() - t0));
  session.once('error', reject);
});

const call = (method, path, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : undefined;
  const req = session.request({
    ':method': method, ':path': path, 'x-api-key': KEY,
    ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
  });
  let status = 0; const chunks = [];
  req.on('response', h => { status = h[':status']; });
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const text = Buffer.concat(chunks).toString();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* keep text */ }
    resolve({ status, json, text });
  });
  req.on('error', reject);
  req.setTimeout(120_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
  if (data) req.end(data); else req.end();
});

async function one(start, ready) {
  const a = start ?? performance.now();
  try {
    await ready;
    const c = await call('POST', '/sandboxes', { templateID: 'base', timeout: 300 });
    if (c.status !== 201 && c.status !== 200) return { ok: false, err: `create ${c.status} ${c.text.slice(0, 120)}` };
    const id = c.json.sandboxID;
    const b = performance.now();
    const r = await call('POST', `/sandboxes/${id}/commands`, { cmd: 'node -v', timeout: 30 });
    const d = performance.now();
    call('DELETE', `/sandboxes/${id}`).catch(() => {});
    const ok = r.status === 200 && r.json && r.json.exitCode === 0 && /^v\d+/.test((r.json.stdout || '').trim());
    return { ok, err: ok ? undefined : `cmd ${r.status} ${r.text.slice(0, 120)}`, tti: (d - a) / 1000, create: (b - a) / 1000, cmd: (d - b) / 1000 };
  } catch (e) {
    return { ok: false, err: String(e && e.message || e).slice(0, 120) };
  }
}

const q = (v, p) => { v = [...v].sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.round(p * (v.length - 1)))] : null; };
const r3 = x => x == null ? null : Math.round(x * 1000) / 1000;
const s = x => Math.max(0, 100 * (1 - x / 10));

let connectMs, res;
const t0 = performance.now();
if (COUNT_CONNECT) {
  const ready = connect();
  res = await Promise.all(Array.from({ length: N }, () => one(t0, ready)));
  connectMs = await ready;
} else {
  connectMs = await connect();
  res = await Promise.all(Array.from({ length: N }, () => one()));
}
const wall = (performance.now() - t0) / 1000;
await new Promise(r => setTimeout(r, 1500)); // let the DELETEs go out
session.close();

const ok = res.filter(x => x.ok);
const pick = k => ok.map(x => x[k]);
const stat = k => ({ med: r3(q(pick(k), .5)), p95: r3(q(pick(k), .95)), p99: r3(q(pick(k), .99)), min: r3(Math.min(...pick(k))) });
const tti = stat('tti');
const rate = ok.length / N;
const score = ok.length ? Math.round((0.6 * s(tti.med) + 0.25 * s(tti.p95) + 0.15 * s(tti.p99)) * rate * 10) / 10 : 0;
const errors = {};
for (const x of res) if (!x.ok) errors[x.err] = (errors[x.err] || 0) + 1;
console.log(JSON.stringify({ label: LABEL, n: N, ok: ok.length, connect_counted: COUNT_CONNECT, connect_s: r3(connectMs / 1000), dns_s: dnsMs == null ? null : r3(dnsMs / 1000), wall_s: r3(wall),
  tti, create: stat('create'), cmd: stat('cmd'), score_same_formula: score, errors }));
