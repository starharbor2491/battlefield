import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeVehicleEntryHp,
  isDomainAtCap,
  JUPITER_THRESHOLDS,
  stepJupiterEncounterPhase,
  VEHICLE_CAPS,
  type JupiterPhase,
} from '../src/game/CombatInvariants.ts';
import type { GamePhase, VehicleType } from '../src/game/Config.ts';
import {
  ALLOWED_PHASE_TRANSITIONS,
  canTransitionPhase,
  resolvePhaseTransition,
} from '../src/game/GamePhaseMachine.ts';

const ALL_GAME_PHASES: readonly GamePhase[] = ['LOADING', 'MENU', 'DEPLOY', 'PLAYING', 'PAUSED', 'GAMEOVER'];

test('Formal BFS Model Check: GamePhaseMachine reachability, deadlock freedom, liveness, and safety', () => {
  // 1. BFS reachability from LOADING
  const visited = new Set<GamePhase>(['LOADING']);
  const queue: GamePhase[] = ['LOADING'];
  let legalEdgeCount = 0;

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const nexts = ALLOWED_PHASE_TRANSITIONS[cur];
    const nonSelf = nexts.filter((n) => n !== cur);
    assert.ok(nonSelf.length > 0, `Deadlock detected in GamePhase state: ${cur}`);
    for (const next of nexts) {
      legalEdgeCount++;
      assert.equal(canTransitionPhase(cur, next), true);
      assert.equal(resolvePhaseTransition(cur, next), next);
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  for (const phase of ALL_GAME_PHASES) {
    assert.ok(visited.has(phase), `Unreachable GamePhase from LOADING: ${phase}`);
  }

  // 2. Safety: every pair outside ALLOWED_PHASE_TRANSITIONS must reject & throw
  let illegalPairCount = 0;
  for (const from of ALL_GAME_PHASES) {
    for (const to of ALL_GAME_PHASES) {
      if (!ALLOWED_PHASE_TRANSITIONS[from].includes(to)) {
        illegalPairCount++;
        assert.equal(canTransitionPhase(from, to), false);
        assert.throws(() => resolvePhaseTransition(from, to), /Illegal GamePhase transition/);
      }
    }
  }

  // 3. Liveness: from EVERY reachable state, both PLAYING and MENU are reachable in finite steps
  function canReach(start: GamePhase, goal: GamePhase): boolean {
    const seen = new Set<GamePhase>([start]);
    const q: GamePhase[] = [start];
    while (q.length > 0) {
      const s = q.shift()!;
      if (s === goal) return true;
      for (const n of ALLOWED_PHASE_TRANSITIONS[s]) {
        if (!seen.has(n)) {
          seen.add(n);
          q.push(n);
        }
      }
    }
    return false;
  }

  for (const phase of ALL_GAME_PHASES) {
    assert.equal(canReach(phase, 'PLAYING'), true, `Liveness failure: ${phase} cannot reach PLAYING`);
    assert.equal(canReach(phase, 'MENU'), true, `Liveness failure: ${phase} cannot reach MENU`);
  }

  // Non-vacuous coverage checks
  assert.ok(legalEdgeCount >= 18, `Expected >=18 legal edges, got ${legalEdgeCount}`);
  assert.ok(illegalPairCount >= 10, `Expected >=10 illegal pairs verified, got ${illegalPairCount}`);
});

test('Formal BFS Model Check: JupiterKeis encounter statechart safety, hysteresis, liveness, and deadlock freedom', () => {
  interface JupAbstractState {
    phase: JupiterPhase;
    altBand: number; // 0: <740, 1: [740,920), 2: [920,1600), 3: [1600,1950), 4: >=1950
    approachBand: number; // 0: 0.0, 1: 0.3, 2: 0.6
    keisAlive: number; // 0 or 5
    playerAlive: boolean;
    cooldownPos: boolean;
  }

  const ALT_SAMPLES = [300, 820, 1200, 1700, 2200];
  const APPROACH_SAMPLES = [0.0, 0.3, 0.6];

  const keyOf = (s: JupAbstractState): string =>
    `${s.phase}|${s.altBand}|${s.approachBand}|${s.keisAlive}|${s.playerAlive ? 1 : 0}|${s.cooldownPos ? 1 : 0}`;

  const start: JupAbstractState = {
    phase: 'dormant',
    altBand: 0,
    approachBand: 0,
    keisAlive: 0,
    playerAlive: true,
    cooldownPos: false,
  };

  const visited = new Map<string, JupAbstractState>([[keyOf(start), start]]);
  const phasesReached = new Set<JupiterPhase>(['dormant']);
  const flagCounts = {
    reset: 0,
    activate: 0,
    spawnWave: 0,
    spawnBoss: 0,
    victory: 0,
  };
  let transitionsChecked = 0;

  const queue: JupAbstractState[] = [start];

  const applyEnvAndStep = (s: JupAbstractState, env: Partial<JupAbstractState>): JupAbstractState => {
    const pre: JupAbstractState = { ...s, ...env };
    const alt = ALT_SAMPLES[pre.altBand];
    const approach = APPROACH_SAMPLES[pre.approachBand];
    const cooldown = pre.cooldownPos ? 5.0 : 0.0;
    const tx = stepJupiterEncounterPhase(pre.phase, alt, approach, pre.keisAlive, pre.playerAlive, cooldown);
    transitionsChecked++;

    // Safety 1: At most one side-effect action fires on any step
    const activeFlags =
      (tx.shouldReset ? 1 : 0) +
      (tx.shouldActivate ? 1 : 0) +
      (tx.shouldSpawnWave ? 1 : 0) +
      (tx.shouldSpawnBoss ? 1 : 0) +
      (tx.shouldCelebrateVictory ? 1 : 0);
    assert.ok(activeFlags <= 1, `Multiple mutually-exclusive Jupiter actions fired: ${JSON.stringify(tx)}`);

    // Safety 2: Earth altitude (< SPACE_RESET_ALT) always resets to dormant with zero spawns
    if (alt < JUPITER_THRESHOLDS.SPACE_RESET_ALT) {
      assert.equal(tx.phase, 'dormant');
      assert.equal(tx.shouldReset, pre.phase !== 'dormant');
      assert.equal(tx.shouldActivate, false);
      assert.equal(tx.shouldSpawnWave, false);
      assert.equal(tx.shouldSpawnBoss, false);
      assert.equal(tx.shouldCelebrateVictory, false);
    }

    // Safety 3: Hysteresis band [740, 920) never activates dormant and never resets active phases
    if (alt >= JUPITER_THRESHOLDS.SPACE_RESET_ALT && alt < JUPITER_THRESHOLDS.SPACE_TRIGGER_ALT) {
      if (pre.phase === 'dormant') {
        assert.equal(tx.phase, 'dormant');
        assert.equal(tx.shouldActivate, false);
      } else {
        assert.equal(tx.shouldReset, false);
      }
    }

    // Safety 4: Never spawn waves or boss while player is dead
    if (!pre.playerAlive) {
      assert.equal(tx.shouldSpawnWave, false);
      assert.equal(tx.shouldSpawnBoss, false);
    }

    if (tx.shouldReset) flagCounts.reset++;
    if (tx.shouldActivate) flagCounts.activate++;
    if (tx.shouldSpawnWave) flagCounts.spawnWave++;
    if (tx.shouldSpawnBoss) flagCounts.spawnBoss++;
    if (tx.shouldCelebrateVictory) flagCounts.victory++;

    const next: JupAbstractState = {
      phase: tx.phase,
      altBand: pre.altBand,
      approachBand: tx.shouldReset ? 0 : tx.shouldActivate ? 1 : pre.approachBand,
      keisAlive: tx.shouldReset ? 0 : tx.shouldSpawnWave || tx.shouldSpawnBoss ? 5 : pre.keisAlive,
      playerAlive: pre.playerAlive,
      cooldownPos: tx.shouldReset ? false : tx.shouldCelebrateVictory ? true : pre.cooldownPos,
    };
    return next;
  };

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const actions: Partial<JupAbstractState>[] = [
      { altBand: Math.min(4, cur.altBand + 1) },
      { altBand: Math.max(0, cur.altBand - 1) },
      { altBand: 0 }, // Dive directly back to Earth
      { approachBand: Math.min(2, cur.approachBand + 1) },
      { keisAlive: 0 }, // Player destroys all Keis
      { playerAlive: !cur.playerAlive },
      { cooldownPos: false }, // Victory cooldown elapses
    ];

    for (const act of actions) {
      const next = applyEnvAndStep(cur, act);
      phasesReached.add(next.phase);
      const k = keyOf(next);
      if (!visited.has(k)) {
        visited.set(k, next);
        queue.push(next);
      }
    }
  }

  // Reachability of all 5 phases
  for (const p of ['dormant', 'approaching', 'wave1', 'boss', 'victory'] as JupiterPhase[]) {
    assert.ok(phasesReached.has(p), `Jupiter phase unreachable: ${p}`);
  }

  // Liveness: from EVERY visited state, diving to Earth (<740m) resets cleanly to dormant in 1 step
  for (const s of visited.values()) {
    const resetStep = stepJupiterEncounterPhase(s.phase, 300, 0, s.keisAlive, s.playerAlive, 0);
    assert.equal(resetStep.phase, 'dormant');
    assert.equal(resetStep.shouldReset, s.phase !== 'dormant');
  }

  // Liveness: full cycle dormant -> approaching -> wave1 -> boss -> victory -> wave1 (endless escalation)
  const p1 = stepJupiterEncounterPhase('dormant', 1000, 0, 0, true, 0);
  assert.equal(p1.phase, 'approaching');
  assert.equal(p1.shouldActivate, true);
  const p2 = stepJupiterEncounterPhase(p1.phase, 1500, 0.55, 0, true, 0);
  assert.equal(p2.phase, 'wave1');
  assert.equal(p2.shouldSpawnWave, true);
  const p3 = stepJupiterEncounterPhase(p2.phase, 1800, 0.8, 0, true, 0);
  assert.equal(p3.phase, 'boss');
  assert.equal(p3.shouldSpawnBoss, true);
  const p4 = stepJupiterEncounterPhase(p3.phase, 1800, 0.9, 0, true, 0);
  assert.equal(p4.phase, 'victory');
  assert.equal(p4.shouldCelebrateVictory, true);
  const p5 = stepJupiterEncounterPhase(p4.phase, 1800, 0.9, 0, true, 0);
  assert.equal(p5.phase, 'wave1');
  assert.equal(p5.shouldSpawnWave, true);

  // Exact threshold boundary + NaN safety assertions (740 / 920 / 1600 / 1950 / NaN)
  assert.equal(stepJupiterEncounterPhase('wave1', 739.99, 0.5, 3, true, 0).shouldReset, true);
  assert.equal(stepJupiterEncounterPhase('wave1', 740, 0.5, 3, true, 0).shouldReset, false);
  assert.equal(stepJupiterEncounterPhase('dormant', 919.99, 0, 0, true, 0).shouldActivate, false);
  assert.equal(stepJupiterEncounterPhase('dormant', 920, 0, 0, true, 0).shouldActivate, true);
  assert.equal(stepJupiterEncounterPhase('approaching', 1949.99, 0.519, 0, true, 0).shouldSpawnWave, false);
  assert.equal(stepJupiterEncounterPhase('approaching', 1950, 0.0, 0, true, 0).shouldSpawnWave, true);
  assert.equal(stepJupiterEncounterPhase('approaching', 1200, 0.52, 0, true, 0).shouldSpawnWave, true);
  assert.equal(stepJupiterEncounterPhase('victory', 1599.99, 0.9, 0, true, 0).shouldSpawnWave, false);
  assert.equal(stepJupiterEncounterPhase('victory', 1600, 0.9, 0, true, 0).shouldSpawnWave, true);
  const nanReset = stepJupiterEncounterPhase('boss', Number.NaN, 0.9, 1, true, 0);
  assert.equal(nanReset.phase, 'dormant');
  assert.equal(nanReset.shouldReset, true);

  // Non-vacuous coverage assertions
  assert.ok(visited.size >= 80, `Expected >=80 reachable Jupiter states, got ${visited.size}`);
  assert.ok(transitionsChecked >= 500, `Expected >=500 checked transitions, got ${transitionsChecked}`);
  assert.ok(flagCounts.reset > 0 && flagCounts.activate > 0 && flagCounts.spawnWave > 0 && flagCounts.spawnBoss > 0 && flagCounts.victory > 0);
});

test('Formal Bounded Statechart: Vehicle 3x player HP boost idempotency & air/sea domain caps', () => {
  const baseHps = [280, 380, 420, 650];
  let checkedBoostStates = 0;

  for (const baseMax of baseHps) {
    // Exhaustively explore sequences of (player enter, AI enter, damage, heal) up to depth 5
    interface VState {
      hp: number;
      maxHp: number;
      boosted: boolean;
    }
    const init: VState = { hp: baseMax, maxHp: baseMax, boosted: false };
    const seen = new Set<string>();
    const q: { s: VState; depth: number }[] = [{ s: init, depth: 0 }];

    while (q.length > 0) {
      const { s, depth } = q.shift()!;
      const k = `${s.hp}|${s.maxHp}|${s.boosted ? 1 : 0}`;
      if (seen.has(k) || depth > 5) continue;
      seen.add(k);
      checkedBoostStates++;

      // Safety invariants on every reachable vehicle HP state
      assert.ok(s.hp >= 0 && s.hp <= s.maxHp, `HP out of bounds: ${s.hp}/${s.maxHp}`);
      assert.ok(s.maxHp === baseMax || s.maxHp === baseMax * 3, `Illegal maxHp multiplier: ${s.maxHp} (base ${baseMax})`);
      assert.equal(s.boosted, s.maxHp === baseMax * 3);

      const nexts: VState[] = [
        computeVehicleEntryHp(baseMax, s.hp, s.boosted, true),
        computeVehicleEntryHp(baseMax, s.hp, s.boosted, false),
        { hp: Math.max(0, s.hp - 120), maxHp: s.maxHp, boosted: s.boosted },
        { hp: Math.min(s.maxHp, s.hp + 90), maxHp: s.maxHp, boosted: s.boosted },
      ];
      for (const n of nexts) {
        q.push({ s: n, depth: depth + 1 });
      }
    }
  }
  assert.ok(checkedBoostStates >= 40, `Expected >=40 distinct vehicle HP states explored, got ${checkedBoostStates}`);

  // Exhaustive domain cap grid verification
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
  let cappedCount = 0;
  let uncappedCount = 0;
  for (const t of types) {
    for (let jets = 0; jets <= 5; jets++) {
      for (let helis = 0; helis <= 5; helis++) {
        for (let naval = 0; naval <= 10; naval++) {
          const capped = isDomainAtCap(t, jets, helis, naval);
          if (capped) cappedCount++;
          else uncappedCount++;
          if (t === 'jet') assert.equal(capped, jets >= VEHICLE_CAPS.MAX_LIVE_JETS);
          else if (t === 'helicopter') assert.equal(capped, helis >= VEHICLE_CAPS.MAX_LIVE_HELIS);
          else if (t === 'patrol_boat' || t === 'warship' || t === 'drone_mothership' || t === 'submarine') {
            assert.equal(capped, naval >= VEHICLE_CAPS.MAX_LIVE_NAVAL);
          } else {
            assert.equal(capped, false, `Ground vehicle ${t} must never be domain-capped`);
          }
        }
      }
    }
  }
  assert.ok(cappedCount > 500 && uncappedCount > 500);
});
