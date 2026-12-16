// Traza turno a turno de una partida IA vs IA (diagnóstico de duración, 2026-12-09).
// Uso: npx tsx scripts/trace-game.ts villano rival [semilla] [empieza 0|1] [solo]
//   'solo': manual solo para el villano medido (como la prueba rápida); por defecto, los dos.
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled } from '../src/core/ai/intent/playbook';
import { getWinProgress } from '../src/core/ai/intent/context';
import { maleficentPlaybookOptions } from '../src/core/villains/maleficent/playbook';
import type { GameState, VillainId } from '../src/core/types';

const [v, r, seedArg, startArg, modeArg] = process.argv.slice(2) as [VillainId, VillainId, string, string?, string?];
setPlaybookEnabled(modeArg === 'solo' || modeArg === 'solo-base' ? [v] : true); // por defecto los dos con su manual
if (modeArg === 'solo-base') maleficentPlaybookOptions.planBase = true;
let s: GameState = createInitialState({
  player1: { villainId: v, isAI: true, name: v }, player2: { villainId: r, isAI: true, name: r },
  startingPlayerIndex: (Number(startArg ?? 0) as 0 | 1), seed: Number(seedArg ?? 1),
});
const heroes = (st: GameState, i: number) =>
  Object.values(st.players[i].locationStates).reduce((n, ls) => n + ls.heroCardInstIds.length, 0);
for (let step = 0; step < 3000 && !s.winner; step++) {
  const before = s;
  const { final, audit } = runAIStep(s);
  if (final === s && !final.winner) break;
  if (audit) {
    const i = before.players.findIndex(p => p.id === audit.playerId);
    const p0 = before.players[i], p1 = final.players[i];
    console.log(`R${before.roundNumber} ${p0.villainId.padEnd(10)} poder ${p0.power}→${p1.power}  prog ${Math.round(getWinProgress(before, p0.id))}→${Math.round(getWinProgress(final, p0.id))}  héroes ${heroes(before, i)}→${heroes(final, i)}  | ${audit.chosenIntention.name} | ${audit.actionsTaken.map(a => a.label).join(' · ') || '(nada)'}`);
  }
  s = final;
}
console.log('Ganador:', s.winner ? s.players.find(p => p.id === s.winner)?.villainId : 'ninguno', 'ronda', s.roundNumber);
