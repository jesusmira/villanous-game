// Diagnóstico (2026-12-15, pregunta del usuario): ¿cuántas veces le sale El Cuervo a Maléfica y
// cuántas lo usa? Cuenta, en partidas vs Juan: veces que entra en la mano, que se juega, que se
// descarta desde la mano, y acciones del Cuervo ya en juego.
// Uso: npx tsx scripts/raven-usage.ts [partidas] [arquetipo: combo|ninguno]
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled, playbookOptions } from '../src/core/ai/intent/playbook';
import type { GameState } from '../src/core/types';

const N = Number(process.argv[2] ?? 10);
const arch = process.argv[3];
setPlaybookEnabled(['maleficent']);
if (arch) playbookOptions.archetypeOverride.maleficent = arch === 'ninguno' ? null : 'combo';

const tot = { games: 0, drawn: 0, played: 0, discarded: 0, uses: 0, gamesWithRaven: 0, turnsInPlay: 0, turnsInHand: 0 };
for (let g = 0; g < N; g++) {
  let s: GameState = createInitialState({
    player1: { villainId: 'maleficent', isAI: true, name: 'mal' }, player2: { villainId: 'jhon', isAI: true, name: 'jhon' },
    startingPlayerIndex: (g % 2) as 0 | 1, seed: 1 + g,
  });
  const raven = Object.values(s.allCards).find(c => c.defId.startsWith('mal_v_cuervo') && c.ownerId === s.players[0].id)!.instId;
  const where = (st: GameState) => {
    const p = st.players[0];
    if (p.handInstIds.includes(raven)) return 'mano';
    if (p.villainDiscardInstIds.includes(raven)) return 'descarte';
    if (Object.values(p.locationStates).some(ls => ls.villainCardInstIds.includes(raven))) return 'juego';
    return 'mazo';
  };
  let seen = where(s) === 'mano';
  if (seen) tot.drawn++;
  for (let step = 0; step < 3000 && !s.winner; step++) {
    const before = where(s);
    const usedBefore = s.players[0].ravenUsedThisTurn;
    if (s.players[s.currentPlayerIndex].id === s.players[0].id && s.turnPhase === 'MOVE') {
      if (before === 'juego') tot.turnsInPlay++;
      if (before === 'mano') tot.turnsInHand++;
    }
    const { final } = runAIStep(s);
    if (final === s && !final.winner) break;
    const after = where(final);
    if (after === 'mano' && before !== 'mano') { tot.drawn++; seen = true; }
    if (after === 'juego' && before === 'mano') tot.played++;
    if (after === 'descarte' && before === 'mano') tot.discarded++;
    // ravenUsedThisTurn se pone a true al usarlo y se limpia al cambiar de turno.
    if (!usedBefore && final.players[0].ravenUsedThisTurn) tot.uses++;
    s = final;
  }
  tot.games++;
  if (seen) tot.gamesWithRaven++;
}
console.log(`Arquetipo: ${arch ?? 'el del plugin'} · ${tot.games} partidas vs Juan`);
console.log(`Partidas en que le salió El Cuervo: ${tot.gamesWithRaven}`);
console.log(`Veces que entró en la mano: ${tot.drawn} · jugado: ${tot.played} · descartado desde la mano: ${tot.discarded}`);
console.log(`Turnos de Maléfica con El Cuervo en la mano: ${tot.turnsInHand} · en juego: ${tot.turnsInPlay} · acciones del Cuervo usadas: ${tot.uses}`);
