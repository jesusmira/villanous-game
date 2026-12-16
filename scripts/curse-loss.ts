// Diagnóstico: ¿cómo pierde Maléfica sus Maldiciones? Por cada Maldición que sale del tablero:
// qué Maldición era, en qué ubicación estaba, en el turno de quién y QUÉ CARTA la rompió (la carta
// de Destino o el efecto que aparece en el registro justo antes del descarte).
// Uso: npx tsx scripts/curse-loss.ts [partidas] [rival] [--seed S]
//   Semilla base al azar por defecto (se imprime); partida g → semilla base + g.
// (2026-12-11 primera versión; 2026-12-16 ubicación + carta causante + semilla al azar.)
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled } from '../src/core/ai/intent/playbook';
import { CardType } from '../src/core/types';
import type { GameState, VillainId } from '../src/core/types';

const args = process.argv.slice(2);
const seedIdx = args.indexOf('--seed');
const seed = seedIdx >= 0 ? Number(args[seedIdx + 1]) : 1 + Math.floor(Math.random() * 1_000_000);
const pos = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--seed');
const N = Number(pos[0] ?? 10);
const rival = (pos[1] ?? 'jhon') as VillainId;
setPlaybookEnabled(['maleficent']);

const LOC: Record<string, string> = { montanas: 'Montañas', cabana: 'La Cabaña', bosque: 'El Bosque', castillo: 'El Castillo' };

const curses = (s: GameState, i: number) => {
  const m = new Map<string, { name: string; loc: string; heroes: number }>();
  for (const [loc, ls] of Object.entries(s.players[i].locationStates))
    for (const id of ls.villainCardInstIds)
      if (s.allCards[id]?.cardType === CardType.CURSE) m.set(id, { name: s.allCards[id].name, loc, heroes: ls.heroCardInstIds.length });
  return m;
};

const tally = (rec: Record<string, number>, k: string) => { rec[k] = (rec[k] ?? 0) + 1; };
const byCause: Record<string, number> = {};
const byCurseLoc: Record<string, number> = {};
const byLoc: Record<string, number> = {};
const detail: Record<string, number> = {};
let played = 0, lost = 0, lostRival = 0, wins = 0;
const rounds: number[] = [];

/** Causa de que una Maldición salga del tablero, leída del registro de ese paso. OJO al orden del
 *  motor: "Selva… descartada." va JUSTO ANTES de "Héroe jugado en el Reino de…" (el Héroe es la
 *  causa); "Fauna descarta una Maldición." y "Una vez en sueños: Maldición descartada." nombran la
 *  causa en la misma línea; un Fuego Verde se pierde cuando Maléfica llega (la mueve ella o un
 *  Héroe como Rey Estéfano). */
function causeOf(lines: string[], curseName: string, own: boolean): string {
  const idx = lines.findIndex(l => l.includes(`${curseName} descartada`) || /Maldición descartada|descarta una Maldición/.test(l));
  if (idx >= 0) {
    const l = lines[idx];
    let m = /^(.+?): Maldición descartada/.exec(l); if (m) return m[1];
    m = /^(.+?) descarta una Maldición/.exec(l); if (m) return m[1];
    for (const next of lines.slice(idx + 1, idx + 3)) {
      m = /^(.+?) jugad[oa] (en el Reino de|contra)/.exec(next); if (m) return `${m[1]} (Héroe/Destino jugado allí)`;
    }
    for (const prev of lines.slice(Math.max(0, idx - 2), idx).reverse()) {
      m = /^(.+?) mueve a Maléfica/.exec(prev); if (m) return `${m[1]} (lleva a Maléfica a su Fuego Verde)`;
      if (/ se mueve a /.test(prev) && own) return 'Maléfica pisa su Fuego Verde';
      m = /juega (.+?) en /.exec(prev); if (m && own) return `${m[1]} (jugado por Maléfica)`;
    }
  }
  // Sin línea de descarte reconocible: la carta de Destino jugada contra Maléfica en ese paso.
  for (const l of [...lines].reverse()) {
    const m = /^(.+?) jugad[oa] (en el Reino de|contra)/.exec(l); if (m) return `${m[1]} (Destino, sin línea de descarte)`;
  }
  return own ? 'turno propio (otra)' : 'turno rival (otra)';
}

for (let g = 0; g < N; g++) {
  let s = createInitialState({
    player1: { villainId: 'maleficent', isAI: true, name: 'mal' }, player2: { villainId: rival, isAI: true, name: rival },
    startingPlayerIndex: (g % 2) as 0 | 1, seed: seed + g,
  });
  for (let step = 0; step < 3000 && !s.winner; step++) {
    const before = curses(s, 0);
    const { final, audit } = runAIStep(s);
    if (final === s && !final.winner) break;
    const after = curses(final, 0);
    for (const id of after.keys()) if (!before.has(id)) played++;
    const lines = final.log.slice(s.log.length);
    for (const [id, c] of before) {
      if (after.has(id)) continue;
      const own = audit?.playerId === s.players[0].id;
      lost++; if (!own) lostRival++;
      const cause = causeOf(lines, c.name, own);
      if (process.env.DEBUG_CAUSA && cause.includes('(jugada)')) console.log('---', c.name, c.loc, '\n  ' + lines.join('\n  '));
      const loc = LOC[c.loc] ?? c.loc;
      tally(byCause, `${own ? '[propio] ' : ''}${cause}`);
      tally(byCurseLoc, `${c.name} en ${loc}`);
      tally(byLoc, `${loc}${c.heroes > 0 ? ' (con Héroes)' : ' (sin Héroes)'}`);
      tally(detail, `${c.name} en ${loc} ← ${cause}`);
    }
    s = final;
  }
  if (s.winner === s.players[0].id) wins++;
  rounds.push(s.roundNumber);
  console.log(`partida ${g + 1}: ganador ${s.winner ? s.players.find(p => p.id === s.winner)?.villainId : 'ninguno'} (ronda ${s.roundNumber})`);
}

const show = (title: string, rec: Record<string, number>, top = 15) => {
  console.log(`\n${title}`);
  for (const [k, v] of Object.entries(rec).sort((a, b) => b[1] - a[1]).slice(0, top))
    console.log(`${String(v).padStart(4)}  (${Math.round(100 * v / Math.max(1, lost))} %)  ${k}`);
};
console.log(`\nSemilla base ${seed} · Maléfica vs ${rival} · ${N} partidas · gana ${wins}/${N} · rondas ${rounds.join(',')}`);
console.log(`Maldiciones jugadas: ${played} · perdidas: ${lost} (${lostRival} en el turno del rival)`);
show('Qué las rompe', byCause);
show('Qué Maldición y dónde', byCurseLoc);
show('Ubicación (¿había Héroes antes?)', byLoc);
show('Detalle (Maldición en ubicación ← causa)', detail, 20);
