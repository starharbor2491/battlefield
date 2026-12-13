import type { GamePhase, Team } from './Config';

/** Explicit legal GamePhase transition graph (eliminates silent illegal states like LOADING -> PLAYING). */
export const ALLOWED_PHASE_TRANSITIONS: Readonly<Record<GamePhase, readonly GamePhase[]>> = {
  LOADING: ['MENU'],
  MENU: ['MENU', 'DEPLOY', 'PLAYING'],
  DEPLOY: ['DEPLOY', 'MENU', 'PLAYING', 'PAUSED'],
  PLAYING: ['PLAYING', 'DEPLOY', 'PAUSED', 'GAMEOVER', 'MENU'],
  PAUSED: ['PAUSED', 'PLAYING', 'DEPLOY', 'MENU'],
  GAMEOVER: ['GAMEOVER', 'DEPLOY', 'MENU'],
};

export function canTransitionPhase(from: GamePhase, to: GamePhase): boolean {
  return ALLOWED_PHASE_TRANSITIONS[from].includes(to);
}

export function resolvePhaseTransition(from: GamePhase, to: GamePhase): GamePhase {
  if (!canTransitionPhase(from, to)) {
    throw new Error(`Illegal GamePhase transition: ${from} -> ${to}`);
  }
  return to;
}

export interface CaptureStepResult {
  progress: number;
  owner: Team | null;
  capturedBy: Team | null;
  contested: boolean;
}

/**
 * Pure Conquest objective capture step:
 * - Scales capture rate by troop advantage (max 3x advantage bonus).
 * - Clamps progress strictly to [-100, 100].
 * - Neutralizes owner when |progress| drops below 8.
 */
export function stepObjectiveCapture(
  progress: number,
  owner: Team | null,
  usCount: number,
  ruCount: number,
  dt: number
): CaptureStepResult {
  const contested = usCount > 0 && ruCount > 0;
  const diff = usCount - ruCount;
  if (diff === 0 || dt <= 0) {
    return { progress, owner, capturedBy: null, contested };
  }
  const rate = Math.sign(diff) * (10 + Math.min(3, Math.abs(diff) - 1) * 5.5);
  const nextProgress = Math.max(-100, Math.min(100, progress + rate * dt));

  if (nextProgress >= 100 && owner !== 'US') {
    return { progress: nextProgress, owner: 'US', capturedBy: 'US', contested };
  }
  if (nextProgress <= -100 && owner !== 'RU') {
    return { progress: nextProgress, owner: 'RU', capturedBy: 'RU', contested };
  }
  if (Math.abs(nextProgress) < 8 && owner !== null) {
    return { progress: nextProgress, owner: null, capturedBy: null, contested };
  }
  return { progress: nextProgress, owner, capturedBy: null, contested };
}

export interface TicketBleedResult {
  bleedTimer: number;
  loserTeam: Team | null;
  ticketsLost: number;
}

/** Pure Conquest majority ticket bleed calculation (losing team bleeds at 0.30 * |flagDiff| tickets/sec). */
export function stepTicketBleed(bleedTimer: number, usFlags: number, ruFlags: number, dt: number): TicketBleedResult {
  const flagDiff = usFlags - ruFlags;
  if (flagDiff === 0 || dt <= 0) {
    return { bleedTimer, loserTeam: null, ticketsLost: 0 };
  }
  const nextTimer = bleedTimer + dt * Math.abs(flagDiff) * 0.30;
  if (nextTimer >= 1.0) {
    const ticketsLost = Math.floor(nextTimer);
    return {
      bleedTimer: nextTimer - ticketsLost,
      loserTeam: flagDiff > 0 ? 'RU' : 'US',
      ticketsLost,
    };
  }
  return { bleedTimer: nextTimer, loserTeam: null, ticketsLost: 0 };
}
