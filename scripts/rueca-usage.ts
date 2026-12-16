// Diagnóstico (2026-12-15, pregunta del usuario): ¿usa Maléfica la Rueca? Cuenta en partidas vs
// Juan: veces que le entra en la mano, que la juega, que la descarta, y Poder ganado con ella
// (líneas "Rueca: … gana N de Poder." del registro de la partida).
// Uso: npx tsx scripts/rueca-usage.ts [partidas] [arquetipo: combo|ninguno]
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled, playbookOptions } from '../src/core/ai/intent/playbook';
import type { GameState } from '../src/core/types';

const N = Number(process.argv[2] ?? 10);
const arch = process.argv[3];
setPlaybookEnabled(['maleficent']);
if (arch) playbookOptions.archetypeOverride.maleficent = arch === 'ninguno' ? null : 'combo';

const tot = { drawn: 0, played: 0, discarded: 0, payouts: 0, power: 0, turnsInPlay: 0 };
for (let g = 0; g < N; g++) {
  let s: GameState = createInitialState({
    player1: { villainId: 'maleficent', isAI: true, name: 'mal' }, player2: { villainId: 'jhon', isAI: true, name: 'jhon' },
    startingPlayerIndex: (g % 2) as 0 | 1, seed: 1 + g,
  });
  const rueca = Object.values(s.allCards).find(c => c.defId.startsWith('mal_v_rueca') && c.ownerId === s.players[0].id)!.instId;
  const where = (st: GameState) => {
    const p = st.players[0];
    if (p.handInstIds.includes(rueca)) return 'mano';
    if (p.villainDiscardInstIds.includes(rueca)) return 'descarte';
    if (Object.values(p.locationStates).some(ls => ls.villainCardInstIds.includes(rueca))) return 'juego';
    return 'mazo';
  };
  if (where(s) === 'mano') tot.drawn++;
  for (let step = 0; step < 3000 && !s.winner; step++) {
    const before = where(s);
    if (s.players[s.currentPlayerIndex].id === s.players[0].id && s.turnPhase === 'MOVE' && before === 'juego') tot.turnsInPlay++;
    const logLen = s.log.length;
    const { final } = runAIStep(s);
    if (final === s && !final.winner) break;
    const after = where(final);
    if (after === 'mano' && before !== 'mano') tot.drawn++;
    if (after === 'juego' && before === 'mano') tot.played++;
    if (after === 'descarte' && before === 'mano') tot.discarded++;
    for (const line of final.log.slice(logLen)) {
      const m = /Rueca: .* gana (\d+) de Poder/.exec(typeof line === 'string' ? line : (line as { text?: string }).text ?? '');
      if (m) { tot.payouts++; tot.power += Number(m[1]); }
    }
    s = final;
  }
}
console.log(`Rueca · arquetipo ${arch ?? 'del plugin'} · ${N} partidas vs Juan`);
console.log(`Entró en la mano: ${tot.drawn} · jugada: ${tot.played} · descartada desde la mano: ${tot.discarded}`);
console.log(`Turnos de Maléfica con la Rueca en juego: ${tot.turnsInPlay} · veces que pagó: ${tot.payouts} · Poder ganado: ${tot.power}`);
