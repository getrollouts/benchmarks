"""Diagnostics next to the TTI run: N sandboxes at once, split into create and first command (node -v).
Usage: E2B_API_KEY=... python burst.py <N> [label]   prints one JSON line.
"""
import asyncio, json, os, sys, time, statistics
os.environ.setdefault("E2B_DOMAIN", "getrollouts.dev")
from e2b import AsyncSandbox

N = int(sys.argv[1]); LABEL = sys.argv[2] if len(sys.argv) > 2 else ""
KEY = os.environ.get("E2B_API_KEY") or open(os.environ.get("KEYFILE", "/root/gr-bench/computesdk/key")).read().strip()


async def one():
    t0 = time.perf_counter()
    sb = None
    try:
        sb = await AsyncSandbox.create(api_key=KEY, timeout=300)
        t1 = time.perf_counter()
        r = await sb.commands.run("node -v", timeout=30)
        t2 = time.perf_counter()
        return {"ok": r.exit_code == 0, "create": t1 - t0, "cmd": t2 - t1, "tti": t2 - t0}
    except Exception as e:
        return {"ok": False, "err": type(e).__name__ + ": " + str(e)[:120], "tti": time.perf_counter() - t0}
    finally:
        if sb is not None:
            try:
                await sb.kill()
            except Exception:
                pass


def q(v, p):
    v = sorted(v)
    return round(v[min(len(v) - 1, int(round(p * (len(v) - 1))))], 3) if v else None


async def main():
    t = time.perf_counter()
    res = await asyncio.gather(*[one() for _ in range(N)])
    ok = [r for r in res if r["ok"]]
    out = {"label": LABEL, "n": N, "ok": len(ok), "wall_s": round(time.perf_counter() - t, 2)}
    for k in ("tti", "create", "cmd"):
        v = [r[k] for r in ok]
        out[k] = {"med": round(statistics.median(v), 3) if v else None, "p95": q(v, .95), "min": q(v, 0)}
    errs = {}
    for r in res:
        if not r["ok"]:
            errs[r.get("err", "exit")[:80]] = errs.get(r.get("err", "exit")[:80], 0) + 1
    out["errors"] = errs
    print(json.dumps(out))

asyncio.run(main())
