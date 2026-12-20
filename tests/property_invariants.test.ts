import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeFpvDetonationZoom,
  computePlayerIncomingDamage,
  computePvpIncomingDamage,
  computeVehicleEntryHp,
  COYOTE_TIME_SEC,
  ENEMY_FPV_DAMAGE_SCALE,
  evaluateGroundRoadkill,
  findUnsupportedVoxelIndices,
  FPV_DRONE_LIMITS,
  islandEllipseNormSq,
  isVerticalIntervalOverlap,
  JUMP_BUFFER_SEC,
  PLAYER_INCOMING_DAMAGE_SCALE,
  PLAYER_MISSILE_SPEED_MPS,
  quatRotateVec3ToRef,
  scaleFpvOrdnanceDamage,
  segmentIntersectsAABBSlab,
  shouldEnemyOrdnanceMiss,
  shouldPlayerMissileSnapHit,
  stepCoyoteJump,
  stepPlayerFpvKinematics,
  stepPlayerFpvQuaternion,
  stepZeroGSuitKinematics,
  VEHICLE_EXIT_INVULN_SEC,
  VEHICLE_TOGGLE_COOLDOWN_SEC,
} from '../src/game/CombatInvariants.ts';
import {
  getAltitudeGravityScale,
  getSpaceSkyFactor,
  stepZenoBorderCoord,
  stepZenoBorderCoordToRef,
  stepZenoCeiling,
  stepZenoCeilingToRef,
  WEAPONS,
  wrapAnglePi,
  type Team,
  type VehicleType,
} from '../src/game/Config.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('Property: Zeno border & ceiling paradox never overshoot at supersonic speed and ToRef matches allocating variant', () => {
  const rng = mulberry32(0x51a7c0de);
  const borderRef = { next: 0, vel: 0, factor: 1 };
  const ceilRef = { next: 0, vel: 0, factor: 1 };
  let insideBorderHits = 0;
  let inwardBorderHits = 0;
  let insideCeilHits = 0;
  let descendingCeilHits = 0;

  for (let i = 0; i < 500; i++) {
    const limit = 400 + rng() * 2000;
    const start = limit * (0.65 + rng() * 0.25);
    const sign = rng() < 0.5 ? 1 : -1;
    const coord = sign * (rng() * (limit - 0.5));
    const vel = (rng() * 2 - 1) * 1800; // supersonic velocities
    const dt = 0.01 + rng() * 0.05;

    const alloc = stepZenoBorderCoord(coord, vel, dt, start, limit);
    stepZenoBorderCoordToRef(coord, vel, dt, start, limit, borderRef);

    assert.ok(Math.abs(alloc.next - borderRef.next) < 1e-9, 'Border ToRef next diverged');
    assert.ok(Math.abs(alloc.vel - borderRef.vel) < 1e-9, 'Border ToRef vel diverged');
    assert.ok(Math.abs(alloc.factor - borderRef.factor) < 1e-9, 'Border ToRef factor diverged');
    assert.ok(Math.abs(alloc.next) < limit, `Zeno border crossed limit: |${alloc.next}| >= ${limit}`);
    assert.ok(alloc.factor > 0 && alloc.factor <= 1);

    const movingOutward = Math.sign(coord) === Math.sign(vel) && Math.abs(coord) > start;
    if (movingOutward && Math.abs(vel) > 1e-3) {
      insideBorderHits++;
      assert.ok(alloc.factor < 1, 'Expected factor < 1 pushing into Zeno border zone');
      assert.ok(Math.abs(alloc.next) >= Math.abs(coord) - 1e-9, 'Border step must be monotonic toward limit');
    } else if (Math.abs(coord) > start && Math.sign(coord) === -Math.sign(vel) && Math.abs(vel) > 1e-3) {
      inwardBorderHits++;
      assert.equal(alloc.factor, 1, 'Moving back toward center must never be throttled');
    }

    // Ceiling Zeno paradox
    const cLimit = 1200 + rng() * 2800;
    const cStart = cLimit * (0.6 + rng() * 0.25);
    const alt = rng() * (cLimit - 0.5);
    const vy = (rng() * 2 - 1) * 1500;
    const cAlloc = stepZenoCeiling(alt, vy, dt, cStart, cLimit);
    stepZenoCeilingToRef(alt, vy, dt, cStart, cLimit, ceilRef);

    assert.ok(Math.abs(cAlloc.next - ceilRef.next) < 1e-9, 'Ceiling ToRef next diverged');
    assert.ok(Math.abs(cAlloc.vel - ceilRef.vel) < 1e-9, 'Ceiling ToRef vel diverged');
    assert.ok(Math.abs(cAlloc.factor - ceilRef.factor) < 1e-9, 'Ceiling ToRef factor diverged');
    assert.ok(cAlloc.next < cLimit, `Zeno ceiling crossed limit: ${cAlloc.next} >= ${cLimit}`);
    assert.ok(cAlloc.factor > 0 && cAlloc.factor <= 1);

    if (alt > cStart && vy > 1e-3) {
      insideCeilHits++;
      assert.ok(cAlloc.factor < 1);
      assert.ok(cAlloc.next >= alt - 1e-9);
    } else if (alt > cStart && vy < -1e-3) {
      descendingCeilHits++;
      assert.equal(cAlloc.factor, 1, 'Descending from ceiling must never be throttled');
    }
  }

  assert.ok(insideBorderHits >= 30 && inwardBorderHits >= 30);
  assert.ok(insideCeilHits >= 30 && descendingCeilHits >= 30);
});

test('Property: Space darkening & low-G curves are monotonic, bounded, and smooth across [-50m, 5000m]', () => {
  const rng = mulberry32(0x1337babe);
  assert.equal(getSpaceSkyFactor(0), 0);
  assert.equal(getAltitudeGravityScale(0), 1);
  assert.ok(getSpaceSkyFactor(3500) >= 0.99);
  assert.ok(getAltitudeGravityScale(3500) <= 0.25);

  for (let i = 0; i < 300; i++) {
    const y1 = -50 + rng() * 4500;
    const y2 = y1 + rng() * 500;
    const sky1 = getSpaceSkyFactor(y1);
    const sky2 = getSpaceSkyFactor(y2);
    const g1 = getAltitudeGravityScale(y1);
    const g2 = getAltitudeGravityScale(y2);
    assert.ok(sky1 >= 0 && sky1 <= 1 && sky2 >= sky1 - 1e-12, `Sky factor not monotonic: ${sky1} -> ${sky2}`);
    assert.ok(g1 > 0 && g1 <= 1 && g2 > 0 && g2 <= g1 + 1e-12, `Gravity scale not monotonic: ${g1} -> ${g2}`);
  }
});

test('Property: wrapAnglePi always normalizes into [-PI, PI] and preserves sin/cos trig identity', () => {
  const rng = mulberry32(0xabcdef01);
  for (let i = 0; i < 500; i++) {
    const a = (rng() * 2 - 1) * 1000;
    const w = wrapAnglePi(a);
    assert.ok(w >= -Math.PI - 1e-12 && w <= Math.PI + 1e-12, `Wrapped angle out of bounds: ${w}`);
    assert.ok(Math.abs(Math.sin(w) - Math.sin(a)) < 1e-9);
    assert.ok(Math.abs(Math.cos(w) - Math.cos(a)) < 1e-9);
  }
});

test('Property: Player incoming damage is 0 during hidden 3s exit invuln and 0.1x otherwise (never nerfs player outgoing damage)', () => {
  const rng = mulberry32(0xdeadbeef);
  assert.equal(PLAYER_INCOMING_DAMAGE_SCALE, 0.1);
  assert.equal(VEHICLE_EXIT_INVULN_SEC, 3.0);
  assert.equal(VEHICLE_TOGGLE_COOLDOWN_SEC, 1.0);

  let invulnBlocks = 0;
  let scaledHits = 0;
  for (let i = 0; i < 400; i++) {
    const raw = rng() < 0.1 ? -rng() * 50 : rng() * 800;
    const invuln = rng() < 0.35 ? rng() * 3.0 + 0.001 : 0;
    const out = computePlayerIncomingDamage(raw, invuln);
    if (raw <= 0 || invuln > 0) {
      assert.equal(out, 0);
      if (raw > 0 && invuln > 0) invulnBlocks++;
    } else {
      scaledHits++;
      assert.ok(Math.abs(out - raw * 0.1) < 1e-9);
    }
  }
  assert.equal(computePlayerIncomingDamage(Number.NaN, 0), 0);
  assert.equal(computePlayerIncomingDamage(Number.POSITIVE_INFINITY, 0), 0);
  assert.ok(invulnBlocks >= 80 && scaledHits >= 150);

  // 1v1 P2P PvP incoming damage must stay at 1.0x (never 0.1x singleplayer armor), while still honoring exit invuln
  assert.equal(computePvpIncomingDamage(45, 0), 45);
  assert.equal(computePvpIncomingDamage(45, 0.5), 0);
  assert.equal(computePvpIncomingDamage(-10, 0), 0);
  assert.equal(computePvpIncomingDamage(Number.NaN, 0), 0);

  // Outgoing player weapon damage must remain full strength (never mistakenly scaled by 0.1x)
  assert.ok(WEAPONS.m416.damage >= 25, 'M416 outgoing damage regressed');
  assert.ok(WEAPONS.m98b.damage >= 85 && WEAPONS.m98b.damage * WEAPONS.m98b.headshotMult >= 150, 'M98B outgoing damage regressed');
  assert.ok(WEAPONS.knife.damage >= 95 && WEAPONS.knife.category === 'melee');
});

test('Property: 3x vehicle HP boost on player entry is strictly idempotent across repeated re-entries', () => {
  const rng = mulberry32(0x42424242);
  for (let i = 0; i < 400; i++) {
    const baseMax = 150 + Math.floor(rng() * 900);
    const startHp = Math.floor(rng() * (baseMax + 1));
    const first = computeVehicleEntryHp(baseMax, startHp, false, true);
    assert.equal(first.boosted, true);
    assert.equal(first.maxHp, baseMax * 3);
    assert.ok(first.hp >= 0 && first.hp <= first.maxHp);

    // Re-enter 4 more times after random damage -> maxHp MUST remain baseMax * 3, never 9x
    let cur = first;
    for (let r = 0; r < 4; r++) {
      const damaged = Math.max(0, cur.hp - Math.floor(rng() * 150));
      cur = computeVehicleEntryHp(baseMax, damaged, cur.boosted, true);
      assert.equal(cur.maxHp, baseMax * 3);
      assert.equal(cur.hp, damaged);
      assert.equal(cur.boosted, true);
    }
  }
});

test('Property: Enemy ordnance always misses player team; player 500 m/s missiles snap-hit without frame overshoot', () => {
  const rng = mulberry32(0x500500);
  assert.equal(PLAYER_MISSILE_SPEED_MPS, 500);
  const teams: Team[] = ['US', 'RU'];
  for (const shooter of teams) {
    for (const player of teams) {
      assert.equal(shouldEnemyOrdnanceMiss(shooter, player), shooter !== player);
    }
  }

  let snapHits = 0;
  let flyingSteps = 0;
  for (let i = 0; i < 400; i++) {
    let dist = 10 + rng() * 1200;
    const dt = 0.01 + rng() * 0.05; // 20Hz..100Hz frame rates
    let hit = false;
    for (let step = 0; step < 300; step++) {
      if (shouldPlayerMissileSnapHit(dist, PLAYER_MISSILE_SPEED_MPS, dt)) {
        hit = true;
        snapHits++;
        break;
      }
      flyingSteps++;
      const nextDist = dist - PLAYER_MISSILE_SPEED_MPS * dt;
      assert.ok(nextDist > 0.49, `Missile would have overshot target without snap-hit: nextDist=${nextDist}`);
      dist = nextDist;
    }
    assert.equal(hit, true, '500 m/s homing missile failed to reach target within 300 frames');
  }
  assert.ok(snapHits === 400 && flyingSteps > 400);
});

test('Property: Ground vehicle roadkill rules enforce speed thresholds, self-exit grace, and friendly nudge', () => {
  const rng = mulberry32(0x90ad1111);
  const types: VehicleType[] = [
    'jeep',
    'tank',
    'drone_carrier',
    'helicopter',
    'jet',
    'patrol_boat',
    'warship',
    'drone_mothership',
    'submarine',
  ];
  const counts = { ignore: 0, friendly_nudge: 0, lethal: 0, nonLethal: 0 };

  for (let i = 0; i < 2400; i++) {
    const vType = types[Math.floor(rng() * types.length)];
    // Sample both full speed range and focused [4..10] boundary band so non-lethal ramming is densely tested
    const speed = i % 3 === 0 ? 4.0 + rng() * 6.0 : rng() * 50;
    const sameTeam = rng() < 0.35;
    const selfExit = rng() < 0.2;
    const res = evaluateGroundRoadkill(vType, speed, sameTeam, selfExit);

    const isGround = vType === 'jeep' || vType === 'tank' || vType === 'drone_carrier';
    if (!isGround || speed < 5.0 || selfExit) {
      assert.equal(res.kind, 'ignore');
      counts.ignore++;
    } else if (sameTeam) {
      assert.equal(res.kind, 'friendly_nudge');
      counts.friendly_nudge++;
    } else {
      assert.equal(res.kind, 'hit');
      if (vType === 'tank' || vType === 'drone_carrier' || speed >= 8.5) {
        assert.equal(res.lethal, true);
        assert.equal(res.damage, 165);
        counts.lethal++;
      } else {
        assert.equal(res.lethal, false);
        assert.ok(res.damage >= 55 && res.damage <= 118);
        counts.nonLethal++;
      }
    }
  }
  assert.ok(
    counts.ignore >= 500 && counts.friendly_nudge >= 100 && counts.lethal >= 180 && counts.nonLethal >= 25,
    `Insufficient roadkill branch coverage: ${JSON.stringify(counts)}`
  );
});

test('Property: 3D segment vs AABB slab intersection obeys bounds, unit normal, symmetry, and zero false positives', () => {
  const rng = mulberry32(0x3daabb01);
  const out = { t: 0, nx: 0, ny: 0, nz: 0 };
  const rev = { t: 0, nx: 0, ny: 0, nz: 0 };
  let hits = 0;
  let misses = 0;

  for (let i = 0; i < 600; i++) {
    const cx = (rng() * 2 - 1) * 50;
    const cy = (rng() * 2 - 1) * 50;
    const cz = (rng() * 2 - 1) * 50;
    const hx = 0.2 + rng() * 4;
    const hy = 0.2 + rng() * 4;
    const hz = 0.2 + rng() * 4;

    if (i % 2 === 0) {
      // Guaranteed intersecting chord passing through an interior point from outside to outside
      const px = cx + (rng() * 1.6 - 0.8) * hx;
      const py = cy + (rng() * 1.6 - 0.8) * hy;
      const pz = cz + (rng() * 1.6 - 0.8) * hz;
      const dx = rng() * 2 - 1;
      const dy = rng() * 2 - 1;
      const dz = rng() * 2 - 1;
      const len = Math.hypot(dx, dy, dz) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const uz = dz / len;
      const span = Math.hypot(hx, hy, hz) + 5;
      const ax = px - ux * span;
      const ay = py - uy * span;
      const az = pz - uz * span;
      const bx = px + ux * span;
      const by = py + uy * span;
      const bz = pz + uz * span;

      const hit = segmentIntersectsAABBSlab(ax, ay, az, bx, by, bz, cx, cy, cz, hx, hy, hz, out);
      assert.equal(hit, true, 'Chord through interior of AABB must intersect');
      hits++;
      assert.ok(out.t >= 0 && out.t <= 1);
      const nLen = Math.hypot(out.nx, out.ny, out.nz);
      assert.ok(Math.abs(nLen - 1) < 1e-9, `Normal must be unit length, got ${nLen}`);
      assert.ok(out.nx * ux + out.ny * uy + out.nz * uz <= 1e-6);
      const ix = ax + (bx - ax) * out.t;
      const iy = ay + (by - ay) * out.t;
      const iz = az + (bz - az) * out.t;
      assert.ok(Math.abs(ix - cx) <= hx + 1e-6);
      assert.ok(Math.abs(iy - cy) <= hy + 1e-6);
      assert.ok(Math.abs(iz - cz) <= hz + 1e-6);

      const revHit = segmentIntersectsAABBSlab(bx, by, bz, ax, ay, az, cx, cy, cz, hx, hy, hz, rev);
      assert.equal(revHit, true, 'Reversed intersecting chord must also hit');
    } else {
      const offset = hx + 0.5 + rng() * 10;
      const ax = cx + offset;
      const bx = cx + offset + rng() * 5;
      const ay = cy + (rng() * 2 - 1) * 10;
      const by = cy + (rng() * 2 - 1) * 10;
      const az = cz + (rng() * 2 - 1) * 10;
      const bz = cz + (rng() * 2 - 1) * 10;
      const hit = segmentIntersectsAABBSlab(ax, ay, az, bx, by, bz, cx, cy, cz, hx, hy, hz, out);
      assert.equal(hit, false, 'Segment strictly outside +X slab must not intersect');
      misses++;
    }
  }

  // Degenerate zero-length segment inside box must still produce a valid unit normal
  assert.equal(segmentIntersectsAABBSlab(0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, out), true);
  assert.ok(Math.abs(Math.hypot(out.nx, out.ny, out.nz) - 1) < 1e-9);
  assert.ok(hits === 300 && misses === 300);
});

test('Property: Coyote time (120ms) and jump input buffer (110ms) honor exact timing windows without double-jumping', () => {
  const rng = mulberry32(0xc0707e01);

  let s = stepCoyoteJump(true, false, false, false, 0, 0, 0.016);
  assert.equal(s.triggered, false);
  assert.equal(s.coyoteTimer, COYOTE_TIME_SEC);
  s = stepCoyoteJump(false, false, false, false, s.coyoteTimer, s.jumpBufferTimer, 0.08);
  assert.equal(s.triggered, false);
  s = stepCoyoteJump(false, false, false, true, s.coyoteTimer, s.jumpBufferTimer, 0.016);
  assert.equal(s.triggered, true, 'Coyote jump 80ms after leaving ledge must trigger');
  assert.equal(s.coyoteTimer, 0);
  const second = stepCoyoteJump(false, false, false, true, s.coyoteTimer, s.jumpBufferTimer, 0.016);
  assert.equal(second.triggered, false, 'Must not double-jump after consuming coyote timer');

  let late = stepCoyoteJump(true, false, false, false, 0, 0, 0.016);
  late = stepCoyoteJump(false, false, false, false, late.coyoteTimer, late.jumpBufferTimer, 0.15);
  late = stepCoyoteJump(false, false, false, true, late.coyoteTimer, late.jumpBufferTimer, 0.016);
  assert.equal(late.triggered, false);

  let buf = stepCoyoteJump(false, false, false, true, 0, 0, 0.016);
  assert.equal(buf.triggered, false);
  assert.equal(buf.jumpBufferTimer, JUMP_BUFFER_SEC);
  buf = stepCoyoteJump(false, false, false, false, buf.coyoteTimer, buf.jumpBufferTimer, 0.07);
  assert.equal(buf.triggered, false);
  buf = stepCoyoteJump(true, false, false, false, buf.coyoteTimer, buf.jumpBufferTimer, 0.016);
  assert.equal(buf.triggered, true, 'Buffered jump 70ms before landing must fire on touchdown');

  // Randomized 1,000-step multi-tick trajectory fuzzing:
  // Invariant: between leaving the ground and landing again, AT MOST 1 jump may ever trigger,
  // and timers always remain in [0, COYOTE_TIME_SEC] / [0, JUMP_BUFFER_SEC] with zero NaN.
  let coyote = 0;
  let jBuf = 0;
  let grounded = true;
  let jumpsSinceAirborne = 0;
  let totalFuzzJumps = 0;
  for (let tick = 0; tick < 1000; tick++) {
    const dt = 0.008 + rng() * 0.04;
    if (grounded && rng() < 0.22) {
      grounded = false;
      jumpsSinceAirborne = 0;
    } else if (!grounded && rng() < 0.18) {
      grounded = true;
      jumpsSinceAirborne = 0;
    }
    const pressed = rng() < 0.35;
    const res = stepCoyoteJump(grounded, false, false, pressed, coyote, jBuf, dt);
    assert.ok(res.coyoteTimer >= 0 && res.coyoteTimer <= COYOTE_TIME_SEC + 1e-12);
    assert.ok(res.jumpBufferTimer >= 0 && res.jumpBufferTimer <= JUMP_BUFFER_SEC + 1e-12);
    coyote = res.coyoteTimer;
    jBuf = res.jumpBufferTimer;
    if (res.triggered) {
      totalFuzzJumps++;
      if (!grounded) {
        jumpsSinceAirborne++;
        assert.ok(jumpsSinceAirborne <= 1, `Double jump detected on airborne episode at tick ${tick}`);
      }
      grounded = false;
      jumpsSinceAirborne = 1;
    }
  }
  assert.ok(totalFuzzJumps > 20, `Expected fuzz trajectory to exercise real jumps, got ${totalFuzzJumps}`);

  let swimClears = 0;
  for (let i = 0; i < 200; i++) {
    const swim = rng() < 0.5;
    const para = !swim;
    const r = stepCoyoteJump(rng() < 0.5, swim, para, rng() < 0.5, rng() * 0.2, rng() * 0.2, 0.016);
    assert.equal(r.triggered, false);
    assert.equal(r.coyoteTimer, 0);
    assert.equal(r.jumpBufferTimer, 0);
    swimClears++;
  }
  assert.equal(swimClears, 200);
});

test('Property: Realistic scope discipline — no fake sniper/overlay scopes on non-scoped guns; ADS reduces bloom cleanly', () => {
  const scopedIds = Object.values(WEAPONS)
    .filter((w) => w.isScoped)
    .map((w) => w.id);
  // Only weapons with genuine mounted optics (sniper M98B / none for iron-sight weapons) may enable isScoped
  for (const id of scopedIds) {
    assert.ok(id === 'm98b', `Non-sniper weapon ${id} must not enable fake scope overlay`);
  }
  for (const w of Object.values(WEAPONS)) {
    if (w.category === 'melee') continue;
    assert.ok(w.adsSpread <= w.hipSpread, `${w.id}: ADS spread must tighten bloom vs hip spread`);
    assert.ok(w.reloadTime <= 2.4, `${w.id}: reload speed must remain halved (<= 2.4s), got ${w.reloadTime}`);
  }
});

test('Property: UTG-style direct FPV drone kinematics preserve pitch/bank/speed invariants under random steering', () => {
  const rng = mulberry32(0xf00df00d);
  const st = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    aimYaw: 0,
    aimPitch: 0,
    speed: FPV_DRONE_LIMITS.DEFAULT_SPEED,
  };

  // Fuzz 600 steps across varied frame rates, mouse deltas, A/D yaw, and W/S throttle
  for (let i = 0; i < 600; i++) {
    const dt = 0.008 + rng() * 0.04;
    const dmx = (rng() - 0.5) * 280;
    const dmy = (rng() - 0.5) * 240;
    const keyTurn = rng() < 0.33 ? -1 : rng() < 0.66 ? 1 : 0;
    const up = rng() < 0.35;
    const down = !up && rng() < 0.35;
    stepPlayerFpvKinematics(st, { dmx, dmy, keyTurn, up, down, invY: 1 }, dt);

    assert.ok(Number.isFinite(st.yaw) && Number.isFinite(st.pitch) && Number.isFinite(st.roll));
    assert.ok(
      Math.abs(st.aimPitch) <= FPV_DRONE_LIMITS.MAX_PITCH_RAD + 1e-9,
      `aimPitch out of bounds: ${st.aimPitch}`
    );
    assert.ok(
      Math.abs(st.pitch) <= FPV_DRONE_LIMITS.MAX_PITCH_RAD + 1e-6,
      `pitch out of bounds: ${st.pitch}`
    );
    assert.ok(
      Math.abs(st.roll) <= FPV_DRONE_LIMITS.MAX_BANK_RAD + 1e-6,
      `bank roll out of bounds: ${st.roll}`
    );
    assert.ok(
      st.speed >= FPV_DRONE_LIMITS.MIN_SPEED - 1e-9 && st.speed <= FPV_DRONE_LIMITS.MAX_SPEED + 1e-9,
      `speed out of bounds: ${st.speed}`
    );
  }

  // Deterministic directional checks: right turn banks negative roll, W boosts to MAX_SPEED, S brakes to MIN_SPEED, neutral relaxes toward DEFAULT_SPEED
  const turnSt = { yaw: 0, pitch: 0, roll: 0, aimYaw: 0, aimPitch: 0, speed: FPV_DRONE_LIMITS.DEFAULT_SPEED };
  for (let i = 0; i < 40; i++) {
    stepPlayerFpvKinematics(turnSt, { dmx: 30, dmy: -20, keyTurn: 1, up: true, down: false, invY: 1 }, 0.025);
  }
  assert.ok(turnSt.yaw > 1.5, `Expected positive yaw on right turn, got ${turnSt.yaw}`);
  assert.ok(turnSt.pitch > 0.4, `Expected climb pitch on negative mouse dmy, got ${turnSt.pitch}`);
  assert.ok(turnSt.roll < -0.1, `Expected negative right-bank roll, got ${turnSt.roll}`);
  assert.ok(turnSt.speed > 150, `Expected W throttle to approach MAX_SPEED (185 m/s), got ${turnSt.speed}`);

  // Neutral throttle relaxation back toward DEFAULT_SPEED (105 m/s)
  for (let i = 0; i < 160; i++) {
    stepPlayerFpvKinematics(turnSt, { dmx: 0, dmy: 0, keyTurn: 0, up: false, down: false, invY: 1 }, 0.025);
  }
  assert.ok(
    Math.abs(turnSt.speed - FPV_DRONE_LIMITS.DEFAULT_SPEED) < 1.2,
    `Expected neutral speed to relax to ${FPV_DRONE_LIMITS.DEFAULT_SPEED}, got ${turnSt.speed}`
  );
  assert.ok(Math.abs(turnSt.roll) < 0.02, `Expected wings to level after stopping turn, got ${turnSt.roll}`);
});

test('Property: ICBM carrier roadkill obeys lethal heavy-armor threshold, friendly nudge, and self-exit grace', () => {
  const slow = evaluateGroundRoadkill('icbm_carrier', 4.9, false, false);
  assert.equal(slow.kind, 'ignore');

  const hit = evaluateGroundRoadkill('icbm_carrier', 5.2, false, false);
  assert.equal(hit.kind, 'hit');
  if (hit.kind === 'hit') {
    assert.equal(hit.lethal, true, 'Heavy ICBM TEL moving >= 5 m/s must be lethal on enemy impact');
    assert.equal(hit.damage, 165);
  }

  const friendly = evaluateGroundRoadkill('icbm_carrier', 18.0, true, false);
  assert.equal(friendly.kind, 'friendly_nudge');

  const selfGrace = evaluateGroundRoadkill('icbm_carrier', 18.0, false, true);
  assert.equal(selfGrace.kind, 'ignore');
});

test('Property: Finite vertical hitbox intervals reject overhead/underneath misses and honor exact margin & NaN guards', () => {
  const rng = mulberry32(0x1f2e3d4c);
  // High-flying aircraft above a ground vehicle or flag must NEVER overlap vertically
  assert.equal(isVerticalIntervalOverlap(0, 4.5, 85, 88, 0.4), false);
  assert.equal(isVerticalIntervalOverlap(-30, -24, 0, 2.2, 0.5), false);
  // Exact touch and margin overlap
  assert.equal(isVerticalIntervalOverlap(10, 14, 14.3, 18, 0.35), true);
  assert.equal(isVerticalIntervalOverlap(10, 14, 14.4, 18, 0.35), false);
  // Non-finite inputs must always reject safely
  assert.equal(isVerticalIntervalOverlap(NaN, 5, 0, 5, 1), false);
  assert.equal(isVerticalIntervalOverlap(0, Infinity, 0, 5, 1), false);

  for (let i = 0; i < 600; i++) {
    const a0 = (rng() - 0.5) * 200;
    const a1 = a0 + rng() * 12;
    const b0 = (rng() - 0.5) * 200;
    const b1 = b0 + rng() * 12;
    const margin = rng() * 2;
    const actual = isVerticalIntervalOverlap(a0, a1, b0, b1, margin);
    const expected = a1 + margin >= b0 && a0 - margin <= b1;
    assert.equal(actual, expected);
    // Strict symmetry
    assert.equal(isVerticalIntervalOverlap(b0, b1, a0, a1, margin), actual);
  }
});

test('Property: Unrestricted 3D quaternion FPV drone continuously loops past ±90° through inverted and back upright', () => {
  const st = { qx: 0, qy: 0, qz: 0, qw: 1, speed: FPV_DRONE_LIMITS.DEFAULT_SPEED, bankRoll: 0 };
  const up = { x: 0, y: 1, z: 0 };
  const fwd = { x: 0, y: 0, z: 1 };
  let minUpY = 1;
  let reachedInverted = false;
  let sawDownwardNose = false;
  let sawUpwardNoseAfterInverted = false;

  // Continuous downward pitch mouse input (dmy > 0) for full 360° vertical loop!
  // Each step rotates by dmy * 0.0024 = 0.096 rad (~5.5 deg) -> ~66 steps for 360 deg.
  for (let i = 0; i < 66; i++) {
    stepPlayerFpvQuaternion(st, { dmx: 0, dmy: 40, keyTurn: 0, up: true, down: false, invY: 1 }, 0.016);
    const norm = Math.hypot(st.qx, st.qy, st.qz, st.qw);
    assert.ok(Math.abs(norm - 1) < 1e-6, `Quaternion must stay unit length, got ${norm}`);
    const q = { x: st.qx, y: st.qy, z: st.qz, w: st.qw };
    quatRotateVec3ToRef(q, 0, 1, 0, up);
    quatRotateVec3ToRef(q, 0, 0, 1, fwd);
    if (up.y < minUpY) minUpY = up.y;
    if (fwd.y < -0.9) sawDownwardNose = true;
    if (up.y < -0.9) reachedInverted = true;
    if (reachedInverted && fwd.y > 0.9) sawUpwardNoseAfterInverted = true;
  }

  assert.equal(sawDownwardNose, true, 'Continuous dmy > 0 must pitch nose straight down');
  assert.equal(reachedInverted, true, `Must smoothly pass -90° into inverted flight (minUpY=${minUpY})`);
  assert.equal(sawUpwardNoseAfterInverted, true, 'Must continue smoothly out of inverted into looking up');
  assert.ok(up.y > 0.85, `Full 360° vertical loop must return near upright, got up.y=${up.y}`);
});

test('Property: Odyssey 9 Zero-G suit 6-DOF kinematics allow unrestricted flips, Q/E roll, and strict chamber bounds', () => {
  const bounds = { minX: -12, maxX: 12, minY: 4195, maxY: 4208, minZ: -16, maxZ: 16 };
  const st = { px: 0, py: 4200, pz: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  const up = { x: 0, y: 1, z: 0 };
  const right = { x: 1, y: 0, z: 0 };

  // 1. Pitch continuously past -90° into full inverted upside-down view
  for (let i = 0; i < 34; i++) {
    stepZeroGSuitKinematics(
      st,
      { dmx: 0, dmy: 40, invY: 1, moveFwd: 0, moveRight: 0, moveUp: 0, rollInput: 0, boost: false },
      bounds,
      0.016
    );
  }
  quatRotateVec3ToRef({ x: st.qx, y: st.qy, z: st.qz, w: st.qw }, 0, 1, 0, up);
  assert.ok(up.y < -0.8, `Zero-G camera must flip fully upside-down with no pitch clamp, got up.y=${up.y}`);

  // 2. Roll via Q/E rotates local right vector cleanly
  const prevRightY = quatRotateVec3ToRef({ x: st.qx, y: st.qy, z: st.qz, w: st.qw }, 1, 0, 0, right).y;
  for (let i = 0; i < 20; i++) {
    stepZeroGSuitKinematics(
      st,
      { dmx: 0, dmy: 0, invY: 1, moveFwd: 1, moveRight: 0.5, moveUp: 1, rollInput: 1, boost: true },
      bounds,
      0.02
    );
  }
  const rolledRightY = quatRotateVec3ToRef({ x: st.qx, y: st.qy, z: st.qz, w: st.qw }, 1, 0, 0, right).y;
  assert.ok(Math.abs(rolledRightY - prevRightY) > 0.3, 'Q/E roll must visibly tilt local right axis');

  // 3. Random extreme thrust & mouse inputs never escape ZeroGChamberBounds or produce NaN
  const rng = mulberry32(0x2011ca7e);
  for (let i = 0; i < 500; i++) {
    stepZeroGSuitKinematics(
      st,
      {
        dmx: (rng() - 0.5) * 90,
        dmy: (rng() - 0.5) * 90,
        invY: 1,
        moveFwd: rng() * 2 - 1,
        moveRight: rng() * 2 - 1,
        moveUp: rng() * 2 - 1,
        rollInput: rng() * 2 - 1,
        boost: rng() > 0.5,
      },
      bounds,
      0.025
    );
    assert.ok(Number.isFinite(st.px) && st.px >= bounds.minX - 1e-6 && st.px <= bounds.maxX + 1e-6);
    assert.ok(Number.isFinite(st.py) && st.py >= bounds.minY - 1e-6 && st.py <= bounds.maxY + 1e-6);
    assert.ok(Number.isFinite(st.pz) && st.pz >= bounds.minZ - 1e-6 && st.pz <= bounds.maxZ + 1e-6);
  }
});

test('Property: Voxel structural integrity BFS detects floating roof collapse accurately', () => {
  // Build a 5x4x5 hollow building: 4 corner pillars up to y=2 + full solid roof slab at y=3
  const nx = 5, ny = 4, nz = 5;
  const cells = new Uint8Array(nx * ny * nz);
  const idx = (x: number, y: number, z: number) => y * nx * nz + z * nx + x;
  const corners: [number, number][] = [[0, 0], [4, 0], [0, 4], [4, 4]];

  for (const [cx, cz] of corners) {
    for (let y = 0; y < 3; y++) cells[idx(cx, y, cz)] = 1;
  }
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) cells[idx(x, 3, z)] = 4;
  }

  // Intact building: zero unsupported voxels
  assert.deepEqual(findUnsupportedVoxelIndices(cells, nx, ny, nz), []);

  // Sever 3 of 4 corner pillars at ground layer y=0: remaining 1 pillar still anchors the entire roof + 3 hanging stubs!
  cells[idx(0, 0, 0)] = 0;
  cells[idx(4, 0, 0)] = 0;
  cells[idx(0, 0, 4)] = 0;
  assert.deepEqual(findUnsupportedVoxelIndices(cells, nx, ny, nz), []);

  // Sever the 4th and final ground-layer pillar at (4, 0, 4): entire roof (25) + upper pillar stubs (8) must collapse!
  cells[idx(4, 0, 4)] = 0;
  const detached = findUnsupportedVoxelIndices(cells, nx, ny, nz);
  assert.equal(detached.length, 25 + 8, `Expected 33 detached floating voxels, got ${detached.length}`);
  for (const d of detached) {
    assert.ok(d >= nx * nz, 'No ground-layer voxel should ever be marked unsupported');
  }
});

test('Property: Enemy FPV ordnance scales to exact 0.1x while player/friendly FPV keeps 1.0x damage', () => {
  assert.equal(ENEMY_FPV_DAMAGE_SCALE, 0.1);
  for (const raw of [0, 50, 260, 420, 680]) {
    assert.ok(Math.abs(scaleFpvOrdnanceDamage(raw, true) - raw * 0.1) < 1e-9);
    assert.equal(scaleFpvOrdnanceDamage(raw, false), raw);
  }
  assert.equal(scaleFpvOrdnanceDamage(-50, true), 0);
  assert.equal(scaleFpvOrdnanceDamage(NaN, true), 0);
});

test('Property: FPV post-detonation camera zooms out significantly & monotonically with higher pullback for cluster strikes', () => {
  const s0 = computeFpvDetonationZoom(0, false);
  const s1 = computeFpvDetonationZoom(1, false);
  const c0 = computeFpvDetonationZoom(0, true);
  const c1 = computeFpvDetonationZoom(1, true);

  assert.ok(s0.backDist >= 25 && s1.backDist >= 70, `Single FPV zoom-out must pull far back, got ${s0.backDist}->${s1.backDist}`);
  assert.ok(c1.backDist > s1.backDist && c1.liftY > s1.liftY, 'Cluster strike must pull back even farther than single FPV');

  let prevDist = -1;
  let prevLift = -1;
  for (let i = 0; i <= 20; i++) {
    const z = computeFpvDetonationZoom(i / 20, false);
    assert.ok(z.backDist >= prevDist && z.liftY >= prevLift, 'Detonation zoom-out must be monotonic');
    prevDist = z.backDist;
    prevLift = z.liftY;
  }
});

test('Property: islandEllipseNormSq accurately tests rotated island ellipses for nuclear obliteration', () => {
  // Center is always 0
  assert.equal(islandEllipseNormSq(100, -200, 100, -200, 80, 50, 0.7, 1.0), 0);
  // Boundary along unrotated major/minor axes equals 1.0
  assert.ok(Math.abs(islandEllipseNormSq(180, -200, 100, -200, 80, 50, 0, 1.0) - 1.0) < 1e-9);
  assert.ok(Math.abs(islandEllipseNormSq(100, -150, 100, -200, 80, 50, 0, 1.0) - 1.0) < 1e-9);
  // Margin scale > 1 expands containment smoothly
  assert.ok(islandEllipseNormSq(190, -200, 100, -200, 80, 50, 0, 1.2) < 1.0);
  assert.ok(islandEllipseNormSq(300, -200, 100, -200, 80, 50, 0, 1.2) > 1.0);
  // 90-degree rotated ellipse swaps rx & rz
  const rot90 = Math.PI * 0.5;
  assert.ok(islandEllipseNormSq(0, 75, 0, 0, 80, 40, rot90, 1.0) < 1.0);
  assert.ok(islandEllipseNormSq(75, 0, 0, 0, 80, 40, rot90, 1.0) > 1.0);
});



