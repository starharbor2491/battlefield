#!/usr/bin/env python3
"""
Deterministic performance profiler & /benchmark-checklist harness for Battlefield: Iron Horizon.
Measures on the real production `vite preview` build:
  1. Cold boot latency to MENU (3 fresh contexts, cache disabled)
  2. Map switch latency across all 3 maps
  3. Combat simulation tick latency (p50 / p95 / p99 / mean ms) + JS heap growth via CDP
  4. Multi-explosion stress tick latency & draw-call peak
  5. Deep-space Jupiter / Prime Kei boss tick latency & draw calls
  6. Production JS bundle sizes (raw + gzip)
"""
import argparse
import gzip
import json
import socket
import statistics
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent

POINTER_LOCK_STUB_JS = """
(() => {
  HTMLElement.prototype.requestPointerLock = function () {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => this });
    document.dispatchEvent(new Event('pointerlockchange'));
    return Promise.resolve();
  };
  document.exitPointerLock = function () {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => null });
    document.dispatchEvent(new Event('pointerlockchange'));
  };
})();
"""


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for_port(port: int, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"Preview server failed to listen on 127.0.0.1:{port}")


def pct(vals: list[float], p: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round((p / 100.0) * (len(s) - 1)))))
    return round(s[idx], 3)


def summarize_ms(samples: list[float]) -> dict:
    return {
        "n": len(samples),
        "mean_ms": round(statistics.fmean(samples), 3),
        "p50_ms": pct(samples, 50),
        "p95_ms": pct(samples, 95),
        "p99_ms": pct(samples, 99),
        "max_ms": round(max(samples), 3),
    }


def measure_sim_ticks(page, warmup: int, measured: int, dt: float = 0.016) -> dict:
    samples = page.evaluate(
        """([warmup, measured, dt]) => {
            const dbg = window.__BF_DEBUG;
            const stepFn = typeof dbg.stepOnce === 'function' ? dbg.stepOnce : dbg.advanceSim;
            for (let i = 0; i < warmup; i++) stepFn(dt);
            const out = new Array(measured);
            for (let i = 0; i < measured; i++) {
                const t0 = performance.now();
                stepFn(dt);
                out[i] = performance.now() - t0;
            }
            return out;
        }""",
        [warmup, measured, dt],
    )
    return summarize_ms(samples)


def get_cdp_heap_mb(cdp) -> float:
    metrics = cdp.send("Performance.getMetrics")["metrics"]
    for m in metrics:
        if m["name"] == "JSHeapUsedSize":
            return round(m["value"] / (1024 * 1024), 2)
    return -1.0


def measure_bundle_sizes(project_dir: Path) -> dict:
    assets_dir = project_dir / "dist" / "assets"
    raw_total = 0
    gz_total = 0
    files = {}
    if assets_dir.exists():
        for f in sorted(assets_dir.glob("*.js")):
            data = f.read_bytes()
            gz = len(gzip.compress(data, compresslevel=9))
            raw_total += len(data)
            gz_total += gz
            files[f.name] = {"raw_kb": round(len(data) / 1024, 1), "gz_kb": round(gz / 1024, 1)}
    return {"raw_total_kb": round(raw_total / 1024, 1), "gz_total_kb": round(gz_total / 1024, 1), "files": files}


def measure_render_stats(page) -> dict:
    """Render 2 consecutive frames to capture both shadow-pass and non-shadow-pass draw calls (refreshRate=2)."""
    f1 = page.evaluate("() => { window.__BF_DEBUG.renderOnly(); const s = window.__BF_DEBUG.getState(); return { dc: s.drawCalls, am: s.activeMeshes }; }")
    f2 = page.evaluate("() => { window.__BF_DEBUG.renderOnly(); const s = window.__BF_DEBUG.getState(); return { dc: s.drawCalls, am: s.activeMeshes }; }")
    return {
        "drawCallsMax": max(f1["dc"], f2["dc"]),
        "drawCallsMin": min(f1["dc"], f2["dc"]),
        "drawCallsFrames": [f1["dc"], f2["dc"]],
        "activeMeshes": f2["am"],
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None, help="Optional JSON output path")
    ap.add_argument("--boot-runs", type=int, default=3, help="Number of cold boot replicates")
    ap.add_argument("--project-dir", default=None, help="Project directory containing dist/ (defaults to repo root)")
    ap.add_argument("--dt", type=float, default=0.04, help="Fixed sim dt per tick (default 0.04s for exact origin/main parity)")
    args = ap.parse_args()

    project_dir = Path(args.project_dir).resolve() if args.project_dir else ROOT
    port = find_free_port()
    vite_bin = str(ROOT / "node_modules" / ".bin" / "vite")
    srv = subprocess.Popen(
        [vite_bin, "preview", "--port", str(port), "--host", "127.0.0.1", "--strictPort"],
        cwd=str(project_dir),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    wait_for_port(port)
    url = f"http://127.0.0.1:{port}/index.html"

    result = {
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "sim_dt_sec": args.dt,
        "bundle": measure_bundle_sizes(project_dir),
        "cold_boot_sec": [],
        "boot_resources": None,
        "map_switch_sec": {},
        "combat_sim": {},
        "explosion_stress_sim": {},
        "jupiter_boss_sim": {},
        "subsystem_breakdown": None,
        "heap_mb": {},
        "render_stats": {},
    }

    try:
        with sync_playwright() as p:
            launch_args = [
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-webgl",
                "--enable-unsafe-swiftshader",
                "--ignore-gpu-blocklist",
                "--no-sandbox",
                "--disable-dev-shm-usage",
                "--autoplay-policy=no-user-gesture-required",
            ]

            # 1. True cold-process boot replicates (fresh Chromium process + context + disabled HTTP cache each run)
            for run_idx in range(args.boot_runs):
                cold_browser = p.chromium.launch(headless=True, args=launch_args)
                try:
                    ctx = cold_browser.new_context(viewport={"width": 1280, "height": 720})
                    ctx.add_init_script(POINTER_LOCK_STUB_JS)
                    page = ctx.new_page()
                    cdp = ctx.new_cdp_session(page)
                    cdp.send("Network.enable")
                    cdp.send("Network.setCacheDisabled", {"cacheDisabled": True})
                    t0 = time.monotonic()
                    page.goto(url, wait_until="domcontentloaded", timeout=60000)
                    page.wait_for_function("() => window.__BF_DEBUG && window.__BF_DEBUG.getState().phase === 'MENU'", timeout=90000)
                    sec = round(time.monotonic() - t0, 3)
                    result["cold_boot_sec"].append(sec)
                    print(f"[perf] true cold-process boot {run_idx + 1}/{args.boot_runs}: {sec}s", file=sys.stderr, flush=True)
                    ctx.close()
                finally:
                    cold_browser.close()

            result["cold_boot_median_sec"] = round(statistics.median(result["cold_boot_sec"]), 3)
            result["map_switch_timings"] = {}

            # 2. Main profiling session (fresh browser process)
            browser = p.chromium.launch(headless=True, args=launch_args)
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            ctx.add_init_script(POINTER_LOCK_STUB_JS)
            page = ctx.new_page()
            cdp = ctx.new_cdp_session(page)
            cdp.send("Performance.enable")
            cdp.send("HeapProfiler.enable")
            page.goto(url, wait_until="domcontentloaded", timeout=60000)
            page.wait_for_function("() => window.__BF_DEBUG && window.__BF_DEBUG.getState().phase === 'MENU'", timeout=90000)
            page.evaluate("() => { window.__BF_DEBUG.setRenderLoopActive(false); window.__BF_DEBUG.advanceSim(0.04); }")
            has_rc = page.evaluate("() => typeof window.__BF_DEBUG.getResourceCounts === 'function'")
            if has_rc:
                result["boot_resources"] = page.evaluate("() => window.__BF_DEBUG.getResourceCounts()")

            # Map switches (with archived internal stage breakdown)
            for map_id in ["frostbite_fjord", "crimson_canyon", "iron_archipelago"]:
                t0 = time.monotonic()
                page.evaluate(f"() => window.__BF_DEBUG.switchMap('{map_id}')")
                page.wait_for_function(f"() => window.__BF_DEBUG.getActiveMapId() === '{map_id}'", timeout=60000)
                sec = round(time.monotonic() - t0, 3)
                result["map_switch_sec"][map_id] = sec
                has_sw = page.evaluate("() => typeof window.__BF_DEBUG.getSwitchTimings === 'function'")
                if has_sw:
                    result["map_switch_timings"][map_id] = page.evaluate("() => window.__BF_DEBUG.getSwitchTimings()")
                print(f"[perf] switchMap({map_id}): {sec}s", file=sys.stderr, flush=True)

            # Deploy into active combat
            page.evaluate("() => window.__BF_DEBUG.deploy('assault', 'HQ_US')")
            page.wait_for_function("() => window.__BF_DEBUG.getState().phase === 'PLAYING'", timeout=15000)
            result["render_stats"]["combat_base"] = measure_render_stats(page)

            # Heap before/after 360 combat ticks (exact identical dt on both origin/main and HEAD)
            cdp.send("HeapProfiler.collectGarbage")
            result["heap_mb"]["before_combat"] = get_cdp_heap_mb(cdp)
            result["combat_sim"] = measure_sim_ticks(page, warmup=60, measured=300, dt=args.dt)
            result["heap_mb"]["after_combat_pre_gc"] = get_cdp_heap_mb(cdp)
            cdp.send("HeapProfiler.collectGarbage")
            result["heap_mb"]["after_combat_post_gc"] = get_cdp_heap_mb(cdp)
            result["heap_mb"]["combat_retained_delta_mb"] = round(
                result["heap_mb"]["after_combat_post_gc"] - result["heap_mb"]["before_combat"], 2
            )
            print(f"[perf] combat_sim: {result['combat_sim']} heap={result['heap_mb']}", file=sys.stderr, flush=True)

            # Explosion stress: genuinely detonate 4 death-scale volumetric explosions around player view
            # (Runs immediately after combat_sim on BOTH origin/main and HEAD — zero ordering confound!)
            spawned_explosions = page.evaluate("""() => {
                const dbg = window.__BF_DEBUG;
                if (typeof dbg.spawnExplosionAt !== 'function') {
                    throw new Error('spawnExplosionAt missing from __BF_DEBUG');
                }
                const s = dbg.getPlayerState();
                const pos = s.pos || [0, 8, 0];
                let count = 0;
                for (let i = 0; i < 4; i++) {
                    if (dbg.spawnExplosionAt(pos[0] + (i - 1.5) * 18, pos[1] + 2, pos[2] + 45, 2.8, false, true)) {
                        count++;
                    }
                }
                return count;
            }""")
            assert spawned_explosions == 4, f"Expected 4 explosions spawned, got {spawned_explosions}"
            result["explosion_stress_spawned"] = spawned_explosions
            result["explosion_stress_sim"] = measure_sim_ticks(page, warmup=10, measured=150, dt=args.dt)
            result["render_stats"]["explosion_stress"] = measure_render_stats(page)
            print(f"[perf] explosion_stress: {result['explosion_stress_sim']}", file=sys.stderr, flush=True)

            # Deep-space Jupiter / Prime Kei boss stress
            page.evaluate("""() => {
                const dbg = window.__BF_DEBUG;
                dbg.enterVehicleByType('jet', false, 'US');
                dbg.jumpToJupiterSpace(2500);
                for (let i = 0; i < 20; i++) dbg.advanceSim(0.1);
            }""")
            result["jupiter_boss_sim"] = measure_sim_ticks(page, warmup=20, measured=150, dt=args.dt)
            result["render_stats"]["jupiter_space"] = measure_render_stats(page)
            print(f"[perf] jupiter_boss: {result['jupiter_boss_sim']}", file=sys.stderr, flush=True)

            # Optional subsystem breakdown runs LAST so it never confounds cross-revision stress sections
            has_profile = page.evaluate("() => typeof window.__BF_DEBUG.profileSubsystems === 'function'")
            if has_profile:
                page.evaluate("() => { window.__BF_DEBUG.jumpToJupiterSpace(120, 0); window.__BF_DEBUG.deploy('assault', 'HQ_US'); }")
                result["subsystem_breakdown"] = page.evaluate(f"() => window.__BF_DEBUG.profileSubsystems(180, {args.dt})")
                print(f"[perf] subsystems: {result['subsystem_breakdown']}", file=sys.stderr, flush=True)

            browser.close()
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except Exception:
            srv.kill()

    out_json = json.dumps(result, indent=2)
    if args.out:
        Path(args.out).write_text(out_json)
    print(out_json)


if __name__ == "__main__":
    main()
