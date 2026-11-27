// ─── Simulador headless IA vs IA ─────────────────────────────────────────────
// Mide si las IAs son capaces de CERRAR partidas: enfrenta a los villanos entre sí
// y reporta ganador, nº de rondas y partidas estancadas (nadie gana en el límite).
//
//   npx tsx scripts/simulate.ts              # 6 partidas por emparejamiento
//   npx tsx scripts/simulate.ts 20           # 20 partidas por emparejamiento
//   npx tsx scripts/simulate.ts 10 hook maleficent   # solo ese emparejamiento
//
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { getWinProgress } from '../src/core/ai/intent/context';
import { CardType, EffectTrigger } from '../src/core/types';
import type { CardInst, GameState, PlayerState, VillainId } from '../src/core/types';
import { getEffectDef, getPlugin } from '../src/core/villains/registry';
import { EffectId } from '../src/core/villains/effectIds';
import type { TurnAudit } from '../src/core/ai/intent/types';

const MAX_AI_STEPS = 300; // ~150 rondas; si nadie ha ganado, la partida está estancada

// ─── Informe agregado (Fase 1 del plan de mejora de IA) ─────────────────────────
// El TurnAudit ya se calcula en cada turno de IA (runAIStep) pero antes se descartaba —
// aquí se recoge de TODAS las partidas de esta tanda para sacar, en un solo informe, lo que
// antes había que encontrar leyendo transcripciones sueltas a mano: cartas que se quedan
// quietas en mano, retrocesos de progreso propio, errores de reglas y huecos de puntuación.
const STUCK_HAND_THRESHOLD = 4; // turnos propios consecutivos con la carta en mano sin jugarse

const stuckCards = new Map<string, { villainId: VillainId; name: string; maxIdle: number; occurrences: number }>();
const progressRegressions = new Map<VillainId, number>();
const ruleErrorCounts = new Map<string, number>();
const scoreGaps = new Map<VillainId, { sum: number; n: number }>();
const ignoredBeatsChosen = new Map<VillainId, { count: number; examples: string[] }>();

// ─── Indicadores de la Fase 0 del plan de IA nueva ──────────────────────────────
// Cartas motor: rinden en turnos futuros (habilidad ACTIVAR, casilla de acción extra, Sheriff).
// Los Soldados Naipe tienen ACTIVAR pero es su conversión a Postigo (parte del objetivo), no un
// motor: se excluyen para no ensuciar el informe.
const NOT_MOTOR_EFFECTS = new Set(['queen_soldado_toggle']);
function isMotorCard(card: CardInst): boolean {
  if (card.deck !== 'VILLAIN') return false;
  if (card.effectIds.some(id => NOT_MOTOR_EFFECTS.has(id))) return false;
  if (card.grantsActionSlot) return true;
  if (card.effectIds.includes(EffectId.JHON_SHERIF)) return true;
  return card.effectIds.some(id => getEffectDef(id)?.trigger === EffectTrigger.ACTIVATED);
}
/** ¿Se usó la carta motor (ya en mesa) en este turno? Por el registro del turno. Las que dan una
 *  casilla extra no se pueden distinguir de las casillas de la ubicación: null = no medible. */
function motorUsed(card: CardInst, turnLines: string[]): boolean | null {
  if (card.grantsActionSlot) return null;
  if (card.effectIds.includes('mal_raven_activate')) return turnLines.some(l => l.startsWith('El Cuervo se mueve a'));
  if (card.effectIds.includes(EffectId.JHON_SHERIF)) return turnLines.some(l => l.startsWith('El Sheriff se mueve a'));
  return turnLines.some(l => l.endsWith(` activa ${card.name}.`));
}
interface MotorStat {
  villainId: VillainId; name: string;
  handTurns: number;        // turnos propios empezados con la carta en mano
  handAffordable: number;   // …de ellos, con Poder suficiente para jugarla
  played: number;           // veces jugada desde la mano
  boardTurns: number;       // turnos propios empezados con la carta en mesa
  usedTurns: number;        // …de ellos, en los que se usó (si es medible)
  measurable: boolean;
}
const motorStats = new Map<string, MotorStat>();
function motorStat(villainId: VillainId, card: CardInst): MotorStat {
  const key = `${villainId}::${card.name}`;
  let m = motorStats.get(key);
  if (!m) {
    m = { villainId, name: card.name, handTurns: 0, handAffordable: 0, played: 0, boardTurns: 0, usedTurns: 0, measurable: !card.grantsActionSlot };
    motorStats.set(key, m);
  }
  return m;
}
const boardIds = (p: PlayerState) => Object.values(p.locationStates).flatMap(ls => ls.villainCardInstIds);

/** Mide las cartas motor de un turno de IA: `before` = estado al empezar su turno. */
function processMotors(before: GameState, after: GameState, playerId: string, villainId: VillainId): void {
  const p0 = before.players.find(p => p.id === playerId);
  const p1 = after.players.find(p => p.id === playerId);
  if (!p0 || !p1) return;
  const turnLines = after.log.slice(before.log.length);
  const onBoardAfter = new Set(boardIds(p1));
  for (const id of p0.handInstIds) {
    const c = before.allCards[id];
    if (!c || !isMotorCard(c)) continue;
    const m = motorStat(villainId, c);
    m.handTurns++;
    if (p0.power >= Math.max(0, c.baseCost + c.costModifier)) m.handAffordable++;
    if (!p1.handInstIds.includes(id) && onBoardAfter.has(id)) m.played++;
  }
  for (const id of boardIds(p0)) {
    const c = before.allCards[id];
    if (!c || !isMotorCard(c)) continue;
    const m = motorStat(villainId, c);
    m.boardTurns++;
    if (motorUsed(c, turnLines)) m.usedTurns++;
  }
}

// Turnos vacíos: turnos de IA en los que no hizo ninguna acción (solo mover el peón y robar).
const turnCounts = new Map<VillainId, { turns: number; empty: number }>();
function recordTurn(villainId: VillainId, empty: boolean): void {
  const e = turnCounts.get(villainId) ?? { turns: 0, empty: 0 };
  e.turns++; if (empty) e.empty++;
  turnCounts.set(villainId, e);
}

// Objetivos "Empieza tu turno con…" (winsAtTurnStart): cuántas veces la IA acaba su turno con el
// objetivo cumplido, y cuántas se lo rompe el rival antes de que empiece el siguiente.
const objectiveHolds = new Map<VillainId, { completed: number; broken: number }>();
function recordObjective(villainId: VillainId, broken: boolean | null): void {
  const e = objectiveHolds.get(villainId) ?? { completed: 0, broken: 0 };
  if (broken === null) e.completed++; else if (broken) e.broken++;
  objectiveHolds.set(villainId, e);
}

function recordStuck(villainId: VillainId, name: string, idleTurns: number): void {
  const key = `${villainId}::${name}`;
  const entry = stuckCards.get(key);
  if (entry) { entry.occurrences++; entry.maxIdle = Math.max(entry.maxIdle, idleTurns); }
  else stuckCards.set(key, { villainId, name, maxIdle: idleTurns, occurrences: 1 });
}

function recordRegression(villainId: VillainId): void {
  progressRegressions.set(villainId, (progressRegressions.get(villainId) ?? 0) + 1);
}

function recordRuleError(villainId: VillainId, message: string): void {
  const key = `${villainId}::${message}`;
  ruleErrorCounts.set(key, (ruleErrorCounts.get(key) ?? 0) + 1);
}

function recordScoreGap(villainId: VillainId, gap: number): void {
  const e = scoreGaps.get(villainId) ?? { sum: 0, n: 0 };
  e.sum += gap; e.n += 1;
  scoreGaps.set(villainId, e);
}

function recordIgnoredBeats(villainId: VillainId, label: string): void {
  const e = ignoredBeatsChosen.get(villainId) ?? { count: 0, examples: [] };
  e.count += 1;
  if (e.examples.length < 3) e.examples.push(label);
  ignoredBeatsChosen.set(villainId, e);
}

/** Vuelca en los agregados globales lo que deja ver el audit de un turno de IA: cartas quietas en
 *  mano, retroceso de progreso propio, errores de reglas, hueco de puntuación y alternativas
 *  ignoradas que puntuaban más que lo elegido. */
function processAudit(
  audit: TurnAudit,
  finalState: GameState,
  villainOf: Map<string, VillainId>,
  handWatch: Map<string, Map<string, { name: string; idleTurns: number }>>,
  lastProgress: Map<string, number>,
): void {
  const villainId = villainOf.get(audit.playerId);
  if (!villainId) return;

  const player = finalState.players.find(p => p.id === audit.playerId);
  if (player) {
    const prevMap = handWatch.get(audit.playerId) ?? new Map();
    const nextMap = new Map<string, { name: string; idleTurns: number }>();
    for (const cardId of player.handInstIds) {
      const card = finalState.allCards[cardId];
      if (!card) continue;
      // Las Condiciones no se "juegan" — se disparan solas por reacción a lo que haga el rival
      // (ver conditionTrigger). Medirlas igual que una carta de elección activa es un falso
      // positivo: ya tienen su propia regla de caducidad en getDeadHandCards (context.ts).
      if (card.cardType === CardType.CONDITION) continue;
      const idleTurns = (prevMap.get(cardId)?.idleTurns ?? 0) + 1;
      nextMap.set(cardId, { name: card.name, idleTurns });
    }
    for (const [cardId, entry] of prevMap) {
      if (!nextMap.has(cardId) && entry.idleTurns >= STUCK_HAND_THRESHOLD) {
        recordStuck(villainId, entry.name, entry.idleTurns);
      }
    }
    handWatch.set(audit.playerId, nextMap);
  }

  const progress = getWinProgress(finalState, audit.playerId);
  const prevProgress = lastProgress.get(audit.playerId);
  if (prevProgress !== undefined && progress < prevProgress - 1e-6) recordRegression(villainId);
  lastProgress.set(audit.playerId, progress);

  for (const msg of audit.ruleErrors) recordRuleError(villainId, msg);

  recordScoreGap(villainId, audit.turnScoreOptimal - audit.turnScoreAchieved);

  const chosenBest = audit.actionsTaken.reduce((m, a) => Math.max(m, a.total), 0);
  const ignoredBest = audit.ignoredAlternatives.reduce((m, a) => Math.max(m, a.total), -Infinity);
  if (audit.ignoredAlternatives.length > 0 && ignoredBest > chosenBest + 0.5) {
    const label = audit.ignoredAlternatives.find(a => a.total === ignoredBest)?.label ?? '?';
    recordIgnoredBeats(villainId, label);
  }
}

function flushHandWatch(
  villainOf: Map<string, VillainId>,
  handWatch: Map<string, Map<string, { name: string; idleTurns: number }>>,
): void {
  for (const [playerId, map] of handWatch) {
    const villainId = villainOf.get(playerId);
    if (!villainId) continue;
    for (const entry of map.values()) {
      if (entry.idleTurns >= STUCK_HAND_THRESHOLD) recordStuck(villainId, entry.name, entry.idleTurns);
    }
  }
}

function printAggregateReport(): void {
  console.log(`\n\n=== Informe agregado de IA (todas las partidas de esta tanda) ===`);

  console.log(`\n· Turnos vacíos (sin ninguna acción, solo mover y robar):`);
  for (const [v, e] of turnCounts) console.log(`  ${v}: ${e.empty}/${e.turns} (${(100 * e.empty / e.turns).toFixed(1)}%)`);

  console.log(`\n· Cartas motor (en mano → jugada; en mesa → usada):`);
  const motors = [...motorStats.values()].sort((a, b) => a.villainId.localeCompare(b.villainId) || a.name.localeCompare(b.name));
  if (motors.length === 0) console.log('  (ninguna)');
  for (const m of motors) {
    const hand = `en mano ${m.handTurns} turnos (${m.handAffordable} pudiendo pagarla), jugada ${m.played}×`;
    const board = m.measurable
      ? `en mesa ${m.boardTurns} turnos, usada ${m.usedTurns} (${m.boardTurns ? (100 * m.usedTurns / m.boardTurns).toFixed(0) : '—'}%)`
      : `en mesa ${m.boardTurns} turnos (uso no medible: casilla extra)`;
    console.log(`  ${m.villainId}: "${m.name}" — ${hand}; ${board}`);
  }

  console.log(`\n· Objetivo "Empieza tu turno con…" cumplido al acabar su turno → roto por el rival:`);
  if (objectiveHolds.size === 0) console.log('  (ninguno)');
  for (const [v, e] of objectiveHolds) console.log(`  ${v}: cumplido ${e.completed}×, roto antes de su turno ${e.broken}×`);

  console.log(`\n· Cartas quietas en mano (≥${STUCK_HAND_THRESHOLD} turnos propios sin jugarse):`);
  const stuckSorted = [...stuckCards.values()].sort((a, b) => b.maxIdle - a.maxIdle);
  if (stuckSorted.length === 0) console.log('  (ninguna)');
  for (const s of stuckSorted.slice(0, 25)) {
    console.log(`  ${s.villainId}: "${s.name}" — hasta ${s.maxIdle} turnos quieta (visto ${s.occurrences}×)`);
  }

  console.log(`\n· Retrocesos de progreso propio (ownProgress baja entre 2 turnos del mismo jugador):`);
  if (progressRegressions.size === 0) console.log('  (ninguno)');
  for (const [v, n] of progressRegressions) console.log(`  ${v}: ${n} retroceso(s)`);

  console.log(`\n· Errores de reglas detectados por la IA:`);
  if (ruleErrorCounts.size === 0) console.log('  (ninguno)');
  for (const [key, n] of ruleErrorCounts) console.log(`  ${key} × ${n}`);

  console.log(`\n· Hueco medio puntuación óptima explorada vs lograda (por villano):`);
  if (scoreGaps.size === 0) console.log('  (sin datos)');
  for (const [v, e] of scoreGaps) console.log(`  ${v}: ${(e.sum / e.n).toFixed(1)} de media (${e.n} turnos)`);

  console.log(`\n· Turnos donde una alternativa ignorada puntuaba mejor que lo elegido:`);
  if (ignoredBeatsChosen.size === 0) console.log('  (ninguno)');
  for (const [v, e] of ignoredBeatsChosen) console.log(`  ${v}: ${e.count} vez/veces — ej.: ${e.examples.join(' | ')}`);
}

interface GameResult {
  winner: VillainId | null;   // null = estancada
  rounds: number;
  log: string[];
  finalState: GameState;
}

/** Volcado breve del estado de un jugador para diagnosticar partidas estancadas. */
function dumpPlayer(s: GameState, idx: number): string[] {
  const p = s.players[idx];
  const lines: string[] = [];
  lines.push(`${p.name} — poder ${p.power}, peón en ${p.pawnLocationId}`);
  lines.push(`  mano: ${p.handInstIds.map(id => s.allCards[id]?.name ?? '?').join(', ') || '(vacía)'}`);
  for (const [locId, ls] of Object.entries(p.locationStates)) {
    const heroes = ls.heroCardInstIds.map(id => {
      const c = s.allCards[id];
      return `${c?.name}(F${(c?.baseStrength ?? 0) + (c?.strengthModifier ?? 0)})`;
    });
    const cards = ls.villainCardInstIds.map(id => s.allCards[id]?.name);
    const curse = ls.villainCardInstIds.some(id => s.allCards[id]?.cardType === CardType.CURSE);
    if (heroes.length || cards.length) {
      lines.push(`  ${locId}${ls.isLocked ? ' [CERRADA]' : ''}${curse ? ' [MALDITA]' : ''}: héroes=[${heroes.join(', ')}] cartas=[${cards.join(', ')}]`);
    }
  }
  return lines;
}

function playGame(v1: VillainId, v2: VillainId, startingPlayerIndex: 0 | 1, seed: number | undefined): GameResult {
  let s = createInitialState({
    player1: { villainId: v1, isAI: true, name: `IA-${v1}` },
    player2: { villainId: v2, isAI: true, name: `IA-${v2}` },
    startingPlayerIndex,
    seed,
  });

  const villainOf = new Map(s.players.map(p => [p.id, p.villainId]));
  const handWatch = new Map<string, Map<string, { name: string; idleTurns: number }>>();
  const lastProgress = new Map<string, number>();

  // Jugadores que acabaron su turno con un objetivo "Empieza tu turno con…" ya cumplido.
  const armed = new Set<string>();

  for (let step = 0; step < MAX_AI_STEPS && !s.winner; step++) {
    const { final, audit } = runAIStep(s);
    if (final === s && !final.winner) {
      // Sin progreso: estado atascado (pendiente sin resolver o turno vacío). Abortamos.
      flushHandWatch(villainOf, handWatch);
      return { winner: null, rounds: s.roundNumber, log: s.log, finalState: s };
    }
    if (audit) {
      processAudit(audit, final, villainOf, handWatch, lastProgress);
      const villainId = villainOf.get(audit.playerId)!;
      processMotors(s, final, audit.playerId, villainId);
      recordTurn(villainId, audit.actionsTaken.length === 0);
      // Empieza otro turno suyo sin haber ganado: el rival le rompió el objetivo.
      if (armed.delete(audit.playerId)) recordObjective(villainId, true);
      const plugin = getPlugin(villainId);
      if (plugin.winsAtTurnStart && !final.winner && plugin.checkWinCondition(final, audit.playerId)) {
        armed.add(audit.playerId);
        recordObjective(villainId, null);
      }
    }
    s = final;
  }

  flushHandWatch(villainOf, handWatch);

  const winnerVillain = s.winner
    ? s.players.find(p => p.id === s.winner)?.villainId ?? null
    : null;
  return { winner: winnerVillain, rounds: s.roundNumber, log: s.log, finalState: s };
}

function runMatchup(v1: VillainId, v2: VillainId, games: number): void {
  const wins: Record<string, number> = { [v1]: 0, [v2]: 0, estancada: 0 };
  const roundsList: number[] = [];
  let sampleStalled: GameResult | null = null;

  for (let i = 0; i < games; i++) {
    // Partida i: siempre la misma semilla → mismos repartos y barajados en cada ejecución, así dos
    // versiones de la IA se comparan sobre exactamente las mismas partidas (ver utils/shuffle.ts).
    const r = playGame(v1, v2, (i % 2) as 0 | 1, BASE_SEED === undefined ? undefined : BASE_SEED + i);
    if (r.winner) {
      wins[r.winner]++;
      roundsList.push(r.rounds);
    } else {
      wins.estancada++;
      if (!sampleStalled) sampleStalled = r;
    }
  }

  const avg = roundsList.length > 0
    ? (roundsList.reduce((a, b) => a + b, 0) / roundsList.length).toFixed(1)
    : '—';
  console.log(`\n=== ${v1} vs ${v2} (${games} partidas) ===`);
  console.log(`  ${v1}: ${wins[v1]}  |  ${v2}: ${wins[v2]}  |  estancadas: ${wins.estancada}`);
  console.log(`  rondas medias (con ganador): ${avg}`);
  if (sampleStalled) {
    console.log(`  · últimas líneas de una partida estancada:`);
    for (const line of sampleStalled.log.slice(-8)) console.log(`      ${line}`);
    console.log(`  · estado final de la partida estancada:`);
    for (const idx of [0, 1]) {
      for (const line of dumpPlayer(sampleStalled.finalState, idx)) console.log(`      ${line}`);
    }
  }
}

// Uso: npx tsx scripts/simulate.ts [N] [villano1 villano2] [--seed S | --random]
//   --seed S   semilla base (por defecto 1): la partida i usa S + i. Repetible y comparable.
//   --random   sin semilla, azar distinto en cada ejecución (como antes).
const flagIdx = (f: string) => process.argv.indexOf(f);
const BASE_SEED: number | undefined = flagIdx('--random') >= 0
  ? undefined
  : flagIdx('--seed') >= 0 ? Number(process.argv[flagIdx('--seed') + 1]) : 1;
const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--seed');
const games = Number(positional[0]) || 6;
const only = positional.length >= 3
  ? [[positional[1] as VillainId, positional[2] as VillainId]] as const
  : ([
      ['hook', 'maleficent'], ['hook', 'jhon'], ['maleficent', 'jhon'],
      ['queen', 'hook'], ['queen', 'maleficent'], ['queen', 'jhon'],
    ] as const); // los 6 emparejamientos posibles entre los 4 villanos — antes faltaba la Reina

console.log(BASE_SEED === undefined ? 'Azar: sin semilla (--random)' : `Azar: semilla base ${BASE_SEED}`);
const t0 = Date.now();
for (const [a, b] of only) runMatchup(a, b, games);
console.log(`\nTiempo total: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
printAggregateReport();
