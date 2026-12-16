// Diagnóstico (2026-12-11): ¿sirve tapar el Destino del rival? Maléfica IA vs Juan IA.
// Mide, en los turnos de Juan: cuántos empieza con Destino tapado en Nottingham, cuántos hace
// Destino, y cuánto dura cada tapón de Nottingham (turnos de Juan) y cómo se pierde.
// Uso: npx tsx scripts/fate-block.ts [partidas]
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled, openFateSlots } from '../src/core/ai/intent/playbook';
import type { GameState } from '../src/core/types';

const N = Number(process.argv[2] ?? 5);
setPlaybookEnabled(['maleficent']);
const NOTT = 'jhon_nottingham';

let jhonTurns = 0, jhonFates = 0, turnsBlocked = 0, turnsZeroOpen = 0;
const lifetimes: number[] = [];
const removedBy: Record<string, number> = {};
const blockerHeroes: Record<string, number> = {};

for (let g = 0; g < N; g++) {
  let s: GameState = createInitialState({
    player1: { villainId: 'maleficent', isAI: true, name: 'mal' }, player2: { villainId: 'jhon', isAI: true, name: 'jhon' },
    startingPlayerIndex: (g % 2) as 0 | 1, seed: 1 + g,
  });
  const jhonId = s.players[1].id;
  let blockedSince: number | null = null; // nº de turnos de Juan con tapón vigente
  for (let step = 0; step < 3000 && !s.winner; step++) {
    const nottBefore = s.players[1].locationStates[NOTT].heroCardInstIds;
    const { final, audit } = runAIStep(s);
    if (final === s && !final.winner) break;
    if (audit?.playerId === jhonId) {
      jhonTurns++;
      if (nottBefore.length > 0) turnsBlocked++;
      if (openFateSlots(s, jhonId) === 0) turnsZeroOpen++;
      if (audit.actionsTaken.some(a => a.label.startsWith('Destino'))) jhonFates++;
      if (blockedSince !== null) blockedSince++;
    }
    const nottAfter = final.players[1].locationStates[NOTT].heroCardInstIds;
    if (nottBefore.length === 0 && nottAfter.length > 0) {
      blockedSince = 0;
      for (const id of nottAfter) blockerHeroes[final.allCards[id].name] = (blockerHeroes[final.allCards[id].name] ?? 0) + 1;
    }
    if (nottBefore.length > 0 && nottAfter.length === 0 && blockedSince !== null) {
      lifetimes.push(blockedSince);
      const how = audit?.playerId === jhonId
        ? (audit.actionsTaken.find(a => /Vencer|Encarcel|Mover|Intimid/.test(a.label))?.label.split(' a ')[0] ?? 'otra acción de Juan')
        : 'turno de Maléfica';
      removedBy[how] = (removedBy[how] ?? 0) + 1;
      blockedSince = null;
    }
    s = final;
  }
  console.log(`partida ${g + 1}: ganador ${s.winner ? s.players.find(p => p.id === s.winner)?.villainId : 'ninguno'} (ronda ${s.roundNumber})`);
}
const avg = lifetimes.length ? (lifetimes.reduce((a, b) => a + b, 0) / lifetimes.length).toFixed(1) : '-';
console.log(`\nTurnos de Juan: ${jhonTurns} · con Destino hecho: ${jhonFates} (${((100 * jhonFates) / jhonTurns).toFixed(0)} %)`);
console.log(`Turnos de Juan con Nottingham tapada al empezar: ${turnsBlocked} (${((100 * turnsBlocked) / jhonTurns).toFixed(0)} %) · sin ningún Destino libre: ${turnsZeroOpen}`);
console.log(`Tapones de Nottingham: ${lifetimes.length} · duración media ${avg} turnos de Juan · duraciones ${JSON.stringify(lifetimes)}`);
console.log(`Cómo se quitó el tapón: ${JSON.stringify(removedBy)}`);
console.log(`Héroes usados como tapón: ${JSON.stringify(blockerHeroes)}`);
