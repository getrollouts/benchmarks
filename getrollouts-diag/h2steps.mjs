// Per-request timing for one burst over one HTTP/2 connection, clock started before the
// connection exists (as in the TTI benchmark). For every sandbox it records when the create
// and the command were sent and answered, so steps in the TTI distribution can be assigned
// to a phase and a direction.
// Usage: E2B_API_KEY=... node h2steps.mjs <N> <label> [host]
import http2 from 'node:http2';
import dns from 'node:dns';
import { performance } from 'node:perf_hooks';

const N = Number(process.argv[2] || 100);
const LABEL = process.argv[3] || 'steps';
const HOST = process.argv[4] || 'api.getrollouts.dev';
const KEY = process.env.E2B_API_KEY;
if (!KEY) { console.error('E2B_API_KEY missing'); process.exit(2); }

const t0 = performance.now();
const ms = () => performance.now() - t0;
let dnsMs = null, connectMs = null;
const lookup = (host, opts, cb) => { const t = ms(); dns.lookup(host, opts, (...r) => { dnsMs = ms() - t; cb(...r); }); };
const session = http2.connect(`https://${HOST}`, { lookup });
const ready = new Promise((res, rej) => { session.once('connect', () => { connectMs = ms(); res(); }); session.once('error', rej); });

// Each request: when its HEADERS went out (stream ready), when the response headers came, when the body ended.
const call = (method, path, body) => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : undefined;
  // the session is connected when this runs, so the HEADERS frame goes out right away
  const rec = { queued: ms() }; rec.sent = rec.queued;
  const req = session.request({ ':method': method, ':path': path, 'x-api-key': KEY,
    ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) });
  req.on('ready', () => { rec.sent = ms(); });
  let status = 0; const chunks = [];
  req.on('response', h => { rec.headers = ms(); status = h[':status']; });
  req.on('data', c => chunks.push(c));
  req.on('end', () => { rec.done = ms(); let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch {} resolve({ status, json, rec, bytes: Buffer.concat(chunks).length }); });
  req.on('error', reject);
  if (data) req.end(data); else req.end();
});

async function one() {
  await ready;
  const c = await call('POST', '/sandboxes', { templateID: 'base', timeout: 300 });
  if (c.status !== 201 && c.status !== 200) return { ok: false };
  const id = c.json.sandboxID;
  const r = await call('POST', `/sandboxes/${id}/commands`, { cmd: 'node -v', timeout: 30 });
  call('DELETE', `/sandboxes/${id}`).catch(() => {});
  return { ok: r.status === 200, create: c.rec, cmd: r.rec, createBytes: c.bytes, cmdBytes: r.bytes };
}

const res = await Promise.all(Array.from({ length: N }, one));
await new Promise(r => setTimeout(r, 1500));
session.close();

const ok = res.filter(x => x.ok);
const q = (v, p) => { v = [...v].sort((a, b) => a - b); return Math.round(v[Math.min(v.length - 1, Math.round(p * (v.length - 1)))]); };
const st = v => ({ min: q(v, 0), med: q(v, .5), p95: q(v, .95), max: q(v, 1) });
// Steps: sorted values split where the gap to the next one is over 40 ms
const steps = v => { v = [...v].sort((a, b) => a - b); const g = []; for (const x of v) { if (g.length && x - g[g.length - 1].hi < 40) { g[g.length - 1].hi = x; g[g.length - 1].n++; } else g.push({ lo: x, hi: x, n: 1 }); } return g.map(s => `${Math.round(s.lo)}-${Math.round(s.hi)}:${s.n}`).join(' '); };
const pick = f => ok.map(f);
const out = {
  label: LABEL, n: N, ok: ok.length, dns_ms: dnsMs && Math.round(dnsMs), connect_ms: connectMs && Math.round(connectMs),
  create_sent: st(pick(x => x.create.sent)), create_wait: st(pick(x => x.create.headers - x.create.sent)), create_done: st(pick(x => x.create.done)),
  cmd_sent: st(pick(x => x.cmd.sent)), cmd_wait: st(pick(x => x.cmd.headers - x.cmd.sent)), cmd_done: st(pick(x => x.cmd.done)),
  bytes: { create: q(pick(x => x.createBytes), .5), cmd: q(pick(x => x.cmdBytes), .5) },
  steps_create_done: steps(pick(x => x.create.done)),
  steps_cmd_wait: steps(pick(x => x.cmd.headers - x.cmd.sent)),
  steps_tti: steps(pick(x => x.cmd.done)),
};
console.log(JSON.stringify(out));
