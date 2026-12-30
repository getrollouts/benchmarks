/**
 * getrollouts network/latency diagnosis (one-off, not a benchmark).
 *
 * Uses exactly the compute object the stealth suites use (providers.ts), so the
 * same adapter, HTTP/2 session and options apply. Prints one JSON line per step
 * with its wall time in ms, to separate round trip, first-request cost and
 * server time as seen from a GitHub runner.
 */
import { providers } from '../sandbox/providers.js';

const p = providers.find((x) => x.name === 'getrollouts');
if (!p) throw new Error('getrollouts provider not found');
const compute = p.createCompute() as any;
const domain = process.env.GETROLLOUTS_DOMAIN?.trim() || 'getrollouts.dev';

const rows: Record<string, unknown>[] = [];
async function step<T>(name: string, fn: () => Promise<T>, extra: Record<string, unknown> = {}): Promise<T> {
  const t0 = performance.now();
  try {
    const out = await fn();
    rows.push({ step: name, ms: Math.round(performance.now() - t0), ...extra });
    console.log(JSON.stringify(rows[rows.length - 1]));
    return out;
  } catch (err) {
    rows.push({ step: name, ms: Math.round(performance.now() - t0), error: String(err).slice(0, 200), ...extra });
    console.log(JSON.stringify(rows[rows.length - 1]));
    throw err;
  }
}

async function main() {
  // Round trip without the adapter: plain fetch, first call pays DNS + TCP + TLS.
  for (let i = 1; i <= 5; i++) {
    await step('fetch-health', () => fetch(`https://api.${domain}/health`).then((r) => r.text()), { n: i });
  }
  const opts = { ...(p.sandboxOptions ?? {}), timeout: 900_000 };
  const boxes: any[] = [];
  for (let i = 1; i <= 3; i++) {
    const s = await step('create', () => compute.sandbox.create(opts), { n: i });
    boxes.push(s);
    await step('exec', () => s.runCommand('echo ok'), { n: i });
    await step('exec', () => s.runCommand('echo ok'), { n: i, again: true });
  }
  const src = boxes[0];
  await src.runCommand('mkdir -p /home/user/m && echo ok > /home/user/m/marker');
  const snap = await step('snapshot-create', () => compute.snapshot.create(src.sandboxId, { name: `diag-${Date.now()}` }));
  await step('destroy', () => src.destroy(), { n: 1 });
  const restored = await step('snapshot-restore', () => compute.sandbox.create({ ...opts, snapshotId: snap.id }));
  await step('exec-after-restore', () => restored.runCommand('cat /home/user/m/marker'));
  await step('destroy', () => restored.destroy(), { n: 'restored' });
  for (const [i, s] of boxes.slice(1).entries()) await step('destroy', () => s.destroy(), { n: i + 2 });
  try { await compute.snapshot.delete?.(snap.id); } catch { /* best effort */ }
  console.log('DIAG_SUMMARY ' + JSON.stringify(rows));
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
