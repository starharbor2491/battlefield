#!/usr/bin/env python3
"""Download and verify CC0/MIT/CC-BY-4.0 3D models, PBR textures, HDRI, and SFX for Battlefield: Iron Horizon."""
import json
import os
import struct
import urllib.parse
import urllib.request
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = Path(__file__).resolve().parent.parent
PUB = ROOT / "public"
MODELS_DIR = PUB / "models"
TEX_DIR = PUB / "textures"
AUDIO_DIR = PUB / "audio"

for d in (MODELS_DIR, TEX_DIR, AUDIO_DIR):
    d.mkdir(parents=True, exist_ok=True)

HEADERS = {"User-Agent": "BattlefieldIronHorizon-AssetFetcher/1.0"}

# Direct verified GLB models (MIT / CC0 / CC-BY-4.0)
GLB_ASSETS = {
    # Rigged animated soldiers
    "soldier_us.glb": "https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/models/gltf/Soldier.glb",
    "soldier_ru.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/modular_men/Swat.glb",
    # Main Battle Tanks (Quaternius CC0)
    "tank_us.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/tank_pack/Tank.glb",
    "tank_ru.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/tank_pack/Tank2.glb",
    # Armored Tactical SUV / Jeep (Kenney CC0)
    "jeep.glb": "https://raw.githubusercontent.com/zuujis-cc0/opengameart-kenney-3d-art/main/car-kit/kenney_car-kit_3.1/Models/GLB%20format/suv.glb",
    "truck.glb": "https://raw.githubusercontent.com/zuujis-cc0/opengameart-kenney-3d-art/main/car-kit/kenney_car-kit_3.1/Models/GLB%20format/truck.glb",
    # Air Power (CC-BY 4.0 via SDRangel)
    "helicopter.glb": "https://raw.githubusercontent.com/srcejon/sdrangel-3d-models/main/helicopter.glb",
    "jet_f15.glb": "https://raw.githubusercontent.com/srcejon/sdrangel-3d-models/main/f15.glb",
    # Weapons & Attachments (MIT / CC0 via zees-games/arena-weapons)
    "weapon_ar.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/carbine.glb",
    "weapon_smg.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/smg.glb",
    "weapon_lmg.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/lmg.glb",
    "weapon_sniper.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/sniper_rifle.glb",
    "weapon_pistol.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/pistol.glb",
    "weapon_rpg.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/rocket_launcher.glb",
    "weapon_rocket.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/rocket_round.glb",
    "weapon_grenade.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/frag_grenade.glb",
    "weapon_holo.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/attachments/holo.glb",
    "weapon_scope.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/attachments/scope_6x.glb",
    "prop_ammo_box.glb": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/models/ammo_box.glb",
    # Tactical Props & Nature (Quaternius CC0)
    "prop_medkit.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/survival_pack/FirstAidKit.glb",
    "prop_radio.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/survival_pack/Radio.glb",
    "prop_crate.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/real_time_strategy_pack/Crate_Stack1.glb",
    "prop_barrel.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/real_time_strategy_pack/Barrel.glb",
    "env_tree1.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/nature_pack/CommonTree_1.glb",
    "env_tree2.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/nature_pack/CommonTree_2.glb",
    "env_tree_dead.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/nature_pack/CommonTree_Dead_1.glb",
    "env_bush.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/nature_pack/Bush_1.glb",
    "env_rock1.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/medieval_village_pack/Rock_1.glb",
    "env_rock2.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/medieval_village_pack/Rock_2.glb",
    "env_watchtower.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/modular_medieval_buildings_pack/WatchTowerWRoof.glb",
    "env_building1.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/buildings_pack_3/2Story_Wide_Mat.glb",
    "env_building2.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/buildings_pack_3/2Story_Balcony_Mat.glb",
    "env_building3.glb": "https://raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/buildings_pack_3/1Story_Mat.glb",
}

# Real CC0/MIT audio layers from zees-games/arena-weapons
AUDIO_ASSETS = {
    "rifle_attack.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/rifle/attack_0.ogg",
    "rifle_body.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/rifle/body_0.ogg",
    "rifle_tail.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/rifle/tail_outdoor_0.ogg",
    "rifle_far.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/rifle/far_0.ogg",
    "smg_attack.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/smg/attack_0.ogg",
    "smg_body.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/smg/body_0.ogg",
    "smg_tail.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/smg/tail_outdoor_0.ogg",
    "sniper_attack.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/sniper/attack_0.ogg",
    "sniper_body.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/sniper/body_0.ogg",
    "sniper_tail.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/sniper/tail_outdoor_0.ogg",
    "sniper_bolt_back.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/sniper/cue_bolt_back_0.ogg",
    "sniper_bolt_fwd.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/sniper/cue_bolt_fwd_0.ogg",
    "pistol_attack.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/pistol/attack_0.ogg",
    "pistol_body.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/pistol/body_0.ogg",
    "pistol_tail.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/addons/fc_weapons/assets/sounds/pistol/tail_outdoor_0.ogg",
    "lmg_fire.ogg": "https://raw.githubusercontent.com/zees-games/arena-weapons/main/assets-src/user-sounds/machinegun_fire.ogg",
}

POLYHAVEN_TEXTURES = {
    "grass": "aerial_grass_rock",
    "mud": "aerial_mud_1",
    "asphalt": "asphalt_03",
    "concrete": "concrete_wall_008",
    "brick": "red_brick_03",
}

POLYHAVEN_HDRI = "abandoned_tank_farm_01"

POLYHAVEN_MODELS = [
    "concrete_road_barrier",
    "wooden_military_crate",
    "Barrel_01",
    "boulder_01",
]


def download_file(url: str, dest: Path) -> tuple[str, bool, str]:
    if dest.exists() and dest.stat().st_size > 512:
        return (dest.name, True, f"cached ({dest.stat().st_size // 1024} KB)")
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = resp.read()
        if len(data) < 256:
            return (dest.name, False, f"too small ({len(data)} bytes)")
        dest.write_bytes(data)
        return (dest.name, True, f"{len(data) // 1024} KB")
    except Exception as e:
        return (dest.name, False, str(e))


def fetch_polyhaven_json(asset_id: str) -> dict:
    req = urllib.request.Request(f"https://api.polyhaven.com/files/{asset_id}", headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode())


def inspect_glb(path: Path) -> dict:
    """Parse GLB JSON chunk to extract nodes, animations, meshes, and rough vertex bounds."""
    raw = path.read_bytes()
    if raw[:4] != b"glTF":
        return {"error": "Not a valid GLB (missing glTF magic)"}
    magic, version, total_len = struct.unpack("<4sII", raw[:12])
    chunk_len, chunk_type = struct.unpack("<II", raw[12:20])
    if chunk_type != 0x4E4F534A:
        return {"error": "First chunk not JSON"}
    gltf = json.loads(raw[20 : 20 + chunk_len].decode("utf-8"))
    nodes = [n.get("name", f"node_{i}") for i, n in enumerate(gltf.get("nodes", []))]
    anims = [a.get("name", f"anim_{i}") for i, a in enumerate(gltf.get("animations", []))]
    # Compute global min/max across POSITION accessors
    mins = [1e9, 1e9, 1e9]
    maxs = [-1e9, -1e9, -1e9]
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            pos_idx = prim.get("attributes", {}).get("POSITION")
            if pos_idx is not None:
                acc = gltf["accessors"][pos_idx]
                if "min" in acc and "max" in acc:
                    for i in range(3):
                        mins[i] = min(mins[i], acc["min"][i])
                        maxs[i] = max(maxs[i], acc["max"][i])
    size = [round(maxs[i] - mins[i], 3) for i in range(3)] if mins[0] < 1e8 else None
    return {
        "kb": round(len(raw) / 1024, 1),
        "meshes": len(gltf.get("meshes", [])),
        "materials": len(gltf.get("materials", [])),
        "skins": len(gltf.get("skins", [])),
        "animations": anims,
        "nodes_sample": nodes[:20],
        "bounds_min": [round(x, 3) for x in mins] if mins[0] < 1e8 else None,
        "bounds_max": [round(x, 3) for x in maxs] if mins[0] < 1e8 else None,
        "raw_extent": size,
    }


def main():
    tasks = []
    for name, url in GLB_ASSETS.items():
        tasks.append((url, MODELS_DIR / name))
    for name, url in AUDIO_ASSETS.items():
        tasks.append((url, AUDIO_DIR / name))

    # Resolve Poly Haven textures
    for alias, ph_id in POLYHAVEN_TEXTURES.items():
        try:
            meta = fetch_polyhaven_json(ph_id)
            for ch, suffix in [("Diffuse", "diff"), ("nor_gl", "nor"), ("Rough", "rough")]:
                u = (
                    meta.get(ch, {}).get("1k", {}).get("jpg", {}).get("url")
                    or meta.get(ch, {}).get("1k", {}).get("png", {}).get("url")
                )
                if u:
                    ext = ".jpg" if u.endswith(".jpg") else ".png"
                    tasks.append((u, TEX_DIR / f"{alias}_{suffix}{ext}"))
        except Exception as e:
            print(f"[WARN] PolyHaven tex {ph_id}: {e}")

    # Resolve Poly Haven HDRI
    try:
        meta = fetch_polyhaven_json(POLYHAVEN_HDRI)
        u = meta.get("hdri", {}).get("1k", {}).get("hdr", {}).get("url")
        if u:
            tasks.append((u, TEX_DIR / "env_sky.hdr"))
    except Exception as e:
        print(f"[WARN] PolyHaven HDRI {POLYHAVEN_HDRI}: {e}")

    # Resolve Poly Haven glTF models (including textures + bin inside subfolders)
    for ph_model in POLYHAVEN_MODELS:
        try:
            meta = fetch_polyhaven_json(ph_model)
            gltf_entry = meta.get("gltf", {}).get("1k", {}).get("gltf", {})
            main_url = gltf_entry.get("url")
            if main_url:
                subdir = MODELS_DIR / "ph" / ph_model
                tasks.append((main_url, subdir / f"{ph_model}_1k.gltf"))
                for rel_path, inc_info in gltf_entry.get("include", {}).items():
                    tasks.append((inc_info["url"], subdir / rel_path))
        except Exception as e:
            print(f"[WARN] PolyHaven model {ph_model}: {e}")

    print(f"Downloading {len(tasks)} assets...")
    failures = []
    with ThreadPoolExecutor(max_workers=10) as ex:
        futs = {ex.submit(download_file, u, d): (u, d) for u, d in tasks}
        for f in as_completed(futs):
            name, ok, msg = f.result()
            status = "OK  " if ok else "FAIL"
            print(f"  [{status}] {name:38s} {msg}")
            if not ok:
                failures.append((name, msg))

    # Inspect all downloaded GLBs
    report = {}
    for glb in sorted(MODELS_DIR.glob("*.glb")):
        report[glb.name] = inspect_glb(glb)
    (ROOT / "scripts" / "model_report.json").write_text(json.dumps(report, indent=2))
    print(f"\nWrote scripts/model_report.json for {len(report)} GLBs. Failures: {len(failures)}")
    if failures:
        for n, m in failures:
            print("  FAILURE:", n, m)


if __name__ == "__main__":
    main()
