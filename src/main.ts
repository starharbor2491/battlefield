import { BattlefieldGame } from './game/Game';

async function bootstrap() {
  const canvas = document.getElementById('renderCanvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #renderCanvas element');
  }
  const game = new BattlefieldGame(canvas);
  await game.init();
}

bootstrap().catch((err) => {
  console.error('[Battlefield] Fatal bootstrap error:', err);
  const status = document.getElementById('loading-status');
  if (status) {
    status.textContent = `INITIALIZATION ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
});
