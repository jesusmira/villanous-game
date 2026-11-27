// ─── Planificador ──────────────────────────────────────────────────────────────────
// Orquesta el turno completo: elige la intención (mayor score() entre universales + propias
// del villano), mueve el peón con lectura del rival, y en la fase ACTIVATE busca la SECUENCIA de
// acciones (no una acción suelta) que mejor sirve a esa intención, con rollout de varias jugadas
// para no ser ciego a combos ("Vencer al bloqueante → jugar la carta que libera"). Registra todo
// en un TurnAudit.
import { ActionType, CardType, TurnPhase } from '../../types';
import type { CardInstId, GameState, LocationId, PlayerId } from '../../types';
import { getPlugin, getEffectDef } from '../../villains/registry';
import { EffectId } from '../../villains/effectIds';
import { getPlayer, getEffectiveStrength } from '../../engine/stateHelpers';
import { getAvailableSlotIndices, getActionAtSlot } from '../../engine/slotHelpers';
import { canVanquishFree, allyCannotVanquishHero } from '../../engine/RuleEngine';
import {
  movePawn, skipMove, endActivatePhase, drawCards, activateRaven, activateSherif,
} from '../../engine/GameEngine';
import {
  resolveCuervo, resolveDemosles, resolveTrampaMove, resolveTrampaVanquish, skipTrampa,
} from '../../engine/PendingStateResolver';
import { chooseDemoslesResolution } from '../../villains/hook/aiHelpers';
import type { OpponentProfile } from '../opponentModel';
import { buildAIContext } from './context';
import { universalIntentions } from './universalIntentions';
import { DEFAULT_VILLAIN_WEIGHTS, weightForCategory } from './villainWeights';
import { generateSlotCandidates, generatePayToDiscardCandidates, chooseCuervoAction } from './legalMoves';
import { scoreAction } from './actionScoring';
import { logTurnAudit } from './auditor';
import { determinizations } from './determinize';
import type {
  AuditedAction, IntentionDef, IntentionSummary, PressurePlacement, RiskBenefitSummary,
  ScoredAction, ScoredIntention, TurnAudit,
} from './types';

/** Despoja la función `evaluate` antes de guardar en el TurnAudit (postMessage no clona funciones). */
function toSummary(i: ScoredIntention): IntentionSummary {
  return { id: i.id, name: i.name, score: i.score, polarity: i.polarity };
}

const ACTIVATE_ROLLOUT_DEPTH = 3;
const ACTIVATE_BREADTH = 6;
const MAX_ACTIVATE_ITERATIONS = 20;
const MOVE_BREADTH = 4;
/** Margen por debajo del cual se prefiere un destino que SÍ hace algo frente a uno que no hace
 *  nada, aunque puntúe un poco mejor — misma salvaguarda que el motor anterior (ver memoria
 *  project_ai_dest_noop_fix), reescalada a la magnitud de la puntuación por delta nueva. */
const NOOP_OVERRIDE_MARGIN = 50;
export let AI_DEBUG_TRACE = false; // interruptor temporal de depuración, activado por scripts de diagnóstico
export function setAIDebugTrace(v: boolean): void { AI_DEBUG_TRACE = v; }

export interface PlanRecord {
  actionsTaken: AuditedAction[];
  ignoredAlternatives: AuditedAction[];
  steps: GameState[];
  pressureSummary: PressurePlacement[];
  riskBenefit: RiskBenefitSummary;
}

// ─── Elección de intención ─────────────────────────────────────────────────────────

export function chooseIntention(
  state: GameState, playerId: PlayerId, profile?: OpponentProfile,
): { chosen: ScoredIntention; all: ScoredIntention[]; turnsToGoalEstimate: number } {
  const ctx = buildAIContext(state, playerId, profile);
  const defs: IntentionDef[] = [...universalIntentions, ...(ctx.plugin.intentions ?? [])];
  // Capa de pesos dinámicos por villano (ver villainWeights.ts): multiplica el score de cada
  // intención por el peso de su categoría antes de comparar — con todos los pesos en 1.0 (valor
  // por defecto) esto es un no-op, idéntico a la selección de antes de esta capa.
  const villainWeights = ctx.plugin.aiWeights ?? DEFAULT_VILLAIN_WEIGHTS;
  const all = defs
    .map(i => ({ ...i, score: i.evaluate(ctx) * weightForCategory(villainWeights, i.category) }))
    .sort((a, b) => b.score - a.score);
  return { chosen: all[0], all, turnsToGoalEstimate: ctx.turnsToGoalEstimate };
}

/** Valoración rápida de un estado (sin acción de referencia) — solo para decisiones binarias
 *  puntuales (Cuervo/Sheriff/Trampa/Condiciones) que no pasan por el puntuador de acciones por
 *  delta. Exportada como quickStateValue para core/ai/conditionAI.ts. */
export function quickStateValue(state: GameState, playerId: PlayerId, chosen: IntentionDef, profile?: OpponentProfile): number {
  const ctx = buildAIContext(state, playerId, profile);
  return ctx.ownProgress * 8 + chosen.evaluate(ctx);
}
const quickValue = quickStateValue;

// ─── Pendientes propios (Démosles un susto, Trampa) ───────────────────────────────

function bestTrampaVanquish(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile?: OpponentProfile,
): GameState {
  let best = skipTrampa(state);
  let bestVal = quickValue(best, playerId, chosen, profile);
  const player = getPlayer(state, playerId);
  for (const ls of Object.values(player.locationStates)) {
    for (const heroId of ls.heroCardInstIds) {
      const heroStr = getEffectiveStrength(state, heroId);
      const needsMultiple = (state.allCards[heroId]?.effectIds ?? [])
        .some(id => getEffectDef(id)?.requiresMultipleAlliesToVanquish);
      const allies = ls.villainCardInstIds
        .filter(id => state.allCards[id]?.cardType === CardType.ALLY && !allyCannotVanquishHero(state, heroId, id))
        .sort((a, b) => getEffectiveStrength(state, b) - getEffectiveStrength(state, a));
      const chosenAllies: CardInstId[] = [];
      let total = 0;
      for (const a of allies) {
        chosenAllies.push(a);
        total += getEffectiveStrength(state, a);
        if (total >= heroStr && (!needsMultiple || chosenAllies.length >= 2)) break;
      }
      if (total < heroStr) continue;
      if (!canVanquishFree(state, playerId, heroId, chosenAllies).valid) continue;
      const next = resolveTrampaVanquish(state, heroId, chosenAllies);
      const val = quickValue(next, playerId, chosen, profile);
      if (val > bestVal) { bestVal = val; best = next; }
    }
  }
  return best;
}

function resolveTrampaForAI(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile?: OpponentProfile,
): GameState {
  const player = getPlayer(state, playerId);
  const plugin = getPlugin(player.villainId);
  let best = skipTrampa(state);
  let bestVal = quickValue(best, playerId, chosen, profile);
  for (const ls of Object.values(player.locationStates)) {
    for (const allyId of ls.villainCardInstIds) {
      const ally = state.allCards[allyId];
      if (ally?.cardType !== CardType.ALLY || ally.attachedToInstId) continue;
      for (const loc of plugin.locations) {
        if (loc.id === ally.locationId) continue;
        if (player.locationStates[loc.id]?.isLocked) continue;
        const moved = resolveTrampaMove(state, allyId, loc.id);
        if (moved === state) continue;
        const next = bestTrampaVanquish(moved, playerId, chosen, profile);
        const val = quickValue(next, playerId, chosen, profile);
        if (val > bestVal) { bestVal = val; best = next; }
      }
    }
  }
  return best;
}

function autoResolveOwnPendings(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile?: OpponentProfile,
): GameState {
  let s = state;
  if (s.pendingDemosles?.playerId === playerId) {
    const { discardIds, orderedKeepIds } = chooseDemoslesResolution(s, s.pendingDemosles);
    s = resolveDemosles(s, discardIds, orderedKeepIds);
  }
  if (s.trampaActive === playerId) s = resolveTrampaForAI(s, playerId, chosen, profile);
  if (s.trampaVanquish === playerId) s = bestTrampaVanquish(s, playerId, chosen, profile);
  return s;
}

// ─── Habilidades previas al movimiento (Cuervo, Sheriff) ──────────────────────────

function maybeUseRaven(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined, record: PlanRecord,
): GameState {
  let s = state;
  if (s.turnPhase !== TurnPhase.MOVE) return s;
  const player = getPlayer(s, playerId);
  if (player.ravenUsedThisTurn) return s;
  const ravenId = Object.values(s.allCards).find(
    c => c.ownerId === playerId && c.effectIds.includes(EffectId.RAVEN_ACTIVATE) && c.locationId,
  )?.instId;
  if (!ravenId) return s;

  const plugin = getPlugin(player.villainId);
  const openLocs = plugin.locations.filter(l => !player.locationStates[l.id]?.isLocked);
  let bestVal = quickValue(s, playerId, chosen, profile);
  let bestDest: LocationId | undefined;
  for (const loc of openLocs) {
    const afterRaven = activateRaven(s, playerId, ravenId, loc.id);
    let resolved = afterRaven;
    let resolvedAction: ActionType | undefined;
    if (resolved.pendingCuervo) {
      const { action, params } = chooseCuervoAction(resolved);
      resolvedAction = action;
      resolved = resolveCuervo(resolved, action, params);
    }
    const val = quickValue(resolved, playerId, chosen, profile);
    // Empate se acepta SOLO si el Cuervo resuelve algo productivo (jugar carta, Vencer, o mover
    // Aliado/Objeto) — nunca por Ganar Poder/Descartar de relleno. El Cuervo es él mismo un Aliado
    // con Fuerza propia: reposicionarlo por un empate irrelevante puede alejarlo de una ubicación
    // donde su Fuerza hace falta para un Vencer real más tarde en el mismo turno (fase ACTIVATE,
    // evaluada después de este paso). Probado primero sin este filtro: activaciones subieron de
    // 0.55 a 2.17/partida pero el 57.5% resolvía Ganar Poder de relleno y las victorias bajaron de
    // 5/40 a 2/40 — revertido y sustituido por este criterio más estricto.
    const isProductive = resolvedAction === ActionType.PLAY_CARD
      || resolvedAction === ActionType.VANQUISH
      || resolvedAction === ActionType.MOVE_ITEM_ALLY;
    const beats = isProductive ? val > bestVal - 1e-9 : val > bestVal;
    if (beats) { bestVal = val; bestDest = loc.id; }
  }
  if (bestDest) {
    s = activateRaven(s, playerId, ravenId, bestDest);
    if (s.pendingCuervo) {
      const { action, params } = chooseCuervoAction(s);
      s = resolveCuervo(s, action, params);
    }
    record.steps.push(s);
  }
  return s;
}

function maybeUseSherif(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined, record: PlanRecord,
): GameState {
  let s = state;
  if (s.turnPhase !== TurnPhase.MOVE) return s;
  const player = getPlayer(s, playerId);
  if (player.sherifUsedThisTurn) return s;
  const sherifId = Object.values(s.allCards).find(
    c => c.ownerId === playerId && c.effectIds.includes(EffectId.JHON_SHERIF) && c.locationId,
  )?.instId;
  if (!sherifId) return s;

  const plugin = getPlugin(player.villainId);
  const curLoc = s.allCards[sherifId]?.locationId;
  const openLocs = plugin.locations.filter(l => !player.locationStates[l.id]?.isLocked && l.id !== curLoc);
  const heroLocs = openLocs.filter(l => (player.locationStates[l.id]?.heroCardInstIds.length ?? 0) > 0);

  let bestDest: LocationId | undefined;
  if (heroLocs.length > 0) {
    // Cualquiera de estas da +1 Poder garantizado (regla determinista, no una preferencia).
    let bestVal = -Infinity;
    for (const loc of heroLocs) {
      const val = quickValue(activateSherif(s, playerId, sherifId, loc.id), playerId, chosen, profile);
      if (val > bestVal) { bestVal = val; bestDest = loc.id; }
    }
  } else {
    let bestVal = quickValue(s, playerId, chosen, profile);
    for (const loc of openLocs) {
      const val = quickValue(activateSherif(s, playerId, sherifId, loc.id), playerId, chosen, profile);
      if (val > bestVal) { bestVal = val; bestDest = loc.id; }
    }
  }
  if (bestDest) {
    s = activateSherif(s, playerId, sherifId, bestDest);
    record.steps.push(s);
  }
  return s;
}

// ─── Fase ACTIVATE: rollout de secuencias ──────────────────────────────────────────

function generateAllScoredCandidates(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): ScoredAction[] {
  const ctx = buildAIContext(state, playerId, profile);
  const player = getPlayer(state, playerId);
  const available = getAvailableSlotIndices(state, playerId, player.pawnLocationId);
  const out: ScoredAction[] = [];
  for (const slotIdx of available) {
    const slot = getActionAtSlot(state, playerId, slotIdx);
    if (!slot) continue;
    for (const c of generateSlotCandidates(state, playerId, slotIdx, slot.type)) {
      out.push(scoreAction(ctx, c, chosen, playerId, profile));
    }
  }
  for (const c of generatePayToDiscardCandidates(state, playerId)) {
    out.push(scoreAction(ctx, c, chosen, playerId, profile));
  }
  out.sort((a, b) => b.breakdown.total - a.breakdown.total);
  return out;
}

/**
 * Búsqueda recursiva de la mejor SECUENCIA de acciones (no una suelta): cada candidata se valora
 * por su propio delta MÁS el mejor continuación alcanzable después de tomarla — así un Vencer que
 * "cuesta" puntos por sí solo pero abre jugar la carta que remata sí se reconoce como la mejor
 * jugada. Empate se acepta solo para Destino (nunca cuesta Poder; un jugador real se compromete
 * antes de ver qué sale, así que no se descarta por "no compensar" mirando el resultado).
 */
const COMBO_CONTINUATION_THRESHOLD = 15;

interface RankedAction { cand: ScoredAction; total: number; continuation: number }

/** Las mejores candidatas para la PRIMERA acción, cada una con su valor de secuencia (su propio
 *  delta + la mejor continuación alcanzable después). Base de bestActivateRollout y de la
 *  elección con información oculta (chooseActionUnderHiddenInfo). */
function rankFirstActions(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined, depth: number,
): { ranked: RankedAction[]; all: ScoredAction[] } {
  const all = generateAllScoredCandidates(state, playerId, chosen, profile);
  const ranked = all.slice(0, ACTIVATE_BREADTH).map(c => {
    const resolved = autoResolveOwnPendings(c.resultState, playerId, chosen, profile);
    const { val: continuation } = bestActivateRollout(resolved, playerId, chosen, profile, depth - 1);
    return { cand: c, total: c.breakdown.total + continuation, continuation };
  });
  return { ranked, all };
}

/** Destino supera a la mejor hasta ahora también en empate (nunca cuesta Poder; un jugador real
 *  se compromete antes de ver qué sale); el resto necesita superarla estrictamente. */
function beatsBest(isFate: boolean, total: number, bestVal: number): boolean {
  return isFate ? total > bestVal - 1e-9 : total > bestVal + 1e-9;
}

function bestActivateRollout(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined, depth: number,
): { next: ScoredAction | null; val: number; continuation: number } {
  if (depth === 0 || state.turnPhase !== TurnPhase.ACTIVATE || state.winner) return { next: null, val: 0, continuation: 0 };
  const { ranked, all } = rankFirstActions(state, playerId, chosen, profile, depth);
  if (all.length === 0) return { next: null, val: 0, continuation: 0 };

  let best: ScoredAction | null = null;
  let bestVal = 0; // "no hacer nada" vale 0 por construcción (puntuación por delta)
  let bestContinuation = 0;
  for (const { cand: c, total, continuation } of ranked) {
    if (beatsBest(c.kind === ActionType.FATE, total, bestVal)) { bestVal = total; best = c; bestContinuation = continuation; }
  }

  // Último recurso: si NADA puntúa positivo (turno que iba a quedar vacío) pero hay una casilla
  // de Descartar disponible, ciclar la mano (aunque el descarte puntúe algo negativo) es
  // estratégicamente mejor que quedarse quieto — un jugador real no se sienta con una mano
  // inútil esperando, la refresca buscando algo mejor. La puntuación por delta de un solo turno
  // no puede ver ese valor futuro (aparece en el próximo robo), igual que ya pasa con Destino.
  // Confirmado con el simulador: sin esto, Garfio y Maléfica se congelaban 100+ rondas en cuanto
  // el Poder llegaba al tope y la mano no tenía nada "obviamente bueno" ahora mismo.
  if (!best) {
    const discardCandidates = all.filter(c => c.kind === ActionType.DISCARD);
    if (discardCandidates.length > 0) {
      const leastBad = discardCandidates.reduce((a, b) => (b.breakdown.total > a.breakdown.total ? b : a));
      return { next: leastBad, val: leastBad.breakdown.total, continuation: 0 };
    }
  }

  return { next: best, val: bestVal, continuation: bestContinuation };
}

// ─── Elección con información oculta (Fase 1) ─────────────────────────────────────

/** Identidad de una jugada independiente del azar, para reconocer "la misma jugada" en las copias
 *  barajadas y en la partida real. Destino se identifica solo por su casilla: decidir HACER
 *  Destino no puede depender de qué cartas van a salir (se ven después de comprometerse). */
function actionKey(c: ScoredAction): string {
  return c.kind === ActionType.FATE ? `FATE:${c.slotIdx}` : `${c.kind}:${c.slotIdx ?? '-'}:${c.label}`;
}

/**
 * Elige la siguiente acción de la fase ACTIVATE sin mirar la información oculta: valora cada
 * jugada en varias copias con los mazos y la mano del rival barajados (ver determinize.ts), se
 * queda con la de mejor media y la busca entre las candidatas de la partida REAL. Si es Destino,
 * la resolución (qué carta y dónde) sí se elige con las cartas reales, que ya se han revelado.
 */
function chooseActionUnderHiddenInfo(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): { next: ScoredAction | null; val: number; continuation: number } {
  const totals = new Map<string, { sum: number; contSum: number; n: number; isFate: boolean }>();
  for (const copy of determinizations(state, playerId)) {
    const { ranked } = rankFirstActions(copy, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
    // Dentro de una copia, una misma jugada puede tener varias variantes (p. ej. las distintas
    // resoluciones de Destino): cuenta la mejor.
    const bestPerKey = new Map<string, RankedAction>();
    for (const r of ranked) {
      const k = actionKey(r.cand);
      if (!bestPerKey.has(k) || r.total > bestPerKey.get(k)!.total) bestPerKey.set(k, r);
    }
    for (const [k, r] of bestPerKey) {
      const t = totals.get(k) ?? { sum: 0, contSum: 0, n: 0, isFate: r.cand.kind === ActionType.FATE };
      t.sum += r.total; t.contSum += r.continuation; t.n++;
      totals.set(k, t);
    }
  }

  let bestKey: string | null = null;
  let bestVal = 0;
  let bestCont = 0;
  for (const [k, t] of totals) {
    const mean = t.sum / t.n;
    if (beatsBest(t.isFate, mean, bestVal)) { bestKey = k; bestVal = mean; bestCont = t.contSum / t.n; }
  }

  // Nada puntúa positivo en ninguna copia: el último recurso de siempre (ciclar la mano con
  // Descartar) no depende del azar, se decide sobre la partida real.
  if (!bestKey) return bestActivateRollout(state, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);

  // La jugada elegida, en la partida real. Si tiene varias variantes (Destino: qué carta revelada
  // y dónde), se elige entre las MEJORES candidatas reales (las mismas ACTIVATE_BREADTH que
  // valora siempre el rollout), con su secuencia completa: las cartas ya están a la vista.
  // OJO: no comparar TODAS las variantes por su continuación. Se probó (2026-11-27) y, con copias
  // idénticas a la partida, la IA jugaba distinto que antes y peor (Garfio-Maléfica: 29→50
  // rondas): la continuación es una estimación con ruido y, entre muchas variantes, gana la que
  // sale mejor por suerte. El preordenado por la puntuación inmediata es el que la evita.
  const { ranked, all } = rankFirstActions(state, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
  // Mismo desempate que bestActivateRollout (en Destino, a igual valor gana la última).
  let pick: RankedAction | null = null;
  for (const r of ranked) {
    if (actionKey(r.cand) !== bestKey) continue;
    if (!pick || beatsBest(r.cand.kind === ActionType.FATE, r.total, pick.total)) pick = r;
  }
  if (pick) return { next: pick.cand, val: bestVal, continuation: bestCont };
  const any = all.find(c => actionKey(c) === bestKey);
  if (any) return { next: any, val: bestVal, continuation: bestCont };
  return bestActivateRollout(state, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
}

/** Ejecuta la fase ACTIVATE completa como secuencia; si se pasa `record`, audita cada paso.
 *  Con `record` es la partida REAL (planTurn): la elección no mira la información oculta. Sin él
 *  es una simulación interna, que ya corre sobre una copia barajada. */
function runActivateSequence(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
  record?: PlanRecord,
): { finalState: GameState; scoreSum: number; actionsCount: number } {
  let s = autoResolveOwnPendings(state, playerId, chosen, profile);
  let scoreSum = 0;
  let actionsCount = 0;
  let iterations = 0;
  while (s.turnPhase === TurnPhase.ACTIVATE && !s.winner && iterations++ < MAX_ACTIVATE_ITERATIONS) {
    const immediate = record ? generateAllScoredCandidates(s, playerId, chosen, profile) : null;
    if (record && AI_DEBUG_TRACE) {
      const pl = getPlayer(s, playerId);
      const avail = getAvailableSlotIndices(s, playerId, pl.pawnLocationId);
      console.error(`[TRACE] pawn=${pl.pawnLocationId} avail=${JSON.stringify(avail)} immediate=${immediate!.length} top=${immediate!.slice(0,3).map(c=>`${c.label}:${c.breakdown.total.toFixed(1)}`).join(',')}`);
    }
    const { next, continuation } = record
      ? chooseActionUnderHiddenInfo(s, playerId, chosen, profile)
      : bestActivateRollout(s, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
    if (!next) break;
    s = autoResolveOwnPendings(next.resultState, playerId, chosen, profile);
    scoreSum += next.breakdown.total;
    actionsCount++;
    if (record) {
      // Combo: la continuación que habilita esta acción vale bastante más que su propio delta —
      // el rollout la eligió por lo que viene DESPUÉS, no por sí sola.
      const isCombo = continuation >= COMBO_CONTINUATION_THRESHOLD;
      record.actionsTaken.push({ label: next.label, total: next.breakdown.total, ...(isCombo ? { isCombo: true } : {}) });
      if (next.kind === ActionType.FATE && next.breakdown.pressureScore !== 0) {
        record.pressureSummary.push({ label: next.label, pressureScore: next.breakdown.pressureScore });
      }
      // Riesgo-beneficio: reagrupa los mismos términos de ActionScoreBreakdown que ya calculaba
      // scoreAction() (ninguna escala nueva) — positivos suman a "beneficio", negativos a "riesgo".
      for (const term of [
        next.breakdown.progress, next.breakdown.enemyImpact, next.breakdown.economy,
        next.breakdown.handSynergy, next.breakdown.victoryPrep, next.breakdown.intentionAlignment,
        next.breakdown.pressureScore, next.breakdown.allyPlacement, next.breakdown.uselessPenalty,
      ]) {
        if (term > 0) record.riskBenefit.benefit += term;
        else if (term < 0) record.riskBenefit.risk += -term;
      }
      for (const alt of (immediate ?? []).slice(0, 4)) {
        if (alt.label !== next.label) record.ignoredAlternatives.push({ label: alt.label, total: alt.breakdown.total });
      }
      record.steps.push(s);
    }
  }
  return { finalState: s, scoreSum, actionsCount };
}

// ─── Fase MOVE: destino con lectura del rival ──────────────────────────────────────

function simulateTurnAtDest(
  state: GameState, playerId: PlayerId, dest: LocationId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): { finalState: GameState; scoreSum: number; actionsCount: number } {
  const moved = movePawn(state, playerId, dest);
  const { finalState, scoreSum, actionsCount } = runActivateSequence(moved, playerId, chosen, profile);
  let s = finalState;
  if (s.turnPhase === TurnPhase.ACTIVATE) s = endActivatePhase(s);
  if (s.turnPhase === TurnPhase.DRAW) s = drawCards(s, playerId);
  return { finalState: s, scoreSum, actionsCount };
}

/** Amenaza del rival tras nuestro turno: su propio mejor turno posible desde su posición actual
 *  (lectura de 1 turno de profundidad — qué tan bien queda plantado el rival, no una predicción
 *  de a dónde se moverá él). */
function estimateOpponentThreat(state: GameState, opponentId: PlayerId, profile: OpponentProfile | undefined): number {
  if (state.winner) return 0;
  const { chosen } = chooseIntention(state, opponentId, profile);
  const { scoreSum } = runActivateSequence(state, opponentId, chosen, profile);
  return scoreSum;
}

/**
 * Coste de LLEGAR a un destino, invisible al resto del rollout: `movePawn` dispara efectos
 * ON_PAWN_ARRIVES (p. ej. Fuego Verde de Maléfica se autodescarta al pisarlo) ANTES de que
 * empiece a puntuarse ninguna acción de la fase ACTIVATE — como todo lo de aquí en adelante se
 * puntúa por DELTA ("no hacer nada vale 0 por construcción", ver bestActivateRollout), esa pérdida
 * de progreso quedaba fuera de toda comparación: dos destinos con el mismo `scoreSum` de ACTIVATE
 * podían empatar aunque uno hubiera destruido en silencio una Maldición ya puesta. Medido con el
 * simulador: el 100% de las Maldiciones perdidas por Maléfica (49/49 en 30 partidas) eran Fuego
 * Verde autodestruido por su propio movimiento, nunca Sueño Sin Sueños ni Selva de Mortales
 * Espinos (que sí se puntúan bien, al ser consecuencia de una acción PLAY_CARD ya evaluada por
 * scoreAction).
 *
 * Usa quickStateValue (mismo peso ownProgress×8 que ya arbitra Cuervo/Sheriff/Trampa) y no
 * WEIGHTS.PROGRESS (0.35): probado primero con WEIGHTS.PROGRESS, la pérdida de Fuego Verde apenas
 * bajó (1.64→1.43/partida) porque -8.75 puntos no compite con el resto de motivos para visitar esa
 * ubicación (p. ej. ser la única con Vencer disponible). Para Maléfica el progreso no es un
 * recurso que se recupera solo (a diferencia del Poder de Jhon, motivo por el que WEIGHTS.PROGRESS
 * es deliberadamente bajo): perder una Maldición ya puesta cuesta de media 12-30 rondas reponerla
 * (ver roundsToNthCurse en el diagnóstico), así que aquí sí debe pesar como el resto de decisiones
 * de "a qué ubicación conviene ir".
 */
function arrivalProgressCost(
  state: GameState, moved: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): number {
  return quickStateValue(moved, playerId, chosen, profile) - quickStateValue(state, playerId, chosen, profile);
}

/** Coste de llegada por debajo del cual un destino se considera "gratis" (no pierde progreso). */
const FREE_ARRIVAL_EPS = 1;
/** Un destino gratis que puntúa por encima de esto sí hace algo útil (no es un callejón). */
const DEAD_END_USEFUL_MIN = 1;

/** ¿Hay una casilla de Ganar Poder utilizable tras mover el peón a `locId`? */
function hasFreePowerSlot(state: GameState, playerId: PlayerId, locId: LocationId): boolean {
  const moved = movePawn(state, playerId, locId);
  return getAvailableSlotIndices(moved, playerId, locId)
    .some(i => getActionAtSlot(moved, playerId, i)?.type === ActionType.GAIN_POWER);
}

/**
 * Ver el comentario en pickMoveDestination: devuelve el destino de escape si la IA está en un
 * callejón sin salida de Poder (todo destino sin coste de llegada carece de Ganar Poder y no hace
 * nada útil, pero alguno CON coste sí tiene Ganar Poder y algo que hacer), o null si no lo está.
 */
function findPowerDeadEndEscape<T extends { destId: LocationId; val: number; scoreSum: number; arrivalCost: number }>(
  state: GameState, playerId: PlayerId, evaluated: T[],
): T | null {
  const withCost = evaluated.map(e => ({
    e,
    free: e.arrivalCost > -FREE_ARRIVAL_EPS,
    power: hasFreePowerSlot(state, playerId, e.destId),
  }));
  const free = withCost.filter(x => x.free);
  if (free.some(x => x.power || x.e.scoreSum > DEAD_END_USEFUL_MIN)) return null;
  // La ubicación actual no es un destino este turno, pero sí el siguiente, y llegar a ella ya no
  // cuesta nada (sus efectos de llegada ya se dispararon): si tiene Ganar Poder, no es un callejón.
  const here = getPlayer(state, playerId).pawnLocationId;
  if (hasFreePowerSlot(state, playerId, here)) return null;
  const escapes = withCost.filter(x => !x.free && x.power && x.e.scoreSum > 0);
  if (escapes.length === 0) return null;
  return escapes.sort((a, b) => b.e.val - a.e.val)[0].e;
}

function pickMoveDestination(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): LocationId {
  const player = getPlayer(state, playerId);
  const plugin = getPlugin(player.villainId);
  const dests = plugin.locations.filter(l => l.id !== player.pawnLocationId && !player.locationStates[l.id]?.isLocked);
  if (dests.length === 0) return player.pawnLocationId;

  // Pre-ordenar por una pasada rápida (rollout depth 1) para priorizar los candidatos más
  // prometedores antes de gastar la simulación completa en todos.
  //
  // NOTA: se probó ampliar este preordenado con el destino de mayor `computeLocationValue()` —
  // igual que ya se hace con el destino favorito del rival humano — pero medido con el
  // simulador SUBIÓ las partidas estancadas (jhon-vs-hook: 1/12 → 5/12). computeLocationValue()
  // se queda como señal solo informativa para el auditor (ver auditor.ts): útil para EXPLICAR
  // la elección, no fiable todavía para influir en ella sin más calibración.
  //
  // También se probó (2026-08-14) usar computeLocationValue()/estimateTurnsToGoal() como
  // DESEMPATE de última instancia entre destinos con `val` casi empatado (margen de 2) en vez de
  // como pre-ordenado — con la esperanza de que un desempate tan estrecho fuera seguro. No lo
  // fue: con épsilon=2, la mayoría de comparaciones de un turno caen dentro del margen (muchos
  // candidatos rondan valores parecidos, sobre todo cuando "no hacer nada" es la alternativa), así
  // que el desempate se disparaba casi siempre — reproduciendo el mismo daño que ya había dado el
  // preordenado directo. Medido con el simulador: jhon-vs-hook pasó de 27.1 a 33.4 rondas medias y
  // Garfio dobló su tasa de victorias (3/25 → 6/25); además el turno se volvió ~3.3× más lento
  // (143s → 490s en 25 partidas hook-vs-maléfica). Revertido. Lección: `computeLocationValue()`
  // no está calibrado para pesar en la elección de destino en NINGÚN punto del flujo — ni como
  // preordenado ni como desempate — mientras siga siendo una fórmula ad hoc no validada contra el
  // rollout real; solo es fiable como explicación posterior (auditor), no como señal de decisión.
  // Información oculta (Fase 1): cada destino se valora en varias copias con los mazos y la mano
  // del rival barajados, y se usa la media. El coste de llegada no depende del azar.
  const copies = determinizations(state, playerId);
  const hinted = dests
    .map(d => {
      const moved = movePawn(state, playerId, d.id);
      const { val } = bestActivateRollout(movePawn(copies[0], playerId, d.id), playerId, chosen, profile, 1);
      const arrivalCost = arrivalProgressCost(state, moved, playerId, chosen, profile);
      return { id: d.id, hint: val + arrivalCost };
    })
    .sort((a, b) => b.hint - a.hint)
    .slice(0, MOVE_BREADTH);

  const opponent = state.players.find(p => p.id !== playerId);
  const evaluated = hinted.map(({ id }) => {
    const arrivalCost = arrivalProgressCost(state, movePawn(state, playerId, id), playerId, chosen, profile);
    let scoreSum = 0;
    let threat = 0;
    let actionsCount = 0;
    for (const copy of copies) {
      const sim = simulateTurnAtDest(copy, playerId, id, chosen, profile);
      scoreSum += sim.scoreSum / copies.length;
      threat += (opponent ? estimateOpponentThreat(sim.finalState, opponent.id, profile) : 0) / copies.length;
      actionsCount = Math.max(actionsCount, sim.actionsCount);
    }
    // "Hizo algo" cuenta CUALQUIER acción real tomada (incluida Descartar para ciclar la mano,
    // que no consume una ranura de `usedActionSlotIndices` por ser una acción libre) — antes solo
    // se miraba `usedActionSlotIndices`, así que un destino cuya única acción viable era
    // Descartar (p. ej. Cabaña, ver memoria project_ai_maleficent_discard_move_deadlock_fix)
    // nunca se distinguía de un destino genuinamente sin nada que hacer, y el "no hacer nada"
    // (val=0 exacto) le ganaba siempre a Descartar (val ligeramente negativo) — la IA se quedaba
    // rebotando para siempre entre ubicaciones sin salida, ignorando la única que sí progresaba.
    return { destId: id, val: scoreSum + arrivalCost - threat * 0.4, didSomething: actionsCount > 0, scoreSum, threat, arrivalCost };
  });

  let best = evaluated.slice().sort((a, b) => b.val - a.val)[0];
  if (!best.didSomething) {
    const alt = evaluated.filter(e => e.didSomething).sort((a, b) => b.val - a.val)[0];
    if (alt && alt.val > best.val - NOOP_OVERRIDE_MARGIN) best = alt;
  }

  // Callejón sin salida de Poder: si ningún destino "gratis" (sin coste de llegada) tiene una
  // casilla de Ganar Poder libre ni deja hacer nada útil, el turno se repetirá idéntico para
  // siempre — la comparación de un solo turno no lo ve, porque "no perder nada" (val ≈ 0) siempre
  // le gana a pagar el coste de llegada. Caso real (2026-11-25, Maléfica): Fuego Verde en Montañas
  // y el Bosque, Héroes tapando el Poder del Castillo, 0 de Poder → rebotó Castillo↔Cabaña 6
  // turnos seguidos sin hacer nada, porque perder un Fuego Verde contaba −200. Ahí perder la
  // Maldición es el único camino: se elige el destino CON Poder que menos cuesta (val más alto).
  // Es una regla estructural, no un peso: solo se dispara cuando la alternativa es no progresar
  // nunca más (ver regla 2 de las directrices de ajuste de IA).
  const powerDead = findPowerDeadEndEscape(state, playerId, evaluated);
  if (powerDead) best = powerDead;
  if (AI_DEBUG_TRACE) {
    console.error(`[MOVE] from=${player.pawnLocationId} evaluated=${JSON.stringify(evaluated)} chosen=${best.destId}`);
  }
  return best.destId;
}

// ─── Orquestación del turno completo ───────────────────────────────────────────────

export function planTurn(
  state: GameState, playerId: PlayerId, profile?: OpponentProfile,
): { finalState: GameState; steps: GameState[]; audit: TurnAudit } {
  let s = state;
  const record: PlanRecord = {
    actionsTaken: [], ignoredAlternatives: [], steps: [],
    pressureSummary: [], riskBenefit: { benefit: 0, risk: 0 },
  };
  const ruleErrors: string[] = [];
  const roundNumber = s.roundNumber;
  const villainId = getPlayer(s, playerId).villainId;

  const { chosen, all, turnsToGoalEstimate } = chooseIntention(s, playerId, profile);

  s = maybeUseRaven(s, playerId, chosen, profile, record);
  s = maybeUseSherif(s, playerId, chosen, profile, record);

  if (s.turnPhase === TurnPhase.MOVE) {
    const player = getPlayer(s, playerId);
    if (player.skipNextMove) {
      // "Desaparecer": opcional, no obligación de quedarse (ver ActionPanel.tsx del jugador
      // humano) — se compara quedarse vs la mejor alternativa de moverse.
      const stay = runActivateSequence(skipMove(s, playerId), playerId, chosen, profile);
      const dest = pickMoveDestination(s, playerId, chosen, profile);
      const movedState = movePawn(s, playerId, dest);
      const arrivalCost = arrivalProgressCost(s, movedState, playerId, chosen, profile);
      const moved = runActivateSequence(movedState, playerId, chosen, profile);
      s = moved.scoreSum + arrivalCost > stay.scoreSum ? movedState : skipMove(s, playerId);
    } else {
      const plugin = getPlugin(player.villainId);
      const dests = plugin.locations.filter(loc => loc.id !== player.pawnLocationId && !player.locationStates[loc.id]?.isLocked);
      if (dests.length > 0) {
        s = movePawn(s, playerId, pickMoveDestination(s, playerId, chosen, profile));
      }
    }
    record.steps.push(s);
  }

  let turnScoreOptimal = 0;
  let turnScoreAchieved = 0;

  if (s.turnPhase === TurnPhase.ACTIVATE) {
    const { val: projected } = bestActivateRollout(s, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
    turnScoreOptimal = projected;
    const result = runActivateSequence(s, playerId, chosen, profile, record);
    s = result.finalState;
    turnScoreAchieved = result.scoreSum;
    // Si la IA acaba de ganar, el turno termina ahí: antes seguía (fin de acciones, robar y paso
    // de turno), y la "Jugada final" de la ventana de victoria —las líneas tras el último cambio
    // de turno— solo enseñaba "¡IA ha ganado!" en vez de la jugada ganadora.
    if (s.turnPhase === TurnPhase.ACTIVATE && !s.winner) s = endActivatePhase(s);
  }

  if (s.turnPhase === TurnPhase.DRAW && !s.winner) { s = drawCards(s, playerId); record.steps.push(s); }

  const audit: TurnAudit = {
    playerId,
    villainId,
    roundNumber,
    intentionScores: all.map(toSummary),
    chosenIntention: toSummary(chosen),
    actionsTaken: record.actionsTaken,
    ignoredAlternatives: record.ignoredAlternatives,
    ruleErrors,
    turnScoreAchieved,
    turnScoreOptimal: Math.max(turnScoreOptimal, turnScoreAchieved),
    turnsToGoalEstimate,
    pressureSummary: record.pressureSummary,
    riskBenefit: record.riskBenefit,
  };
  logTurnAudit(audit);

  return { finalState: s, steps: record.steps, audit };
}

// Exportados para runAIStep.ts (resolución de pendientes entre turnos, misma firma que antes).
export { resolveTrampaForAI as resolveTrampaForAIWithIntention, bestTrampaVanquish as bestTrampaVanquishWithIntention };
