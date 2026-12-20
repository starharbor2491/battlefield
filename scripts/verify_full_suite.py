#!/usr/bin/env python3
"""
Comprehensive reusable end-to-end Playwright verification suite for Battlefield: Iron Horizon.
Tests every user-facing pillar against the real production `dist/` bundle:
  1. All 3 maps + repeated map-switch resource-leak bounds + draw-call/active-mesh budgets
  2. Infantry game feel: coyote time (120ms), jump input buffer (110ms), swimming & shooting in water
  3. Custom loadout (Bazooka, Stinger, Javelin, M98B scope discipline, halved reloads, Combat Knife + hitstop/impact frame)
  4. Player 90% incoming damage reduction, 3x vehicle HP idempotency, regen, hidden 3s bailout invuln & 1s cooldown
  5. Ground vehicle roadkill, 5s pad respawn (without deleting driven vehicle), ground-heavy base spawns & air/sea caps
  6. 500 m/s guaranteed player missiles, enemy plane/missile always-miss, high-altitude space darkening & low-G
  7. Naval waterline floatation (patrol boat, warship, submarine) & submarine diving
  8. Jupiter 2011 / The Keis full encounter loop (dormant -> approach -> wave1 -> Prime Kei boss -> victory -> Earth reset)
  9. Endless Conquest (never ends), XSS kill-feed immunity, zero browser storage, zero console/page/HTTP errors
 10. Two-tab P2P 1v1 live duel loopback (room-code link, DEPLOY sync, live rival position & tank vehicle sync)

Exits non-zero on ANY defect. Zero hardcoded devbox paths.
"""
import argparse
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


def wait_for_port(port: int, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"Preview server failed to listen on 127.0.0.1:{port} within {timeout}s")


def step(page, sec: float, dt: float = 0.04) -> None:
    n = max(1, int(round(sec / dt)))
    page.evaluate(
        "([n, d]) => { const fn = window.__BF_DEBUG.stepOnce || window.__BF_DEBUG.advanceSim; for (let i = 0; i < n; i++) fn(d); }",
        [n, dt],
    )


def attach_listeners(page, label: str, console_errors: list, page_errors: list, http_errors: list) -> None:
    page.on("console", lambda m: console_errors.append(f"{label}: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: page_errors.append(f"{label}: {e}"))
    page.on(
        "response",
        lambda r: http_errors.append(f"{label}: {r.status} {r.url}")
        if r.status >= 400 and "favicon" not in r.url and "fonts.g" not in r.url
        else None,
    )


def run_p2p_check(browser, url: str, console_errors: list, page_errors: list, http_errors: list) -> dict:
    ctx = browser.new_context(viewport={"width": 1280, "height": 720})
    ctx.add_init_script(POINTER_LOCK_STUB_JS)
    ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css", body=""))
    ctx.route("https://fonts.gstatic.com/**", lambda r: r.fulfill(status=200, body=b""))
    host = ctx.new_page()
    guest = ctx.new_page()
    attach_listeners(host, "P2P_HOST", console_errors, page_errors, http_errors)
    attach_listeners(guest, "P2P_GUEST", console_errors, page_errors, http_errors)

    try:
        host.goto(url, wait_until="domcontentloaded", timeout=60000)
        guest.goto(url, wait_until="domcontentloaded", timeout=60000)
        for pg in (host, guest):
            pg.wait_for_function("() => window.__BF_DEBUG && window.__BF_DEBUG.getState().phase === 'MENU'", timeout=90000)
            pg.evaluate("() => { window.__BF_DEBUG.setRenderLoopActive(false); window.__BF_DEBUG.advanceSim(0.04); }")

        host.bring_to_front()
        host.click("#btn-enter-p2p")
        host.click("#btn-p2p-create")
        time.sleep(0.15)
        room_code = (host.text_content("#p2p-room-code-display") or "").strip()
        assert len(room_code) >= 4, f"Invalid P2P room code: {room_code!r}"

        guest.bring_to_front()
        guest.click("#btn-enter-p2p")
        guest.fill("#p2p-join-input", room_code)
        guest.click("#btn-p2p-join")

        deadline = time.monotonic() + 15.0
        host_st = guest_st = None
        while time.monotonic() < deadline:
            host_st = host.evaluate("() => window.__BF_DEBUG.getP2PStatus()")
            guest_st = guest.evaluate("() => window.__BF_DEBUG.getP2PStatus()")
            if host_st["state"] == "connected" and guest_st["state"] == "connected":
                break
            time.sleep(0.1)
        assert host_st and guest_st and host_st["state"] == "connected" and guest_st["state"] == "connected", (
            f"P2P link failed: host={host_st} guest={guest_st}"
        )

        host.bring_to_front()
        host.evaluate("() => window.__BF_DEBUG.setDuelKillLimit(2)")
        time.sleep(0.1)
        host.click("#btn-p2p-start")
        host.wait_for_function("() => window.__BF_DEBUG.getState().phase === 'DEPLOY'", timeout=20000)
        guest.wait_for_function("() => window.__BF_DEBUG.getState().phase === 'DEPLOY'", timeout=20000)

        h_dep = host.evaluate("() => window.__BF_DEBUG.getState()")
        g_dep = guest.evaluate("() => window.__BF_DEBUG.getState()")
        assert h_dep["activeBots"] == 0 and g_dep["activeBots"] == 0, f"Bots active in 1v1 duel: {h_dep} / {g_dep}"

        host.evaluate("() => window.__BF_DEBUG.deploy('assault', 'HQ_US')")
        guest.evaluate("() => window.__BF_DEBUG.deploy('assault', 'HQ_RU')")
        host.evaluate("() => { window.__BF_DEBUG.teleport(-9, -6, Math.PI * 0.5, 0); window.__BF_DEBUG.advanceSim(0.12); }")
        guest.evaluate("() => { window.__BF_DEBUG.teleport(9, -6, -Math.PI * 0.5, 0); window.__BF_DEBUG.advanceSim(0.12); }")
        for _ in range(10):
            host.evaluate("() => window.__BF_DEBUG.advanceSim(0.08)")
            guest.evaluate("() => window.__BF_DEBUG.advanceSim(0.08)")
            time.sleep(0.025)

        h_rem = host.evaluate("() => window.__BF_DEBUG.getRemotePlayerState()")
        g_rem = guest.evaluate("() => window.__BF_DEBUG.getRemotePlayerState()")
        assert h_rem["active"] and h_rem["alive"] and g_rem["active"] and g_rem["alive"], (
            f"Rival state not synced: hostSees={h_rem} guestSees={g_rem}"
        )
        assert abs(h_rem["pos"][0] - 9.0) < 4.0 and abs(g_rem["pos"][0] - (-9.0)) < 4.0, (
            f"Rival coords drifted: hostSees={h_rem['pos']} guestSees={g_rem['pos']}"
        )

        # Verify full 1.0x PvP infantry damage sync (not 0.1x singleplayer armor!)
        g_hp_before = guest.evaluate("() => window.__BF_DEBUG.getPlayerState().hp")
        assert host.evaluate("() => window.__BF_DEBUG.sendP2PHit(30, null, 'M416')")
        for _ in range(10):
            host.evaluate("() => window.__BF_DEBUG.advanceSim(0.05)")
            guest.evaluate("() => window.__BF_DEBUG.advanceSim(0.05)")
            time.sleep(0.02)
        g_hp_after = guest.evaluate("() => window.__BF_DEBUG.getPlayerState().hp")
        pvp_dmg_delta = round(g_hp_before - g_hp_after, 1)
        assert pvp_dmg_delta >= 25.0, f"P2P PvP damage scaled down or dropped: {g_hp_before} -> {g_hp_after}"

        # Vehicle entry sync across P2P (including new Drone Carrier!)
        assert guest.evaluate("() => window.__BF_DEBUG.enterVehicleByType('drone_carrier', false, 'RU')")
        for _ in range(14):
            guest.evaluate("() => window.__BF_DEBUG.advanceSim(0.08)")
            host.evaluate("() => window.__BF_DEBUG.advanceSim(0.08)")
            time.sleep(0.02)
        h_rem_veh = host.evaluate("() => window.__BF_DEBUG.getRemotePlayerState().vehicleId")
        assert h_rem_veh and "drone" in h_rem_veh, f"Guest drone_carrier entry not synced to Host: {h_rem_veh}"

        return {
            "roomCode": room_code,
            "hostTransport": host_st["transport"],
            "guestTransport": guest_st["transport"],
            "pvpInfantryDmgDelta": pvp_dmg_delta,
            "syncedRivalVeh": h_rem_veh,
        }
    finally:
        ctx.close()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=None, help="Existing preview URL (else auto-starts vite preview)")
    ap.add_argument("--out", default=None, help="Directory to write report.json")
    ap.add_argument("--skip-p2p", action="store_true", help="Skip two-tab P2P 1v1 loopback check")
    args = ap.parse_args()

    out_dir = Path(args.out) if args.out else Path(tempfile.mkdtemp(prefix="bf_full_suite_"))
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

    console_errors: list[str] = []
    page_errors: list[str] = []
    http_errors: list[str] = []
    report: dict = {"pillars": {}, "maps": {}, "resources": {}}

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
            attach_listeners(page, "MAIN", console_errors, page_errors, http_errors)

            # Boot to MENU
            t0 = time.monotonic()
            page.goto(url, wait_until="domcontentloaded", timeout=60000)
            page.wait_for_function("() => window.__BF_DEBUG && window.__BF_DEBUG.getState().phase === 'MENU'", timeout=90000)
            boot_sec = round(time.monotonic() - t0, 2)
            page.evaluate("() => { window.__BF_DEBUG.setRenderLoopActive(false); window.__BF_DEBUG.advanceSim(0.04); }")
            report["boot_sec"] = boot_sec
            print(f"[1/10] Booted MENU in {boot_sec}s", flush=True)

            # PILLAR 1: All 3 maps + repeated-switch resource-leak bounds
            first_res = {}
            second_res = {}
            for visit_idx, map_id in enumerate(
                ["iron_archipelago", "frostbite_fjord", "crimson_canyon", "iron_archipelago", "frostbite_fjord", "crimson_canyon"]
            ):
                page.evaluate(f"() => window.__BF_DEBUG.switchMap('{map_id}')")
                page.wait_for_function(f"() => window.__BF_DEBUG.getActiveMapId() === '{map_id}'", timeout=60000)
                step(page, 0.08, 0.04)
                page.evaluate("() => window.__BF_DEBUG.renderOnly()")
                st = page.evaluate("() => window.__BF_DEBUG.getState()")
                rc = page.evaluate("() => window.__BF_DEBUG.getResourceCounts()")
                report["maps"][f"{visit_idx}_{map_id}"] = {
                    "drawCalls": st["drawCalls"],
                    "activeMeshes": st["activeMeshes"],
                    "resources": rc,
                }
                assert st["drawCalls"] < 180, f"{map_id} drawCalls exceeded budget: {st['drawCalls']}"
                assert st["activeMeshes"] < 180, f"{map_id} activeMeshes exceeded budget: {st['activeMeshes']}"
                if map_id not in first_res:
                    first_res[map_id] = rc
                else:
                    second_res[map_id] = rc

            # Verify zero resource growth between 1st & 2nd visits across ALL 3 maps
            for mid in ("iron_archipelago", "frostbite_fjord", "crimson_canyon"):
                r1, r2 = first_res[mid], second_res[mid]
                assert r2["meshes"] <= r1["meshes"] + 2, f"Mesh leak on {mid}: {r1} -> {r2}"
                assert r2["materials"] <= r1["materials"] + 2, f"Material leak on {mid}: {r1} -> {r2}"
                assert r2["textures"] <= r1["textures"] + 4, f"Texture leak on {mid}: {r1} -> {r2}"
                assert r2["transformNodes"] <= r1["transformNodes"] + 2, f"TransformNode leak on {mid}: {r1} -> {r2}"
                assert r2["colliders"] == r1["colliders"], f"Collider leak on {mid}: {r1} -> {r2}"
            report["pillars"]["maps_and_zero_leaks"] = {"first": first_res, "second": second_res}
            print("[2/10] All 3 maps & repeated-switch resource leak bounds PASSED", flush=True)

            # Switch back to iron_archipelago (warm visit #3) and enforce STRICT zero-slack == leak check vs warm visit #2
            page.evaluate("() => window.__BF_DEBUG.switchMap('iron_archipelago')")
            page.wait_for_function("() => window.__BF_DEBUG.getActiveMapId() === 'iron_archipelago'", timeout=60000)
            step(page, 0.08, 0.04)
            page.evaluate("() => window.__BF_DEBUG.renderOnly()")
            warm_v2 = second_res["iron_archipelago"]
            warm_v3 = page.evaluate("() => window.__BF_DEBUG.getResourceCounts()")
            assert warm_v3 == warm_v2, f"Warm map-switch leak on iron_archipelago (v2 -> v3): {warm_v2} -> {warm_v3}"
            report["pillars"]["maps_and_zero_leaks"]["iron_warm_v3_strict_eq"] = warm_v3

            # PILLAR 2: Deploy + Infantry Game Feel (Coyote Time, Jump Buffer, Swimming + Shooting in Water)
            page.evaluate("() => window.__BF_DEBUG.deploy('assault', 'HQ_US')")
            page.wait_for_function("() => window.__BF_DEBUG.getState().phase === 'PLAYING'", timeout=15000)
            step(page, 0.24, 0.04)

            # 2a. Coyote time (lift off ground, step 80ms < 120ms window, pressJump -> vy > 5)
            page.evaluate("() => window.__BF_DEBUG.liftPlayerForTest(1.2)")
            step(page, 0.08, 0.02)
            pre_coyote = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert not pre_coyote["grounded"] and pre_coyote["coyoteTimer"] > 0.01, f"Coyote not armed: {pre_coyote}"
            page.evaluate("() => window.__BF_DEBUG.pressJump()")
            step(page, 0.016, 0.016)
            post_coyote = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert post_coyote["coyoteJumpCount"] >= 1 and post_coyote["vel"][1] > 5.0, f"Coyote jump failed: {post_coyote}"

            # 2b. Jump input buffer (fall past 120ms coyote expiry, press jump ONCE ~75ms before touchdown -> auto-jumps on land)
            step(page, 1.4, 0.04)  # land and settle
            page.evaluate("() => window.__BF_DEBUG.liftPlayerForTest(1.4)")
            step(page, 0.32, 0.02)  # past 120ms coyote window, ~0.45m above ground (~75ms before touchdown)
            pre_buf = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert not pre_buf["grounded"] and pre_buf["coyoteTimer"] == 0, f"Expected expired coyote before buffer test: {pre_buf}"
            page.evaluate("() => window.__BF_DEBUG.pressJump()")
            landed_buf = False
            for _ in range(15):
                step(page, 0.02, 0.02)
                st_b = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
                if st_b["bufferedJumpCount"] >= 1:
                    landed_buf = True
                    break
            post_buf = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert landed_buf and post_buf["bufferedJumpCount"] >= 1, f"Jump input buffer did not fire: {post_buf}"

            # 2b2. High-altitude parachute deploy & toggle-off (proves parachute-vs-buffer fix preserves real chute deploy!)
            step(page, 1.2, 0.04)
            page.evaluate("() => window.__BF_DEBUG.liftPlayerForTest(18.0)")
            step(page, 0.20, 0.04)  # past 120ms coyote expiry, high altitude >3.2m
            page.evaluate("() => window.__BF_DEBUG.pressJump()")
            step(page, 0.04, 0.04)
            chute_on = page.evaluate("() => window.__BF_DEBUG.getPlayerState().isParachuting")
            assert chute_on is True, "Parachute failed to deploy at high altitude (18m)"
            page.evaluate("() => window.__BF_DEBUG.pressJump()")
            step(page, 0.04, 0.04)
            chute_off = page.evaluate("() => window.__BF_DEBUG.getPlayerState().isParachuting")
            assert chute_off is False, "Parachute failed to toggle off cleanly"

            # 2c. Swimming + shooting in water
            page.evaluate("() => { window.__BF_DEBUG.teleport(-115, -165, 0, 0); }")
            step(page, 0.25, 0.05)
            swim_before = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert swim_before["isSwimming"] is True, f"Player not swimming in deep water: {swim_before}"
            page.evaluate("() => window.__BF_DEBUG.fireOnce()")
            swim_after = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert swim_after["mag"] < swim_before["mag"], (
                f"Cannot fire weapon while swimming: mag {swim_before['mag']}->{swim_after['mag']}"
            )
            report["pillars"]["infantry_feel_and_swim"] = {
                "coyoteJumpCount": post_coyote["coyoteJumpCount"],
                "bufferedJumpCount": post_buf["bufferedJumpCount"],
                "swimFireMagDelta": swim_before["mag"] - swim_after["mag"],
            }
            print("[3/10] Coyote time, jump buffer & swimming fire PASSED", flush=True)

            # PILLAR 3: Custom Loadout (Bazooka, Stinger, Javelin, M98B Scope Discipline, Halved Reloads, Knife + Hitstop/Impact Frame)
            page.evaluate("() => window.__BF_DEBUG.deploy('recon', 'HQ_US', { primaryWeaponId: 'm98b', secondaryWeaponId: 'm9', launcherWeaponId: 'bazooka', gadgetId: 'beacon' })")
            step(page, 0.12, 0.04)
            rec_st = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert "m98b" in rec_st["slotWeapons"] and "bazooka" in rec_st["slotWeapons"], f"Custom loadout missing m98b/bazooka: {rec_st['slotWeapons']}"
            page.evaluate("() => window.__BF_DEBUG.setAds(true)")
            step(page, 0.16, 0.04)
            m98b_scope_vis = page.evaluate("() => !document.getElementById('sniper-optic-readout').classList.contains('hidden')")
            assert m98b_scope_vis is True, "M98B sniper scope did not appear on ADS"
            page.evaluate("() => window.__BF_DEBUG.setAds(false)")

            # Verify non-scoped rifle + Stinger + Javelin deploy cleanly & assault rifle has NO fake sniper scope overlay
            page.evaluate("() => window.__BF_DEBUG.deploy('engineer', 'HQ_US', { primaryWeaponId: 'm416', secondaryWeaponId: 'm9', launcherWeaponId: 'stinger', gadgetId: 'repair' })")
            step(page, 0.08, 0.04)
            eng_st = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert "stinger" in eng_st["slotWeapons"], f"Stinger missing from loadout: {eng_st['slotWeapons']}"
            page.evaluate("() => window.__BF_DEBUG.setAds(true)")
            step(page, 0.12, 0.04)
            m416_scope_vis = page.evaluate("() => !document.getElementById('sniper-optic-readout').classList.contains('hidden')")
            assert m416_scope_vis is False, "Non-scoped M416 illegally showed sniper scope overlay!"
            page.evaluate("() => window.__BF_DEBUG.setAds(false)")

            page.evaluate("() => window.__BF_DEBUG.deploy('assault', 'HQ_US', { primaryWeaponId: 'm416', secondaryWeaponId: 'm9', launcherWeaponId: 'javelin', gadgetId: 'medkit' })")
            step(page, 0.08, 0.04)
            jav_st = page.evaluate("() => window.__BF_DEBUG.getPlayerState()")
            assert "javelin" in jav_st["slotWeapons"], f"Javelin missing from loadout: {jav_st['slotWeapons']}"
            reload_audit = page.evaluate("() => window.__BF_DEBUG.getReloadAndSpawnAudit()")
            assert reload_audit["activeWeaponReload"] <= 1.6 and reload_audit["tankReload"] <= 1.6, (
                f"Reload speeds not halved: {reload_audit}"
            )

            # Combat Knife + Micro-Hitstop + Radial Impact Frame
            assert page.evaluate("() => window.__BF_DEBUG.equipKnife()") == "knife"
            staged = page.evaluate("() => window.__BF_DEBUG.stageEnemyAhead(2.2)")
            assert staged is not None, "Failed to stage enemy for knife attack"
            before_fb = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); return { hs: s.hitstopCount, imp: s.impactFrameCount }; }")
            knifed = page.evaluate("() => window.__BF_DEBUG.performKnifeAttack(true, false)")
            step(page, 0.08, 0.02)
            after_fb = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); return { hs: s.hitstopCount, imp: s.impactFrameCount }; }")
            assert knifed and after_fb["hs"] > before_fb["hs"] and after_fb["imp"] > before_fb["imp"], (
                f"Knife hitstop/impact frame did not trigger: knifed={knifed}, {before_fb} -> {after_fb}"
            )
            report["pillars"]["loadout_and_knife"] = {
                "m98bScope": m98b_scope_vis,
                "m416NoFakeScope": not m416_scope_vis,
                "reloadAudit": reload_audit,
                "knifeHitstopDelta": after_fb["hs"] - before_fb["hs"],
                "knifeImpactDelta": after_fb["imp"] - before_fb["imp"],
            }
            print("[4/10] Custom loadouts, scope discipline, halved reloads & knife hitstop/impact PASSED", flush=True)

            # PILLAR 4: 90% Damage Reduction + 3x Vehicle HP Idempotency + Regen + Hidden 3s Bailout Invuln + 1s Cooldown
            page.evaluate("() => window.__BF_DEBUG.healPlayer()")
            dmg_res = page.evaluate("() => window.__BF_DEBUG.damagePlayerNow(100)")
            lost = dmg_res["before"] - dmg_res["after"]
            assert abs(lost - 10) <= 1.0, f"Player 90% damage reduction broken (100 raw -> {lost} lost): {dmg_res}"

            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('tank', false, 'US')")
            reg1 = page.evaluate("() => window.__BF_DEBUG.getVehicleRegenState()")
            assert reg1["vehBoosted"] is True and reg1["vehMaxHp"] == reg1["vehBaseMaxHp"] * 3, f"3x HP boost failed: {reg1}"
            # Re-enter same tank -> must remain 3x (never 9x!)
            assert page.evaluate("() => window.__BF_DEBUG.exitVehicleNow()")
            step(page, 1.1, 0.05)
            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('tank', false, 'US')")
            reg2 = page.evaluate("() => window.__BF_DEBUG.getVehicleRegenState()")
            assert reg2["vehMaxHp"] == reg1["vehMaxHp"], f"3x HP boost NOT idempotent: {reg1} -> {reg2}"

            # Damage BOTH vehicle AND player, step -> both must strictly regenerate
            page.evaluate("() => { window.__BF_DEBUG.damageCurrentVehicle(300); window.__BF_DEBUG.damagePlayerNow(400); }")
            reg_dmg = page.evaluate("() => window.__BF_DEBUG.getVehicleRegenState()")
            assert reg_dmg["playerHp"] < 100, f"Expected damaged player before regen test: {reg_dmg}"
            step(page, 6.5, 0.05)
            reg_healed = page.evaluate("() => window.__BF_DEBUG.getVehicleRegenState()")
            assert reg_healed["vehHp"] > reg_dmg["vehHp"] and reg_healed["playerHp"] > reg_dmg["playerHp"], (
                f"Vehicle/player regen failed: {reg_dmg} -> {reg_healed}"
            )

            # Hidden 3s bailout invulnerability + 1s toggle cooldown
            assert page.evaluate("() => window.__BF_DEBUG.exitVehicleNow()")
            cd_after_exit = page.evaluate("() => window.__BF_DEBUG.getPlayerState().vehicleToggleCooldown")
            assert cd_after_exit > 0.5, f"1s vehicle toggle cooldown missing after exit: {cd_after_exit}"
            invuln_dmg = page.evaluate("() => window.__BF_DEBUG.damagePlayerNow(250)")
            assert invuln_dmg["after"] == invuln_dmg["before"], f"3s bailout invuln failed: {invuln_dmg}"
            step(page, 3.2, 0.05)
            post_invuln_dmg = page.evaluate("() => window.__BF_DEBUG.damagePlayerNow(100)")
            assert post_invuln_dmg["after"] < post_invuln_dmg["before"], f"Bailout invuln never expired: {post_invuln_dmg}"
            report["pillars"]["survivability_and_3x_hp"] = {
                "raw100Loss": lost,
                "tankBaseMaxHp": reg1["vehBaseMaxHp"],
                "tankBoostedMaxHp": reg2["vehMaxHp"],
                "vehRegenDelta": round(reg_healed["vehHp"] - reg_dmg["vehHp"], 1),
                "bailoutInvulnBlocked": True,
                "toggleCooldown": cd_after_exit,
            }
            print("[5/10] 90% dmg reduction, 3x HP idempotency, regen, 3s invuln & 1s cooldown PASSED", flush=True)

            # PILLAR 5: Ground Vehicle Roadkill + 5s Pad Respawn + Ground-Heavy Spawns + Air/Sea Caps
            page.evaluate("() => window.__BF_DEBUG.healPlayer()")
            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('jeep', false, 'US')")
            page.evaluate("() => window.__BF_DEBUG.placePlayerVehicleAt(-610, -605, 0.785)")
            rk_before_kills = page.evaluate("() => window.__BF_DEBUG.getPlayerState().kills")
            rk_bot = page.evaluate("() => window.__BF_DEBUG.stageEnemyAhead(7.0)")
            assert rk_bot is not None, "Failed to stage enemy for roadkill"
            jeep_id = page.evaluate("() => window.__BF_DEBUG.getPlayerState().inVehicleId")
            page.keyboard.down("KeyW")
            step(page, 0.85, 0.04)
            page.keyboard.up("KeyW")
            rk_after_kills = page.evaluate("() => window.__BF_DEBUG.getPlayerState().kills")
            assert rk_after_kills > rk_before_kills, (
                f"Jeep roadkill did not register kill: kills {rk_before_kills} -> {rk_after_kills} (target={rk_bot})"
            )
            rk_alive = page.evaluate("() => window.__BF_DEBUG.getBotSummary()")
            # Bring jeep to rest clear of US HQ pad, then wait 6.0s for 5s pad respawn
            page.evaluate("() => window.__BF_DEBUG.placePlayerVehicleAt(-585, -585, 0.785)")
            step(page, 6.0, 0.05)
            jeep_still = page.evaluate(f"() => window.__BF_DEBUG.getVehicleHpById('{jeep_id}')")
            pad_stats = page.evaluate("() => window.__BF_DEBUG.getPadRespawnStats()")
            domain = page.evaluate("() => window.__BF_DEBUG.getEnemyDomainBreakdown()")
            all_vehs = page.evaluate("() => window.__BF_DEBUG.getVehicles()")
            us_jets = sum(1 for v in all_vehs if v["alive"] and v["type"] == "jet" and v["homeTeam"] == "US")
            ru_jets = sum(1 for v in all_vehs if v["alive"] and v["type"] == "jet" and v["homeTeam"] == "RU")
            live_helis = sum(1 for v in all_vehs if v["alive"] and v["type"] == "helicopter")
            live_naval = sum(
                1 for v in all_vehs if v["alive"] and v["type"] in ("patrol_boat", "warship", "drone_mothership", "submarine")
            )
            assert jeep_still and jeep_still["alive"], f"Driven jeep was deleted during pad respawn: {jeep_still}"
            assert pad_stats["extraClonesAlive"] >= 1, f"5s pad respawn did not spawn extra vehicle: {pad_stats}"
            veh_bounds = page.evaluate("() => window.__BF_DEBUG.getVehicleBounds()")
            max_allowed_by_type = {
                "jeep": 8.5,
                "tank": 13.0,
                "drone_carrier": 12.0,
                "icbm_carrier": 19.5,
                "helicopter": 21.0,
                "jet": 21.0,
                "patrol_boat": 19.0,
                "submarine": 32.0,
                "warship": 42.0,
                "drone_mothership": 46.0,
            }
            tmpl_by_pad = {b["padId"]: b for b in veh_bounds if not b["isExtraClone"]}
            for b in veh_bounds:
                cap = max_allowed_by_type.get(b["type"], 46.0)
                assert b["countedMeshes"] > 0 and b["maxDim"] > 1.0, f"Empty/zero-bound vehicle {b['id']}: {b}"
                assert b["maxDim"] <= cap, f"Oversized vehicle/clone {b['id']} ({b['type']}): size={b['size']} maxDim={b['maxDim']} > {cap}"
                if b["isExtraClone"] and b["padId"] in tmpl_by_pad:
                    tb = tmpl_by_pad[b["padId"]]
                    if tb["maxDim"] > 0.5:
                        ratio = b["maxDim"] / tb["maxDim"]
                        assert 0.72 <= ratio <= 1.38, f"Clone {b['id']} scale mismatch vs template {tb['id']}: clone={b['size']} tmpl={tb['size']}"
            assert domain["groundRatio"] >= 0.65, f"Enemies not majority ground: {domain}"
            assert (us_jets + ru_jets) <= 3, f"Total live jet cap (>3) violated: US={us_jets} RU={ru_jets}"
            assert live_helis <= 3, f"Total live heli cap (>3) violated: {live_helis}"
            assert live_naval <= 8, f"Total live naval cap (>8) violated: {live_naval}"
            report["pillars"]["vehicles_roadkill_caps"] = {
                "roadkillDelta": rk_after_kills - rk_before_kills,
                "padStats": pad_stats,
                "maxCloneDim": max((b["maxDim"] for b in veh_bounds if b["isExtraClone"]), default=0),
                "domain": domain,
                "jets": {"US": us_jets, "RU": ru_jets, "total": us_jets + ru_jets},
                "helis": live_helis,
                "naval": live_naval,
                "botSummary": rk_alive,
            }
            print("[6/10] Jeep roadkill/driving, 5s pad respawn, clone bounds & ground-heavy domain caps PASSED", flush=True)

            # PILLAR 6: Enemy Plane/Missile Always-Miss + 500 m/s Guaranteed Player Missiles + High-Altitude Physics
            # Run enemy-jet ordnance check first (while RU jet is alive), then blow up the flaring RU jet with our 500 m/s missile
            page.evaluate("""() => {
                const dbg = window.__BF_DEBUG;
                dbg.healPlayer();
                dbg.enterVehicleByType('jet', false, 'US');
                const s = dbg.getPlayerState();
                dbg.repositionVehicle(s.inVehicleId, 0, 165, -180, 0);
            }""")
            step(page, 0.08, 0.04)
            before_ord = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); const v = window.__BF_DEBUG.getVehicles().find(x => x.id === s.inVehicleId); return { hp: s.hp, vhp: v.hp }; }")
            prep_res = page.evaluate("() => window.__BF_DEBUG.prepEnemyOrdnanceTest('jet')")
            assert prep_res["ok"], f"prepEnemyOrdnanceTest('jet') failed: {prep_res}"
            seen_ru_msl = 0
            for _ in range(16):
                step(page, 0.08, 0.04)
                ms = page.evaluate("() => window.__BF_DEBUG.getActiveMissiles().filter(m => m.team === 'RU')")
                seen_ru_msl += len(ms)
                assert all(m["alwaysMiss"] is True for m in ms), f"Enemy missile missing alwaysMiss: {ms}"
                page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); if (s.inVehicleId) window.__BF_DEBUG.repositionVehicle(s.inVehicleId, 0, 165, -180, 0); }")
            assert seen_ru_msl > 0, "Enemy jet did not fire missile"
            after_ord = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); const v = window.__BF_DEBUG.getVehicles().find(x => x.id === s.inVehicleId); return { hp: s.hp, vhp: v.hp }; }")
            assert after_ord == before_ord, f"Enemy jet damaged player: {before_ord} -> {after_ord}"

            flaring = page.evaluate("() => window.__BF_DEBUG.testPlayerMissileHit('flaring_jet')")
            assert flaring["ok"], f"Flaring jet test setup failed: {flaring}"
            step(page, 1.8, 0.04)
            flaring_after = page.evaluate(f"() => window.__BF_DEBUG.getVehicleHpById('{flaring['targetId']}')")
            assert not flaring_after or not flaring_after["alive"] or flaring_after["hp"] < flaring["beforeHp"], (
                f"500 m/s player missile missed flaring jet: before={flaring['beforeHp']} after={flaring_after}"
            )

            alt_low = page.evaluate("() => window.__BF_DEBUG.getAltitudePhysics(50)")
            alt_mid = page.evaluate("() => window.__BF_DEBUG.getAltitudePhysics(2200)")
            alt_top = page.evaluate("() => window.__BF_DEBUG.getAltitudePhysics(3800)")
            assert alt_low["spaceFactor"] == 0 and alt_mid["spaceFactor"] > 0.3 and alt_top["spaceFactor"] >= 0.95, (
                f"Space darkening curve broken: {alt_low} / {alt_mid} / {alt_top}"
            )
            assert alt_low["gravityScale"] > alt_mid["gravityScale"] > alt_top["gravityScale"] > 0, (
                f"Low-G curve broken: {alt_low} / {alt_mid} / {alt_top}"
            )
            report["pillars"]["air_missiles_and_space"] = {
                "flaringJetBefore": flaring["beforeHp"],
                "flaringJetAfter": flaring_after,
                "enemyMissilesSeen": seen_ru_msl,
                "altPhysics": {"low": alt_low, "mid": alt_mid, "top": alt_top},
            }
            print("[7/10] 500 m/s missiles, enemy always-miss & space/low-G physics PASSED", flush=True)

            # PILLAR 7: Naval Waterline Floatation, Submarine Diving, Drone Carrier FPVs & Mothership Cluster Swarms
            naval_pos = {}
            for vtype in ("patrol_boat", "warship", "drone_mothership", "submarine"):
                assert page.evaluate(f"() => window.__BF_DEBUG.enterVehicleByType('{vtype}', false, 'US')")
                step(page, 0.16, 0.04)
                pos = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); return window.__BF_DEBUG.getVehicles().find(v => v.id === s.inVehicleId).pos; }")
                assert pos[1] >= -0.35, f"{vtype} sank underwater: {pos}"
                naval_pos[vtype] = pos
            page.evaluate("() => window.__BF_DEBUG.setSubDepth(12)")
            step(page, 0.16, 0.04)
            sub_dived = page.evaluate("() => window.__BF_DEBUG.getPlayerState().subDepth")
            assert sub_dived >= 8.0, f"Submarine failed to dive: subDepth={sub_dived}"

            # Drone Carrier: LMB enters UTG-style direct FPV steering (3P 360° Chase + 1P Goggles toggle, high speed!), RMB pilots 3x FPV Strike Formation!
            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('drone_carrier', false, 'US')")
            step(page, 0.08, 0.04)
            dc_pos = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); return window.__BF_DEBUG.getVehicles().find(v => v.id === s.inVehicleId).pos; }")
            assert page.evaluate(f"() => window.__BF_DEBUG.fireCurrentVehicle(false, {dc_pos[0] + 45}, {dc_pos[1] + 6}, {dc_pos[2] + 45})")
            step(page, 0.04, 0.04)
            fpv_init = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert fpv_init["active"] and fpv_init["telemetry"] is not None, f"Drone Carrier LMB did not enter direct FPV mode: {fpv_init}"
            assert fpv_init["thirdPerson"] is True, f"Expected FPV camera to default to 3P 360° Chase: {fpv_init}"
            assert not page.evaluate("() => document.getElementById('fpv-drone-hud').classList.contains('hidden')"), "FPV HUD not visible after launch"
            # Verify [C] 3P <-> 1P toggle & 360° free-look orbit!
            page.keyboard.press("KeyC")
            step(page, 0.04, 0.04)
            assert page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone().thirdPerson") is False, "KeyC did not toggle FPV to 1P Goggles"
            page.keyboard.press("KeyC")
            step(page, 0.04, 0.04)
            assert page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone().thirdPerson") is True, "KeyC did not toggle FPV back to 3P Chase"
            page.evaluate("() => window.__BF_DEBUG.setFpvFreeLook(2.4, 0.2, true)")
            step(page, 0.04, 0.04)
            fpv_orbit = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert fpv_orbit["freeLooking"] and abs(fpv_orbit["freeLookYaw"] - 2.4) < 0.05, f"360° FPV orbit failed: {fpv_orbit}"
            page.evaluate("() => window.__BF_DEBUG.setFpvFreeLook(0, 0, false)")
            # Advance past 0.28s vertical launch into high-speed direct flight, then steer right + climb + throttle up
            step(page, 0.36, 0.04)
            fpv_pre = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert fpv_pre["telemetry"] and fpv_pre["telemetry"]["phase"] == "fly", f"FPV drone did not transition to fly phase: {fpv_pre}"
            page.keyboard.down("KeyW")
            for _ in range(8):
                page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(26, -10, false, false)")
                step(page, 0.04, 0.04)
            page.keyboard.up("KeyW")
            fpv_steered = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert fpv_steered["active"] and fpv_steered["telemetry"] is not None
            yaw_delta = fpv_steered["telemetry"]["yaw"] - fpv_pre["telemetry"]["yaw"]
            pitch_delta = fpv_steered["telemetry"]["pitch"] - fpv_pre["telemetry"]["pitch"]
            assert yaw_delta > 0.25, f"FPV direct mouse yaw steer did not turn right: delta={yaw_delta}"
            assert pitch_delta > 0.05, f"FPV direct mouse pitch steer did not climb: delta={pitch_delta}"
            assert fpv_steered["telemetry"]["speedMps"] > 115.0, f"FPV W throttle did not hit high speed (>115 m/s): {fpv_steered['telemetry']}"
            assert fpv_steered["telemetry"]["roll"] < -0.05, f"FPV drone did not bank right into turn: roll={fpv_steered['telemetry']['roll']}"
            # Manual airburst detonation -> UTG 1.75s post-impact hold-cam -> RMB skip cleanly returns to carrier
            page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(0, 0, true, false)")
            step(page, 0.08, 0.04)
            fpv_det = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert not fpv_det["active"] and fpv_det["holdCamTimer"] > 0.5, f"FPV detonation did not trigger post-impact hold-cam: {fpv_det}"
            assert page.evaluate("() => document.getElementById('fpv-drone-hud').classList.contains('signal-lost')"), "FPV HUD missing signal-lost state during hold-cam"
            page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(0, 0, false, true)")
            step(page, 0.08, 0.04)
            fpv_after_skip = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert not fpv_after_skip["active"] and fpv_after_skip["holdCamTimer"] == 0, f"FPV hold-cam did not exit cleanly: {fpv_after_skip}"
            assert page.evaluate("() => document.getElementById('fpv-drone-hud').classList.contains('hidden')"), "FPV HUD did not hide after returning to carrier"
            # Drone Carrier RMB: Directly piloted 3x FPV Strike Formation!
            assert page.evaluate(f"() => window.__BF_DEBUG.fireCurrentVehicle(true, {dc_pos[0] + 55}, {dc_pos[1]}, {dc_pos[2] + 55})")
            dc_fpv_salvo = len([p for p in page.evaluate("() => window.__BF_DEBUG.getActiveProjectiles()") if p["kind"] == "fpv_drone"])
            dc_3x_state = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert dc_fpv_salvo >= 3, f"Drone Carrier RMB did not launch 3-drone FPV formation: {dc_fpv_salvo}"
            assert dc_3x_state["active"] and dc_3x_state["telemetry"]["wingmenAlive"] == 2, (
                f"Drone Carrier RMB did not activate piloted 3x formation: {dc_3x_state}"
            )
            page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(0, 0, false, true)")
            step(page, 0.08, 0.04)

            # Drone Mothership: RMB launches directly steered 30x Mega Cluster Swarm (Lead + 29 wingmen); detonating lead hands control to next surviving drone!
            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('drone_mothership', false, 'US')")
            step(page, 0.08, 0.04)
            ms_pos = page.evaluate("() => { const s = window.__BF_DEBUG.getPlayerState(); return window.__BF_DEBUG.getVehicles().find(v => v.id === s.inVehicleId).pos; }")
            assert page.evaluate(f"() => window.__BF_DEBUG.fireCurrentVehicle(true, {ms_pos[0] + 55}, 4.0, {ms_pos[2] + 55})")
            ms_fpv_swarm = len([p for p in page.evaluate("() => window.__BF_DEBUG.getActiveProjectiles()") if p["kind"] == "fpv_drone"])
            ms_fpv_state = page.evaluate("() => window.__BF_DEBUG.getActiveFpvDrone()")
            assert ms_fpv_swarm >= 30, f"Drone Mothership RMB did not launch 30-drone Mega Swarm: {ms_fpv_swarm}"
            assert ms_fpv_state["active"] and ms_fpv_state["telemetry"]["isClusterSwarm"] and ms_fpv_state["telemetry"]["wingmenAlive"] == 29, (
                f"Mothership RMB did not activate 30x player-steered Mega Cluster Swarm: {ms_fpv_state}"
            )
            step(page, 0.40, 0.04)
            page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(45, -12, false, false)")
            step(page, 0.12, 0.04)
            # Manual airburst detonation triggers lead cluster bomblets AND hands control to next surviving wingman (strike stays active!)
            page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(0, 0, true, false)")
            step(page, 0.08, 0.04)
            ms_after_lead = page.evaluate("() => window.__BF_DEBUG.getFpvSwarmState()")
            assert ms_after_lead["active"] and ms_after_lead["swarmRemaining"] == 29 and ms_after_lead["handoverSeq"] >= 1, (
                f"Mothership 30x swarm did not hand over to surviving wingman: {ms_after_lead}"
            )
            max_cluster_bomblets = len([p for p in page.evaluate("() => window.__BF_DEBUG.getActiveProjectiles()") if p["kind"] == "cluster_bomblet"])
            # Abort releases remaining wingmen to dive & burst!
            page.evaluate("() => window.__BF_DEBUG.steerFpvDrone(0, 0, false, true)")
            for _ in range(25):
                step(page, 0.08, 0.04)
                bomblets = len([p for p in page.evaluate("() => window.__BF_DEBUG.getActiveProjectiles()") if p["kind"] == "cluster_bomblet"])
                if bomblets > max_cluster_bomblets:
                    max_cluster_bomblets = bomblets
                if max_cluster_bomblets >= 6:
                    break
            assert max_cluster_bomblets >= 6, f"Drone Mothership 30x Mega Swarm did not detonate into cluster bomblets: max={max_cluster_bomblets}"

            # ICBM Carrier + Voxel Destruction + Universal LWIR Thermal spot checks
            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('icbm_carrier', false, 'US')")
            step(page, 0.08, 0.04)
            icbm_launch = page.evaluate("() => window.__BF_DEBUG.launchIcbmTest(true)")
            assert icbm_launch["ok"] and icbm_launch["icbmCount"] >= 1, f"ICBM carrier MIRV launch failed: {icbm_launch}"
            flir_on = page.evaluate("() => window.__BF_DEBUG.setThermalMode(true, 'whot')")
            assert flir_on["active"] and flir_on["hasPostProcess"], f"Universal FLIR failed on icbm_carrier: {flir_on}"
            page.evaluate("() => window.__BF_DEBUG.setThermalMode(false)")
            v_ctr = page.evaluate("() => window.__BF_DEBUG.getFirstVoxelStructureCenter()")
            assert v_ctr is not None and v_ctr["intact"] > 40, f"No voxel structure found: {v_ctr}"
            v_carve = page.evaluate(f"() => window.__BF_DEBUG.carveVoxelTest({v_ctr['x']}, {v_ctr['minY']} + 1.5, {v_ctr['z']}, 4.2, 500)")
            assert v_carve["destroyed"] > 0, f"Voxel blast carving destroyed 0 voxels: {v_carve}"

            report["pillars"]["naval_and_sub"] = {
                "surfacePos": naval_pos,
                "subDivedDepth": sub_dived,
                "droneCarrierFpvYawDelta": round(yaw_delta, 3),
                "droneCarrierFpvSpeedMps": fpv_steered["telemetry"]["speedMps"],
                "droneCarrier3xWingmen": dc_3x_state["telemetry"]["wingmenAlive"],
                "mothershipMegaSwarmCount": ms_fpv_swarm,
                "mothershipMegaWingmen": ms_fpv_state["telemetry"]["wingmenAlive"],
                "mothershipHandoverRemaining": ms_after_lead["swarmRemaining"],
                "maxClusterBomblets": max_cluster_bomblets,
                "icbmLaunchOk": icbm_launch["ok"],
                "voxelCarved": v_carve["destroyed"],
            }
            print("[8/10] Naval floatation, sub dive, 360° FPV, 30x Swarm Handover, ICBM TEL & Voxels PASSED", flush=True)

            # PILLAR 8: Jupiter 2011 / Odyssey 9 Zero-G Space Suit & Real Keis Full Encounter Loop
            assert page.evaluate("() => window.__BF_DEBUG.enterVehicleByType('jet', false, 'US')")
            st_earth = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            rc_pre_jup = page.evaluate("() => window.__BF_DEBUG.getResourceCounts()")
            assert st_earth["phase"] == "dormant" and st_earth["visible"] is False, f"Jupiter not dormant on Earth: {st_earth}"
            page.evaluate("() => window.__BF_DEBUG.jumpToJupiterSpace(1350, 0)")
            step(page, 0.5, 0.05)
            st_a1 = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            rc_in_jup = page.evaluate("() => window.__BF_DEBUG.getResourceCounts()")
            assert rc_in_jup["materials"] > rc_pre_jup["materials"] and rc_in_jup["textures"] > rc_pre_jup["textures"], (
                f"Jupiter did not lazily allocate materials/textures on first space entry: {rc_pre_jup} -> {rc_in_jup}"
            )
            step(page, 2.5, 0.05)
            st_a2 = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            assert st_a1["phase"] == "approaching" and st_a2["approachPct"] > st_a1["approachPct"], f"Jupiter approach stuck: {st_a1} -> {st_a2}"

            # Ascend past blackout trigger -> smooth fade -> Odyssey 9 Zero-G Space Suit interior with real Keis!
            page.evaluate("() => window.__BF_DEBUG.jumpToJupiterSpace(2450, 0.65)")
            step(page, 1.4, 0.05)
            st_w1 = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            assert st_w1["phase"] == "wave1" and st_w1["inShipInterior"] and st_w1["keisAlive"] >= 6, (
                f"Odyssey 9 Zero-G Wave 1 Keis failed to trigger: {st_w1}"
            )
            zg_flip = page.evaluate("() => window.__BF_DEBUG.injectZeroGLook(0, 42, 34)")
            assert zg_flip["inZeroGShip"] and zg_flip["camUpY"] < -0.6, f"Odyssey 9 Zero-G pitch still locked: {zg_flip}"

            for _ in range(20):
                cur = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
                if cur["phase"] == "boss":
                    break
                page.evaluate("() => window.__BF_DEBUG.fireMissileAtKei()")
                step(page, 0.45, 0.05)
            st_boss = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            assert st_boss["phase"] == "boss" and st_boss["bossName"] == "THE PRIME KEI", f"Prime Kei boss did not trigger: {st_boss}"

            for _ in range(42):
                cur = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
                if cur["phase"] == "victory":
                    break
                page.evaluate("() => window.__BF_DEBUG.fireMissileAtKei()")
                step(page, 0.45, 0.05)
            st_vic = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            assert st_vic["phase"] == "victory" and st_vic["keisDefeated"] >= 9, f"Prime Kei victory failed: {st_vic}"

            page.evaluate("() => window.__BF_DEBUG.jumpToJupiterSpace(120, 0)")
            step(page, 0.2, 0.05)
            st_reset = page.evaluate("() => window.__BF_DEBUG.getJupiterState()")
            assert st_reset["phase"] == "dormant" and st_reset["visible"] is False, f"Jupiter did not reset on Earth return: {st_reset}"
            report["pillars"]["jupiter_keis_loop"] = {
                "approachPctDelta": round(st_a2["approachPct"] - st_a1["approachPct"], 1),
                "wave1Keis": st_w1["keisAlive"],
                "odyssey9ZeroGFlipCamUpY": zg_flip["camUpY"],
                "bossName": st_boss["bossName"],
                "keisDefeated": st_vic["keisDefeated"],
                "resetDormant": True,
            }
            print("[9/10] Jupiter 2011 / Odyssey 9 Zero-G & The Keis full encounter loop PASSED", flush=True)

            # PILLAR 9: Endless Conquest + XSS Immunity + Zero Storage
            endless = page.evaluate("() => window.__BF_DEBUG.stressEndlessConquest()")
            assert endless["phase"] == "PLAYING" and endless["winner"] is None, f"Conquest ended unexpectedly: {endless}"
            xss = page.evaluate("""() => {
                window.__xssTriggered = false;
                window.__BF_DEBUG.pushTestKillFeed('<img src=x onerror="window.__xssTriggered=true">');
                const kf = document.getElementById('kill-feed');
                const sf = document.getElementById('score-feed');
                return {
                    triggered: Boolean(window.__xssTriggered),
                    kfNodes: kf ? kf.querySelectorAll('img,script').length : -1,
                    sfNodes: sf ? sf.querySelectorAll('img,script').length : -1,
                };
            }""")
            assert not xss["triggered"] and xss["kfNodes"] == 0 and xss["sfNodes"] == 0, f"XSS defect: {xss}"
            storage = page.evaluate("() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie })")
            assert storage == {"ls": 0, "ss": 0, "cookie": ""}, f"Storage leak: {storage}"
            report["pillars"]["endless_xss_storage"] = {"endless": endless, "xssImmune": True, "storage": storage}

            ctx.close()

            # PILLAR 10: Two-Tab P2P 1v1 Live Duel Loopback
            if not args.skip_p2p:
                report["pillars"]["p2p_1v1_loopback"] = run_p2p_check(
                    browser, url, console_errors, page_errors, http_errors
                )
                print("[10/10] Two-tab P2P 1v1 live duel loopback PASSED", flush=True)
            else:
                print("[10/10] P2P 1v1 loopback skipped (--skip-p2p)", flush=True)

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

    print("FULL_SUITE_VERIFY_PASSED", flush=True)
    print(json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    main()
