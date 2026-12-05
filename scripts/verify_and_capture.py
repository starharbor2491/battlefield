#!/usr/bin/env python3
"""
Automated Playwright WebGL Verification & Multi-View Screenshot Harness for Battlefield: Iron Horizon.
Boots `vite preview`, loads the production build in headless Chromium with WebGL2,
verifies zero console/page/404 errors, exercises every Battlefield system, and saves crisp 1280x720 screenshots.
"""
import json
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
ITER_NAME = sys.argv[1] if len(sys.argv) > 1 else "iter_1"
OUT_DIR = Path("/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/a24d8785-23c6-46b8-836b-c978555b76f4/screenshots") / ITER_NAME
OUT_DIR.mkdir(parents=True, exist_ok=True)


def main():
    port = 4173
    srv = subprocess.Popen(
        ["npx", "vite", "preview", "--port", str(port), "--host", "127.0.0.1", "--strictPort"],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    time.sleep(2.0)

    console_errors = []
    console_warnings = []
    page_errors = []
    failed_requests = []
    report = {"iteration": ITER_NAME, "shots": [], "telemetry": {}}

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=True,
                args=[
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                    "--disable-dev-shm-usage",
                ],
            )
            page = browser.new_page(viewport={"width": 1280, "height": 720})

            def on_console(msg):
                if msg.type == "error":
                    console_errors.append(msg.text)
                elif msg.type == "warning" and ("shader" in msg.text.lower() or "compile" in msg.text.lower() or "webgl" in msg.text.lower() or "failed" in msg.text.lower()):
                    console_warnings.append(msg.text)

            page.on("console", on_console)
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "response",
                lambda resp: failed_requests.append(f"{resp.status} {resp.url}")
                if resp.status >= 400 and "fonts.googleapis" not in resp.url
                else None,
            )

            page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded", timeout=30000)

            page.wait_for_function(
                "() => window.__BF_DEBUG && window.__BF_DEBUG.getState().phase === 'MENU'",
                timeout=90000,
            )

            # Switch to explicit deterministic frame-stepping so SwiftShader software WebGL never starves Playwright IPC!
            page.evaluate("() => window.__BF_DEBUG.setRenderLoopActive(false)")

            def snap(filename, sim_sec=0.15):
                page.evaluate(f"() => {{ window.__BF_DEBUG.advanceSim({sim_sec}); window.__BF_DEBUG.stepRender(1); }}")
                page.wait_for_timeout(120)
                path = OUT_DIR / filename
                page.screenshot(path=str(path), animations="disabled", timeout=90000)
                report["shots"].append(str(path))
                print(f"  [SNAP] {filename}", flush=True)

            # 1. Main Title Menu over Live 32P Battle (Caspian Valley sun, forest, bridge & Comm Tower!)
            snap("01_main_menu.png", sim_sec=0.4)
            report["telemetry"]["menu_state"] = page.evaluate("() => window.__BF_DEBUG.getState()")

            # 2. Tactical Topographic Deployment Map Screen
            page.evaluate("() => window.__BF_DEBUG.goDeploy()")
            snap("02_deploy_map.png", sim_sec=0.2)

            # 3. Infantry Combat (Assault M416 viewmodel w/ clear holo optic & gloved hands overlooking Armored Bridge C + Comm Tower E!)
            page.evaluate("""() => {
                window.__BF_DEBUG.deploy('assault', 'HQ_US');
                window.__BF_DEBUG.teleport(-52, -22, 1.15, -0.05);
                window.__BF_DEBUG.advanceSim(0.65);
                window.__BF_DEBUG.healPlayer();
                window.__BF_DEBUG.spawnDemoExplosion(8, -2);
                window.__BF_DEBUG.fireOnce();
            }""")
            snap("03_infantry_combat.png", sim_sec=0.04)
            report["telemetry"]["infantry_state"] = page.evaluate("() => window.__BF_DEBUG.getState()")

            # 4. Recon 6x Sniper Scope View overlooking Armored Bridge & Comm Tower!
            page.evaluate("""() => {
                window.__BF_DEBUG.deploy('recon', 'HQ_US');
                window.__BF_DEBUG.teleport(-56, -28, 1.05, -0.075);
                window.__BF_DEBUG.setAds(true);
            }""")
            snap("04_sniper_scope.png", sim_sec=0.12)
            page.evaluate("() => window.__BF_DEBUG.setAds(false)")

            # 5. M1A2 Abrams Tank 3rd-Person Armored Combat
            page.evaluate("""() => {
                window.__BF_DEBUG.enterVehicleByType('tank', false);
                window.__BF_DEBUG.spawnDemoExplosion(-6, -4);
            }""")
            snap("05_tank_3rd_person.png", sim_sec=0.06)

            # 6. M1A2 Abrams 1st-Person Gunner Ballistic Optic HUD (Daylight + True White-Hot FLIR Thermal!)
            page.evaluate("""() => {
                window.__BF_DEBUG.clearDebris();
                window.__BF_DEBUG.enterVehicleByType('tank', true);
                window.__BF_DEBUG.setTankThermal(false);
            }""")
            snap("06_tank_gunner_optic.png", sim_sec=0.08)

            page.evaluate("""() => {
                window.__BF_DEBUG.setTankThermal(true);
                window.__BF_DEBUG.spawnDemoExplosion(-14, -5);
            }""")
            snap("06b_tank_flir_optic.png", sim_sec=0.06)
            page.evaluate("() => window.__BF_DEBUG.setTankThermal(false)")

            # 7. Armored Tactical Jeep 3rd-Person View
            page.evaluate("""() => {
                window.__BF_DEBUG.clearDebris();
                window.__BF_DEBUG.enterVehicleByType('jeep', false);
            }""")
            snap("07_jeep_3rd_person.png", sim_sec=0.08)

            # 8. AH-1Z Attack Helicopter Flight over Caspian Valley!
            page.evaluate("""() => {
                window.__BF_DEBUG.clearDebris();
                window.__BF_DEBUG.enterVehicleByType('helicopter', false);
            }""")
            snap("08_helicopter_flight.png", sim_sec=0.10)

            # 9. Levolution 45m Comm Tower Mid-Collapse from Tree-Free Paved Highway Broadside Vista!
            page.evaluate("""() => {
                window.__BF_DEBUG.clearDebris();
                window.__BF_DEBUG.exitVehicle();
                window.__BF_DEBUG.healPlayer();
                window.__BF_DEBUG.teleport(88, 42, 0.14, -0.26);
                window.__BF_DEBUG.triggerLevolution();
                window.__BF_DEBUG.advanceSim(1.45);
                window.__BF_DEBUG.healPlayer();
            }""")
            snap("09_levolution_collapse.png", sim_sec=0.06)

            # 10. Full 32-Combatant Scoreboard over Live Active Battlefield (after skirmish progression!)
            page.evaluate("""() => {
                window.__BF_DEBUG.advanceSim(6.5);
                window.__BF_DEBUG.healPlayer();
                window.__BF_DEBUG.toggleScoreboard(true);
            }""")
            snap("10_scoreboard.png", sim_sec=0.04)
            report["telemetry"]["final_state"] = page.evaluate("() => window.__BF_DEBUG.getState()")

            browser.close()
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except Exception:
            srv.kill()

        report["console_errors"] = console_errors
        report["console_warnings"] = console_warnings
        report["page_errors"] = page_errors
        report["failed_requests"] = failed_requests
        report_path = OUT_DIR / "report.json"
        report_path.write_text(json.dumps(report, indent=2))
        print("\n=== VERIFICATION SUMMARY ===")
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
