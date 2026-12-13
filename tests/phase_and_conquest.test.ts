import assert from 'node:assert/strict';
import test from 'node:test';
import type { GamePhase } from '../src/game/Config.ts';
import {
  canTransitionPhase,
  resolvePhaseTransition,
  stepObjectiveCapture,
  stepTicketBleed,
} from '../src/game/GamePhaseMachine.ts';

test('GamePhase statechart forbids illegal transitions and permits valid lifecycle paths', () => {
  // Forbidden illegal transitions
  const illegal: [GamePhase, GamePhase][] = [
    ['LOADING', 'PLAYING'],
    ['LOADING', 'DEPLOY'],
    ['LOADING', 'PAUSED'],
    ['LOADING', 'GAMEOVER'],
    ['MENU', 'PAUSED'],
    ['MENU', 'GAMEOVER'],
    ['DEPLOY', 'GAMEOVER'],
    ['PAUSED', 'GAMEOVER'],
    ['GAMEOVER', 'PLAYING'],
    ['GAMEOVER', 'PAUSED'],
  ];
  for (const [from, to] of illegal) {
    assert.equal(canTransitionPhase(from, to), false, `Expected ${from} -> ${to} to be illegal`);
    assert.throws(() => resolvePhaseTransition(from, to), /Illegal GamePhase transition/);
  }

  // Valid lifecycle flow: LOADING -> MENU -> DEPLOY -> PLAYING -> PAUSED -> PLAYING -> GAMEOVER -> DEPLOY -> MENU
  const flow: GamePhase[] = ['LOADING', 'MENU', 'DEPLOY', 'PLAYING', 'PAUSED', 'PLAYING', 'GAMEOVER', 'DEPLOY', 'MENU'];
  for (let i = 0; i < flow.length - 1; i++) {
    assert.equal(resolvePhaseTransition(flow[i], flow[i + 1]), flow[i + 1]);
  }
});

test('stepObjectiveCapture enforces bounds, contest stalemate, neutralization hysteresis, and single capture trigger', () => {
  // Contested equal forces: zero progress change
  const stalemate = stepObjectiveCapture(20, null, 3, 3, 1.0);
  assert.equal(stalemate.contested, true);
  assert.equal(stalemate.progress, 20);
  assert.equal(stalemate.capturedBy, null);

  // US captures neutral objective from 0 -> 100
  let progress = 0;
  let owner: 'US' | 'RU' | null = null;
  let captureEvents = 0;
  for (let i = 0; i < 150; i++) {
    const r = stepObjectiveCapture(progress, owner, 2, 0, 0.1);
    progress = r.progress;
    owner = r.owner;
    if (r.capturedBy === 'US') captureEvents++;
    assert.ok(progress >= -100 && progress <= 100);
  }
  assert.equal(owner, 'US');
  assert.equal(progress, 100);
  assert.equal(captureEvents, 1, 'Capture event must fire exactly once');

  // RU neutralizes US flag as progress crosses below 8
  const neut = stepObjectiveCapture(10, 'US', 0, 1, 0.5);
  assert.equal(neut.progress, 5);
  assert.equal(neut.owner, null);
  assert.equal(neut.capturedBy, null);
});

test('stepTicketBleed bleeds only the trailing team and preserves fractional remainder', () => {
  // Tied flags: zero bleed
  assert.deepEqual(stepTicketBleed(0.4, 3, 3, 2.0), { bleedTimer: 0.4, loserTeam: null, ticketsLost: 0 });

  // US holds 5 vs RU 2 (flagDiff = +3): 0.9 tickets/sec against RU
  const s1 = stepTicketBleed(0, 5, 2, 1.0);
  assert.equal(s1.ticketsLost, 0);
  assert.ok(Math.abs(s1.bleedTimer - 0.9) < 1e-9);

  const s2 = stepTicketBleed(s1.bleedTimer, 5, 2, 1.0);
  assert.equal(s2.loserTeam, 'RU');
  assert.equal(s2.ticketsLost, 1);
  assert.ok(Math.abs(s2.bleedTimer - 0.8) < 1e-9);

  // RU holds 6 vs US 1 (flagDiff = -5): bleeds US
  const s3 = stepTicketBleed(0, 1, 6, 2.0);
  assert.equal(s3.loserTeam, 'US');
  assert.equal(s3.ticketsLost, 3);
});
