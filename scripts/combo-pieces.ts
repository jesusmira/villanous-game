// Diagnóstico (2026-12-11): piezas del "combo perfecto" de Maléfica al empezar cada turno suyo.
// Cuervo en juego · 3+ Maldiciones en mano · Poder para 3 · El Bosque sin Héroes · rival sin
// Destino posible en su próximo turno · puede cerrar las 4 ubicaciones este turno.
// Uso: npx tsx scripts/combo-pieces.ts [partidas] [rival]
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled } from '../src/core/ai/intent/playbook';
import { getCoveredSlotIndices } from '../src/core/engine/slotHelpers';
import { getPlugin } from '../src/core/villains/registry';
import { canFinishThisTurn } from '../src/core/villains/maleficent/playbook';
import { ActionType, CardType } from '../src/core/types';
import type { GameState, PlayerId, VillainId } from '../src/core/types';

const N = Number(process.argv[2] ?? 5);
const rivalV = (process.argv[3] ?? 'jhon') as VillainId;
setPlaybookEnabled(['maleficent']);

/** ¿Tiene el rival alguna casilla de Destino libre en una ubicación a la que pueda ir? */
function rivalCanFate(s: GameState, rival: PlayerId): boolean {
  const p = s.players.find(x => x.id === rival)!;
  return getPlugin(p.villainId).locations.some(loc => {
    if (loc.id === p.pawnLocationId || p.locationStates[loc.id]?.isLocked) return false;
    const covered = getCoveredSlotIndices(s, rival, loc.id);
    return loc.actions.some((a, i) => a.type === ActionType.FATE && !covered.includes(i));
  });
}

const k = { turns: 0, cuervo: 0, curses3: 0, power: 0, bosque: 0, rivalNoFate: 0, all: 0, canFinish: 0 };
let maxCursed = 0;
const cursedHist: Record<number, number> = {};
for (let g = 0; g < N; g++) {
  let s: GameState = createInitialState({
    player1: { villainId: 'maleficent', isAI: true, name: 'mal' }, player2: { villainId: rivalV, isAI: true, name: rivalV },
    startingPlayerIndex: (g % 2) as 0 | 1, seed: 1 + g,
  });
  const me = s.players[0].id, rival = s.players[1].id;
  for (let step = 0; step < 3000 && !s.winner; step++) {
    if (s.players[s.currentPlayerIndex].id === me && s.turnPhase === 'MOVE') {
      const p = s.players[0];
      const curses = p.handInstIds.map(id => s.allCards[id]).filter(c => c?.cardType === CardType.CURSE)
        .map(c => c.baseCost).sort((a, b) => a - b);
      const cuervo = Object.values(p.locationStates).some(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.defId.startsWith('mal_v_cuervo')));
      const pw = curses.length >= 3 && p.power >= curses[0] + curses[1] + curses[2];
      const bosque = p.locationStates.bosque.heroCardInstIds.length === 0;
      const noFate = !rivalCanFate(s, rival);
      const cursed = Object.values(p.locationStates).filter(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.cardType === CardType.CURSE)).length;
      cursedHist[cursed] = (cursedHist[cursed] ?? 0) + 1;
      maxCursed = Math.max(maxCursed, cursed);
      k.turns++; if (cuervo) k.cuervo++; if (curses.length >= 3) k.curses3++; if (pw) k.power++;
      if (bosque) k.bosque++; if (noFate) k.rivalNoFate++;
      if (cuervo && pw && bosque && noFate) k.all++;
      if (canFinishThisTurn(s, me)) k.canFinish++;
    }
    const { final } = runAIStep(s);
    if (final === s && !final.winner) break;
    s = final;
  }
  console.log(`partida ${g + 1}: ganador ${s.winner ? s.players.find(p => p.id === s.winner)?.villainId : 'ninguno'} (ronda ${s.roundNumber})`);
}
const pct = (n: number) => `${n} (${((100 * n) / k.turns).toFixed(0)} %)`;
console.log(`\nTurnos de Maléfica: ${k.turns}`);
console.log(`  Cuervo en juego:            ${pct(k.cuervo)}`);
console.log(`  3+ Maldiciones en la mano:  ${pct(k.curses3)}`);
console.log(`  …y Poder para pagar las 3:  ${pct(k.power)}`);
console.log(`  El Bosque sin Héroes:       ${pct(k.bosque)}`);
console.log(`  Rival sin Destino posible:  ${pct(k.rivalNoFate)}`);
console.log(`  TODAS a la vez:             ${pct(k.all)}`);
console.log(`  Puede cerrar las 4 este turno: ${pct(k.canFinish)}`);
console.log(`  Ubicaciones malditas al empezar turno: ${JSON.stringify(cursedHist)} (máx ${maxCursed})`);
