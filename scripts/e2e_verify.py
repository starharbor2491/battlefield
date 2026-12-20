#!/usr/bin/env python3
"""
Portable, assertion-enforcing Playwright E2E verifier for Battlefield: Iron Horizon.
Boots `vite preview` (or connects to --url), exercises all 3 maps, naval waterline,
enemy missile/plane miss guarantees, player missiles, XSS kill-feed immunity,
draw-call/active-mesh budgets, zero browser storage, and zero runtime errors.
Exits non-zero on ANY defect.
"""
import argparse
import base64
import json
import socket
import subprocess
import sys
import tempfile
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


def step(page, sec: float, dt: float = 0.04) -> None:
    n = max(1, int(round(sec / dt)))
    page.evaluate(f"() => {{ for (let i = 0; i < {n}; i++) window.__BF_DEBUG.advanceSim({dt}); }}")


def get_hp_and_veh(page):
    return page.evaluate("""() => {
        const dbg = window.__BF_DEBUG;
        const s = dbg.getPlayerState();
        const v = s.inVehicleId ? dbg.getVehicles().find(x => x.id === s.inVehicleId) : null;
        return { hp: s.hp, vehId: s.inVehicleId, vehType: s.inVehicleType, vehHp: v ? v.hp : null, vehPos: v ? v.pos : null };
    }""")


def wait_for_port(port: int, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"Preview server failed to listen on 127.0.0.1:{port} within {timeout}s")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=None, help="Existing server URL (else auto-starts vite preview)")
    ap.add_argument("--out", default=None, help="Directory for optional screenshots & report.json")
    args = ap.parse_args()

    out_dir = Path(args.out) if args.out else Path(tempfile.mkdtemp(prefix="bf_e2e_"))
    out_dir.mkdir(parents=True, exist_ok=True)

    srv = None
    url = args.url
    if not url:
        port = find_free_port()
        vite_bin = str(ROOT / "node_modules" / ".bin" / "vite")
        srv = subprocess.Popen(
            [vite_bin, "preview", "--port", str(port), "--host", "127.0.0.1", "--strictPort"],
            cwd=str(ROOT),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        wait_for_port(port)
        url = f"http://127.0.0.1:{port}/index.html"

    console_errors = []
    page_errors = []
    http_errors = []
    report = {"maps": {}, "checks": {}}

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--enable-unsafe-swiftshader",
                    "--ignore-gpu-blocklist",
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--autoplay-policy=no-user-gesture-required",
                ],
            )
            ctx = browser.new_context(viewport={"width": 1280, "height": 720})
            ctx.add_init_script(POINTER_LOCK_STUB_JS)
            ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css", body=""))
            ctx.route("https://fonts.gstatic.com/**", lambda r: r.fulfill(status=200, body=b""))
            page = ctx.new_page()
            cdp = ctx.new_cdp_session(page)

            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on(
                "response",
                lambda r: http_errors.append(f"{r.status} {r.url}")
                if r.status >= 400 and "favicon" not in r.url and "fonts.g" not in r.url
                else None,
            )

            t0 = time.monotonic()
            page.goto(url, wait_until="domcontentloaded", timeout=60000)
            page.wait_for_function("() => window.__BF_DEBUG && window.__BF_DEBUG.getState().phase === 'MENU'", timeout=90000)
            boot_sec = round(time.monotonic() - t0, 2)
            page.evaluate("() => { window.__BF_DEBUG.setRenderLoopActive(false); window.__BF_DEBUG.advanceSim(0.04); }")
            report["checks"]["boot_sec"] = boot_sec
            print(f"[e2e] booted MENU in {boot_sec}s", flush=True)

            # 1. All 3 maps load cleanly within draw-call & active-mesh budgets
            for map_id in ["iron_archipelago", "frostbite_fjord", "crimson_canyon", "iron_archipelago"]:
                tm = time.monotonic()
                page.evaluate(f"() => window.__BF_DEBUG.switchMap('{map_id}')")
                page.wait_for_function(
                    f"() => window.__BF_DEBUG.getActiveMapId() === '{map_id}'", timeout=60000
                )
                step(page, 0.08, 0.04)
                page.evaluate("() => window.__BF_DEBUG.renderOnly()")
                st = page.evaluate("() => window.__BF_DEBUG.getState()")
                report["maps"][map_id] = {"drawCalls": st["drawCalls"], "activeMeshes": st["activeMeshes"]}
                print(f"[e2e] map {map_id}: drawCalls={st['drawCalls']} activeMeshes={st['activeMeshes']} ({round(time.monotonic()-tm, 2)}s)", flush=True)
                assert st["drawCalls"] < 180, f"{map_id} drawCalls budget exceeded: {st['drawCalls']}"
                assert st["activeMeshes"] < 180, f"{map_id} activeMeshes budget exceeded: {st['activeMeshes']}"

            # 2. Deploy & verify zero storage/cookie writes
            page.evaluate("() => window.__BF_DEBUG.deploy('assault', 'HQ_US')")
            page.wait_for_function("() => window.__BF_DEBUG.getState().phase === 'PLAYING'", timeout=15000)
            storage = page.evaluate("() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie })")
            assert storage == {"ls": 0, "ss": 0, "cookie": ""}, f"Browser storage leak: {storage}"
            report["checks"]["storage"] = storage

            # 3. Verify naval vessels float cleanly above ocean surface
            for vtype in ["patrol_boat", "warship", "submarine"]:
                assert page.evaluate(f"() => window.__BF_DEBUG.enterVehicleByType('{vtype}', false, 'US')")
                step(page, 0.16, 0.04)
                st = get_hp_and_veh(page)
                assert st["vehPos"] and st["vehPos"][1] >= -0.35, f"{vtype} sank underwater: {st}"
                report["checks"][f"naval_{vtype}"] = st["vehPos"]

            # 4. Enemy plane missiles + autocannon always miss (0 HP damage)
            page.evaluate("""() => {
                const dbg = window.__BF_DEBUG;
                dbg.healPlayer();
                dbg.enterVehicleByType('jet', false, 'US');
                const s = dbg.getPlayerState();
                dbg.repositionVehicle(s.inVehicleId, 0, 165, -180, 0);
            }""")
            step(page, 0.08, 0.04)
            before = get_hp_and_veh(page)
            assert page.evaluate("() => window.__BF_DEBUG.prepEnemyOrdnanceTest('jet').ok")
            seen_msl = 0
            for _ in range(18):
                step(page, 0.08, 0.04)
                ms = page.evaluate("() => window.__BF_DEBUG.getActiveMissiles().filter(m => m.team === 'RU')")
                seen_msl += len(ms)
                assert all(m["alwaysMiss"] is True for m in ms), f"Enemy missile missing alwaysMiss: {ms}"
                page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); if (s.inVehicleId) window.__BF_DEBUG.repositionVehicle(s.inVehicleId, 0, 165, -180, 0); }")
            assert seen_msl > 0, "Enemy jet did not launch missile"

            assert page.evaluate("() => window.__BF_DEBUG.prepEnemyOrdnanceTest('jet_gun').ok")
            seen_gun = 0
            for _ in range(14):
                step(page, 0.06, 0.03)
                guns = page.evaluate("() => window.__BF_DEBUG.getAllProjectiles().filter(p => p.team === 'RU' && (p.weaponName.includes('GSH') || p.weaponName.includes('VULCAN')))")
                seen_gun += len(guns)
                assert all(g["alwaysMiss"] is True for g in guns), f"Enemy plane gun missing alwaysMiss: {guns}"
                page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); if (s.inVehicleId) window.__BF_DEBUG.repositionVehicle(s.inVehicleId, 0, 165, -180, 0); }")
            assert seen_gun > 0, "Enemy jet did not fire primary autocannon"
            after = get_hp_and_veh(page)
            assert after["hp"] == before["hp"] and after["vehHp"] == before["vehHp"], f"Enemy plane damaged player: {before} -> {after}"
            report["checks"]["enemy_plane_miss"] = {"seenMsl": seen_msl, "seenGun": seen_gun, "hp": after["hp"], "vehHp": after["vehHp"]}

            # 5. Player missile preserves accuracy (alwaysMiss === false)
            page.mouse.move(640, 360)
            page.mouse.down(button="right")
            step(page, 0.08, 0.04)
            page.mouse.up(button="right")
            step(page, 0.08, 0.04)
            pms = page.evaluate("() => window.__BF_DEBUG.getActiveMissiles().filter(m => m.isPlayerOwned)")
            assert len(pms) > 0 and all(m["alwaysMiss"] is False for m in pms), f"Player missile broken: {pms}"
            report["checks"]["player_missile_ok"] = len(pms)

            # 6. XSS kill-feed & score-feed DOM immunity (zero HTML injection)
            xss_res = page.evaluate("""() => {
                window.__xssTriggered = false;
                const payload = '<img src=x onerror="window.__xssTriggered=true">';
                window.__BF_DEBUG.pushTestKillFeed(payload);
                const kf = document.getElementById('kill-feed');
                const sf = document.getElementById('score-feed');
                return {
                    triggered: Boolean(window.__xssTriggered),
                    kfImgs: kf ? kf.querySelectorAll('img,script').length : -1,
                    sfImgs: sf ? sf.querySelectorAll('img,script').length : -1,
                    kfText: kf ? kf.textContent || '' : '',
                    sfText: sf ? sf.textContent || '' : '',
                };
            }""")
            assert xss_res["triggered"] is False, f"XSS executed in feed: {xss_res}"
            assert xss_res["kfImgs"] == 0 and xss_res["sfImgs"] == 0, f"HTML element injected into feed: {xss_res}"
            assert "<img" in xss_res["kfText"] and "<img" in xss_res["sfText"], f"Payload not safely rendered as text: {xss_res}"
            report["checks"]["xss_feed_immune"] = True

            # 7. Capture one live screenshot for visual audit
            page.evaluate("() => window.__BF_DEBUG.renderOnly()")
            raw = cdp.send("Page.captureScreenshot", {"format": "png"})
            (out_dir / "e2e_live.png").write_bytes(base64.b64decode(raw["data"]))

            browser.close()
    finally:
        if srv is not None:
            srv.terminate()
            try:
                srv.wait(timeout=5)
            except Exception:
                srv.kill()

    report["console_errors"] = console_errors
    report["page_errors"] = page_errors
    report["http_errors"] = http_errors
    (out_dir / "report.json").write_text(json.dumps(report, indent=2))

    assert not console_errors, f"Console errors: {console_errors}"
    assert not page_errors, f"Page errors: {page_errors}"
    assert not http_errors, f"HTTP errors: {http_errors}"

    print("E2E_VERIFY_PASSED")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
