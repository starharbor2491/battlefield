import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACTIVE_MAP,
  ARCHIPELAGO_BRIDGES,
  CLASSES,
  CUSTOM_GADGET_IDS,
  GADGET_DEFS,
  HQ_SPAWNS,
  ISLAND_DEFS,
  LAUNCHER_WEAPON_IDS,
  LEVOLUTION_TOWER_POS,
  MAPS,
  MAP_HALF,
  MAP_ORDER,
  NAVAL_BERTHS,
  OBJECTIVES,
  PRIMARY_WEAPON_IDS,
  WEAPONS,
  setActiveMap,
} from '../src/game/Config.ts';

test('all 3 maps satisfy structural geometry, bridge graph, and spawn invariants', () => {
  assert.deepEqual(MAP_ORDER, ['iron_archipelago', 'frostbite_fjord', 'crimson_canyon']);

  for (const mapId of MAP_ORDER) {
    const def = MAPS[mapId];
    assert.ok(def, `Missing MapDef for ${mapId}`);
    assert.equal(def.id, mapId);

    // 7 distinct objectives A..G inside map bounds
    assert.equal(def.objectives.length, 7, `${mapId} must define 7 objectives`);
    assert.deepEqual(
      def.objectives.map((o) => o.id),
      ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    );
    for (const obj of def.objectives) {
      assert.ok(Math.abs(obj.x) < MAP_HALF && Math.abs(obj.z) < MAP_HALF, `${mapId} obj ${obj.id} out of bounds`);
      assert.ok(obj.radius > 0 && obj.radius <= 60, `${mapId} obj ${obj.id} invalid radius ${obj.radius}`);
    }

    assert.ok(
      def.levolutionObjIdx >= 0 && def.levolutionObjIdx < def.objectives.length,
      `${mapId} levolutionObjIdx out of range`
    );

    // Every bridge connects 2 distinct valid islands on this map
    const islandIds = new Set(def.islands.map((i) => i.id));
    assert.equal(islandIds.size, def.islands.length, `${mapId} has duplicate island IDs`);
    for (const isl of def.islands) {
      assert.ok(isl.rx > 0 && isl.rz > 0 && isl.plateauY > 0, `${mapId} island ${isl.id} invalid dimensions`);
    }
    for (const [id, from, to] of def.bridgePairs) {
      assert.notEqual(from, to, `${mapId} bridge ${id} self-loop`);
      assert.ok(islandIds.has(from), `${mapId} bridge ${id} invalid 'from' island ${from}`);
      assert.ok(islandIds.has(to), `${mapId} bridge ${id} invalid 'to' island ${to}`);
    }

    // HQ spawns & naval berths in bounds
    for (const team of ['US', 'RU'] as const) {
      const hq = def.hqSpawns[team];
      assert.ok(Math.abs(hq.x) < MAP_HALF && Math.abs(hq.z) < MAP_HALF, `${mapId} ${team} HQ out of bounds`);
      const nb = def.navalBerths[team];
      for (const slot of [nb.pier, nb.patrolBoat, nb.warship, nb.submarine]) {
        assert.ok(Math.abs(slot.x) < MAP_HALF && Math.abs(slot.z) < MAP_HALF, `${mapId} ${team} naval berth OOB`);
      }
    }
  }
});

test('setActiveMap synchronizes all exported live map views cleanly across all 3 maps', () => {
  for (const mapId of [...MAP_ORDER, 'iron_archipelago' as const]) {
    const def = setActiveMap(mapId);
    assert.equal(ACTIVE_MAP.id, mapId);
    assert.equal(def.id, mapId);
    assert.equal(ISLAND_DEFS.length, def.islands.length);
    assert.equal(ARCHIPELAGO_BRIDGES.length, def.bridgePairs.length);
    assert.equal(OBJECTIVES.length, def.objectives.length);
    assert.equal(HQ_SPAWNS.US.x, def.hqSpawns.US.x);
    assert.equal(NAVAL_BERTHS.RU.warship.z, def.navalBerths.RU.warship.z);
    const lev = def.objectives[def.levolutionObjIdx];
    assert.equal(LEVOLUTION_TOWER_POS.x, lev.x);
    assert.equal(LEVOLUTION_TOWER_POS.z, lev.z);
    for (const br of ARCHIPELAGO_BRIDGES) {
      assert.ok(
        br.halfSpan > 10 && br.deckWidth > 6 && Number.isFinite(br.abutY) && Number.isFinite(br.crownLift),
        `${mapId} bridge ${br.id} degenerate span`
      );
    }
  }
});

test('all classes, loadouts, weapons, and gadgets resolve with valid finite combat stats', () => {
  for (const id of [...PRIMARY_WEAPON_IDS, ...LAUNCHER_WEAPON_IDS]) {
    assert.ok(WEAPONS[id], `Loadout weapon ID ${id} missing from WEAPONS`);
  }
  for (const gid of CUSTOM_GADGET_IDS) {
    assert.ok(GADGET_DEFS[gid], `Gadget ID ${gid} missing from GADGET_DEFS`);
  }
  for (const [id, w] of Object.entries(WEAPONS)) {
    assert.equal(w.id, id);
    assert.ok(Number.isFinite(w.damage) && w.damage > 0, `${id} invalid damage`);
    assert.ok(Number.isFinite(w.rpm) && w.rpm > 0, `${id} invalid rpm`);
    assert.ok(Number.isFinite(w.muzzleVelocity) && w.muzzleVelocity > 0, `${id} invalid muzzleVelocity`);
    assert.ok(w.magSize > 0 && w.reloadTime > 0, `${id} invalid mag/reload`);
  }
  for (const [cid, cls] of Object.entries(CLASSES)) {
    assert.equal(cls.id, cid);
    assert.ok(WEAPONS[cls.primaryWeaponId], `${cid} primary ${cls.primaryWeaponId} missing`);
    assert.ok(WEAPONS[cls.secondaryWeaponId], `${cid} secondary ${cls.secondaryWeaponId} missing`);
    if (cls.defaultLauncherId) assert.ok(WEAPONS[cls.defaultLauncherId], `${cid} launcher ${cls.defaultLauncherId} missing`);
    assert.ok(GADGET_DEFS[cls.gadget.id], `${cid} gadget ${cls.gadget.id} missing`);
  }
});
