// ─── Planificador ──────────────────────────────────────────────────────────────────
// Orquesta el turno completo: elige la intención (mayor score() entre universales + propias
// del villano), mueve el peón con lectura del rival, y en la fase ACTIVATE busca la SECUENCIA de
// acciones (no una acción suelta) que mejor sirve a esa intención, con rollout de varias jugadas
// para no ser ciego a combos ("Vencer al bloqueante → jugar la carta que libera"). Registra todo
// en un TurnAudit.
import { ActionType, CardType, TurnPhase } from '../../types';
import type { CardInstId, GameState, LocationId, PlayerId } from '../../types';
import { getPlugin, getEffectDef, locName } from '../../villains/registry';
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
import type { CuervoResolutionParams } from '../../engine/PendingStateResolver';
import { buildAIContext, getDeadHandCards } from './context';
import { universalIntentions } from './universalIntentions';
import { DEFAULT_VILLAIN_WEIGHTS, weightForCategory } from './villainWeights';
import { generateSlotCandidates, generatePayToDiscardCandidates, chooseCuervoAction, cuervoActionOptions } from './legalMoves';
import { scoreAction } from './actionScoring';
import { logTurnAudit } from './auditor';
import { determinizations } from './determinize';
import { isCapturingDecisions, logDecision, nextActionIndex } from './decisionLog';
import type { DecisionOption } from './decisionLog';
import { raceStatus, raceLabel, RACE_FATE_BREADTH } from './race';
import { pickByPlaybook, isPlaybookEnabled, filterAvoided, violatesAvoid, PLAYBOOK_STEERS_MOVE, describeThought } from './playbook';
import type {
  ActionScoreBreakdown, AuditedAction, IntentionDef, PlaybookRule, IntentionSummary, PressurePlacement, RiskBenefitSummary,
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
/** Fase 2 (mirar el turno siguiente): cuántas de las mejores acciones candidatas se valoran
 *  también por el turno siguiente (además de "no hacer nada más"), y con qué peso cuenta lo que
 *  se consigue en ese turno futuro (menos que lo de ahora: es incierto). */
const LOOKAHEAD_TOP = 3;
const LOOKAHEAD_DISCOUNT = 0.7;
/** Victoria/derrota en el turno imaginado: misma escala que FUTURE_WIN/LOSE de actionScoring. */
const FUTURE_WIN = 1_000_000;
/** Margen por debajo del cual se prefiere un destino que SÍ hace algo frente a uno que no hace
 *  nada, aunque puntúe un poco mejor — misma salvaguarda que el motor anterior (ver memoria
 *  project_ai_dest_noop_fix), reescalada a la magnitud de la puntuación por delta nueva. */
const NOOP_OVERRIDE_MARGIN = 50;
/** Opciones medibles del planificador (la prueba rápida las cambia para comparar). */
export const plannerOptions = {
  /** Fase 2: el futuro de una acción es el mejor entre seguir jugando y parar justo después
   *  (ver futOf en chooseActionUnderHiddenInfo). false = comportamiento anterior al 2026-12-09. */
  stopFloor: true,
};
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

/** Nombre legible de una acción (registro de depuración). */
const ACTION_NAME: Partial<Record<ActionType, string>> = {
  [ActionType.PLAY_CARD]: 'jugar carta', [ActionType.VANQUISH]: 'Vencer',
  [ActionType.MOVE_ITEM_ALLY]: 'mover Aliado/Objeto', [ActionType.GAIN_POWER]: 'ganar Poder',
  [ActionType.DISCARD]: 'descartar', [ActionType.MOVE_HERO]: 'mover Héroe',
};

function maybeUseRaven(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined, record: PlanRecord,
  log = false,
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
  // El Cuervo tiene que moverse a OTRA ubicación para actuar (ver activateRaven).
  const ravenLoc = s.allCards[ravenId]?.locationId;
  const openLocs = plugin.locations.filter(l => !player.locationStates[l.id]?.isLocked && l.id !== ravenLoc);
  const baseVal = quickValue(s, playerId, chosen, profile);
  let bestVal = baseVal;
  let bestDest: LocationId | undefined;
  const ravenOptions: DecisionOption[] = [];
  let bestOption: { action: ActionType; params: CuervoResolutionParams } | undefined;
  for (const loc of openLocs) {
    const afterRaven = activateRaven(s, playerId, ravenId, loc.id);
    // Todas las acciones posibles del Cuervo allí (no solo la que elegía una lista fija de
    // prioridades): se valora cada una y se queda la mejor (usuario, 2026-12-15).
    const options: ({ action: ActionType; params: CuervoResolutionParams } | undefined)[] =
      afterRaven.pendingCuervo ? cuervoActionOptions(afterRaven) : [undefined];
    for (const option of options) {
      let resolved = afterRaven;
      const resolvedAction = option?.action;
      if (option) resolved = resolveCuervo(resolved, option.action, option.params);
      // Jugadas prohibidas por el manual (p. ej. golpe final de Maléfica: no exponer una Maldición
      // antes de poder cerrar): el Cuervo no las hace.
      if (violatesAvoid(s, resolved, playerId, resolvedAction ?? ActionType.GAIN_POWER)) continue;
      const val = quickValue(resolved, playerId, chosen, profile);
      // Empate: se acepta si la acción es productiva (jugar carta, Vencer, mover Aliado/Objeto) o
      // Ganar Poder estando por debajo de la reserva. Antes Ganar Poder nunca valía en empate
      // (prueba antigua: activaciones de relleno bajaban victorias), y el Cuervo se quedaba quieto
      // la mitad de los turnos (40 de 81 en 10 partidas vs Juan, 2026-12-15).
      // Ganar Poder cuenta siempre que sume (usuario, 2026-12-15: "todas las acciones son
      // importantes"). Antes solo contaba por debajo de la reserva de Poder y el Cuervo pasó 7
      // rondas quieto en una partida real vs la Reina.
      const gainsPower = resolvedAction === ActionType.GAIN_POWER
        && getPlayer(resolved, playerId).power > getPlayer(s, playerId).power;
      const isProductive = resolvedAction === ActionType.PLAY_CARD
        || resolvedAction === ActionType.VANQUISH
        || resolvedAction === ActionType.MOVE_ITEM_ALLY
        || gainsPower;
      const beats = isProductive ? val > bestVal - 1e-9 : val > bestVal;
      if (beats) { bestVal = val; bestDest = loc.id; bestOption = option; }
      if (log) {
        ravenOptions.push({
          opcion: `Cuervo a ${locName(loc.id)}${resolvedAction ? ` (${ACTION_NAME[resolvedAction] ?? resolvedAction})` : ''}`,
          puntuacion: val - baseVal,
          detalle: { accionProductiva: isProductive ? 1 : 0 },
        });
      }
    }
  }
  // Ciclo del Cuervo (VillainPlugin.ravenCycle): si su mejor jugada no era Vencer ni jugar una carta clave,
  // descartar de una vez todo lo que no es clave (como el usuario con Maléfica: El Cuervo descarta
  // en La Cabaña y el peón gana Poder en El Bosque). El valor de un solo paso no ve el robo de mano
  // nueva al final del turno, así que antes casi nunca elegía descartar.
  // Solo cede ante Vencer o jugar una carta CLAVE (una Maldición, el Cetro…): un Aliado suelto no
  // (el usuario, rondas 10 y 12, descartó Aliados en vez de jugarlos).
  const playedId = bestOption?.action === ActionType.PLAY_CARD ? bestOption.params.cardInstId : undefined;
  const productiveBest = bestOption?.action === ActionType.VANQUISH
    || (!!playedId && !!s.allCards[playedId] && (plugin.archetypeKeep?.(s, s.allCards[playedId], playerId) ?? true));
  if (!productiveBest && plugin.ravenCycle?.(s, playerId)) {
    const hand = player.handInstIds.map(id => s.allCards[id]).filter(Boolean);
    const cycleIds = hand.filter(c => !plugin.archetypeKeep?.(s, c, playerId)).map(c => c.instId);
    let cycleVal = -Infinity;
    for (const loc of openLocs) {
      const afterRaven = activateRaven(s, playerId, ravenId, loc.id);
      if (!afterRaven.pendingCuervo) continue;
      if (!cuervoActionOptions(afterRaven).some(o => o.action === ActionType.DISCARD)) continue;
      const option = { action: ActionType.DISCARD, params: { cardInstIds: cycleIds } as CuervoResolutionParams };
      const resolved = resolveCuervo(afterRaven, option.action, option.params);
      if (violatesAvoid(s, resolved, playerId, ActionType.DISCARD)) continue;
      const val = quickValue(resolved, playerId, chosen, profile);
      if (val > cycleVal) { cycleVal = val; bestDest = loc.id; bestOption = option; }
    }
    if (log && cycleVal > -Infinity) {
      ravenOptions.push({ opcion: `Ciclo del Cuervo: descartar ${cycleIds.length} cartas no clave`, puntuacion: cycleVal - baseVal });
    }
  }
  if (log) {
    logDecision(() => ({
      fase: 'Cuervo (antes de mover)',
      opciones: [{ opcion: 'No usar el Cuervo', puntuacion: 0 }, ...ravenOptions],
      elegida: bestDest ? `Cuervo a ${locName(bestDest)}` : 'No usar el Cuervo',
      motivo: 'Acción extra sin mover el peón (no rompe Maldiciones de la ubicación de destino). Se usa si mejora el '
        + 'valor del estado; en empate solo si la acción es productiva (jugar carta, Vencer, mover Aliado/Objeto).',
    }));
  }
  if (bestDest) {
    s = activateRaven(s, playerId, ravenId, bestDest);
    if (s.pendingCuervo) {
      const { action, params } = bestOption ?? chooseCuervoAction(s);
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
  // Jugadas prohibidas por el manual del villano: ni se juegan ni se simulan.
  return filterAvoided(state, playerId, out);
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

// ─── Mirar el turno siguiente (Fase 2) ─────────────────────────────────────────────

const emptyRecord = (): PlanRecord => ({
  actionsTaken: [], ignoredAlternatives: [], steps: [], pressureSummary: [], riskBenefit: { benefit: 0, risk: 0 },
});

/** Acaba el turno en curso (fase ACTIVATE) jugando de forma voraz, y pasa el turno. */
function finishTurnGreedy(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): GameState {
  let s = state;
  if (s.turnPhase === TurnPhase.ACTIVATE && !s.winner) s = runActivateSequence(s, playerId, chosen, profile).finalState;
  if (s.turnPhase === TurnPhase.ACTIVATE && !s.winner) s = endActivatePhase(s);
  if (s.turnPhase === TurnPhase.DRAW && !s.winner) s = drawCards(s, playerId);
  return s;
}

/** Termina el turno YA, sin más acciones ("no hacer nada más"). */
function stopTurn(state: GameState, playerId: PlayerId): GameState {
  let s = state;
  if (s.turnPhase === TurnPhase.ACTIVATE && !s.winner) s = endActivatePhase(s);
  if (s.turnPhase === TurnPhase.DRAW && !s.winner) s = drawCards(s, playerId);
  return s;
}

/**
 * Un turno completo jugado deprisa (para imaginar el turno del rival y el siguiente propio):
 * intención, Cuervo/Sheriff, el destino que mejor pinta a un paso y la fase de acciones voraz.
 * Sin copias barajadas ni amenaza del rival: ya corre sobre una copia y es solo una estimación.
 */
function quickTurn(
  state: GameState, playerId: PlayerId, profile: OpponentProfile | undefined,
): { state: GameState; score: number } {
  if (state.winner || state.players[state.currentPlayerIndex]?.id !== playerId) return { state, score: 0 };
  const { chosen } = chooseIntention(state, playerId, profile);
  let s = maybeUseRaven(state, playerId, chosen, profile, emptyRecord());
  s = maybeUseSherif(s, playerId, chosen, profile, emptyRecord());
  if (s.turnPhase === TurnPhase.MOVE) {
    const player = getPlayer(s, playerId);
    const dests = getPlugin(player.villainId).locations
      .filter(l => l.id !== player.pawnLocationId && !player.locationStates[l.id]?.isLocked);
    if (player.skipNextMove || dests.length === 0) {
      s = skipMove(s, playerId);
    } else {
      let bestDest = dests[0].id;
      let bestHint = -Infinity;
      for (const d of dests) {
        const moved = movePawn(s, playerId, d.id);
        const hint = bestActivateRollout(moved, playerId, chosen, profile, 1).val
          + arrivalProgressCost(s, moved, playerId, chosen, profile);
        if (hint > bestHint) { bestHint = hint; bestDest = d.id; }
      }
      s = movePawn(s, playerId, bestDest);
    }
  }
  let score = 0;
  if (s.turnPhase === TurnPhase.ACTIVATE && !s.winner) {
    const run = runActivateSequence(s, playerId, chosen, profile);
    s = run.finalState;
    score = run.scoreSum;
  }
  if (s.turnPhase === TurnPhase.ACTIVATE && !s.winner) s = endActivatePhase(s);
  if (s.turnPhase === TurnPhase.DRAW && !s.winner) s = drawCards(s, playerId);
  return { state: s, score };
}

/**
 * Lo que vale el FUTURO a partir de un estado con el turno propio ya terminado: el turno del
 * rival (jugado por su propia IA, en rápido) y el siguiente turno propio. Si entre medias gana
 * el rival, o si gano al empezar mi turno (objetivos "Empieza tu turno con…"), cuenta como una
 * victoria/derrota real.
 */
function futureValue(endedState: GameState, playerId: PlayerId, profile: OpponentProfile | undefined): number {
  let s = endedState;
  if (s.winner) return s.winner === playerId ? FUTURE_WIN : -FUTURE_WIN;
  const opponentId = s.players[s.currentPlayerIndex]?.id;
  if (opponentId && opponentId !== playerId) s = quickTurn(s, opponentId, profile).state;
  if (s.winner) return s.winner === playerId ? FUTURE_WIN : -FUTURE_WIN;
  const mine = quickTurn(s, playerId, profile);
  if (mine.state.winner) return mine.state.winner === playerId ? FUTURE_WIN : -FUTURE_WIN;
  return mine.score;
}

// ─── Carrera de victoria: ¿gana el rival en su próximo turno? ─────────────────────
//
// Solo se usa con la alerta encendida (rival ≥ RACE_ALERT_PROGRESS, ver race.ts). No es un peso:
// se simula el turno del rival y se mira si gana. Perder vale lo mismo que en la Fase 2
// (−FUTURE_WIN con el descuento del turno futuro), así que solo cambia una decisión cuando de
// verdad cambia el resultado de la partida.

const RACE_LOSS = LOOKAHEAD_DISCOUNT * FUTURE_WIN;

/**
 * Con mi turno ya terminado, ¿gana el rival en su próximo turno?
 *  · Si ya cumple un objetivo "al empezar el turno" (Maléfica, Juan), el motor lo marca al
 *    pasarle el turno: `endedState.winner`.
 *  · Si gana durante su turno (Garfio, Reina), se ve tras jugarlo en rápido.
 *  · Si Maléfica/Juan acaban SU turno con el objetivo cumplido, aún me queda mi turno para
 *    deshacerlo: se juega en rápido y, si no lo deshago, gana al empezar el suyo (mismo horizonte
 *    que futureValue de la Fase 2).
 */
function opponentWinsNext(endedState: GameState, playerId: PlayerId, profile: OpponentProfile | undefined): boolean {
  if (endedState.winner) return endedState.winner !== playerId;
  const oppId = endedState.players[endedState.currentPlayerIndex]?.id;
  if (!oppId || oppId === playerId) return false;
  let s = quickTurn(endedState, oppId, profile).state;
  if (s.winner) return s.winner !== playerId;
  const oppPlugin = getPlugin(getPlayer(s, oppId).villainId);
  if (!oppPlugin.winsAtTurnStart || !oppPlugin.checkWinCondition(s, oppId)) return false;
  s = quickTurn(s, playerId, profile).state;
  return !!s.winner && s.winner !== playerId;
}

/** Fracción de mundos en que el rival gana tras esta jugada (acabando mi turno de forma voraz).
 *  `sampleHidden`: en la partida real se barajan la mano y los mazos del rival; dentro de una
 *  copia ya barajada basta con un mundo. */
function loseRateAfter(
  afterAction: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
  sampleHidden: boolean,
): number {
  const worlds = sampleHidden ? determinizations(afterAction, playerId) : [afterAction];
  let lost = 0;
  for (const w of worlds) {
    if (opponentWinsNext(finishTurnGreedy(w, playerId, chosen, profile), playerId, profile)) lost++;
  }
  return lost / worlds.length;
}

/**
 * Qué resolución de Destino frena al rival. Prueba las variantes en su orden (la primera es la
 * que se habría elegido igualmente) y se queda con la de MENOR riesgo de derrota; a igual riesgo,
 * la primera. Así solo cambia la carta/ubicación cuando eso cambia ganar o perder: comparar
 * variantes por su valor futuro fino mete ruido (lección de la Fase 1), ganar/perder no.
 */
function pickFateAgainstRace(
  variants: ScoredAction[], playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
  sampleHidden: boolean,
): { pick: ScoredAction; loseRate: number; tried: { label: string; loseRate: number }[] } {
  let pick = variants[0];
  let best = Infinity;
  const tried: { label: string; loseRate: number }[] = [];
  for (const v of variants.slice(0, RACE_FATE_BREADTH)) {
    const rate = loseRateAfter(autoResolveOwnPendings(v.resultState, playerId, chosen, profile), playerId, chosen, profile, sampleHidden);
    tried.push({ label: v.label, loseRate: rate });
    if (rate < best - 1e-9) { pick = v; best = rate; }
    if (best === 0) break;
  }
  return { pick, loseRate: best, tried };
}

/** Desglose de la puntuación de una jugada para el registro de depuración. */
function breakdownDetail(b: ActionScoreBreakdown): Record<string, number> {
  return {
    progreso: b.progress,
    impactoRival: b.enemyImpact,
    economia: b.economy,
    sinergiaMano: b.handSynergy,
    preparacionVictoria: b.victoryPrep,
    alineacionIntencion: b.intentionAlignment,
    presionDestino: b.pressureScore,
    colocacionAliados: b.allyPlacement,
    ajustesCartaYSinergia: b.searchBonus,
    ...Object.fromEntries(Object.entries(b.cardAdjustments ?? {}).map(([k, v]) => [`ajuste_${k}`, v])),
    penalizacionInutil: b.uselessPenalty,
    totalInmediato: b.total,
  };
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
/** Texto legible de una jugada a partir de su clave (para el registro de depuración). */
function keyLabel(k: string, repOf: (k: string) => ScoredAction | undefined): string {
  if (k.startsWith('FATE:')) return 'Destino (qué carta y dónde se elige al verlas)';
  return repOf(k)?.label ?? k;
}

function chooseActionUnderHiddenInfo(
  state: GameState, playerId: PlayerId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): { next: ScoredAction | null; val: number; continuation: number; raceRescue?: boolean } {
  const totals = new Map<string, { sum: number; contSum: number; n: number; isFate: boolean }>();
  const copies = determinizations(state, playerId);
  const perCopy: Map<string, RankedAction>[] = [];
  const race = raceStatus(state, playerId);
  /** Destinos que, con la alerta encendida, frenan una victoria del rival en alguna copia. */
  const raceRescueKeys = new Set<string>();
  for (const copy of copies) {
    const { ranked, all: allInCopy } = rankFirstActions(copy, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
    // Dentro de una copia, una misma jugada puede tener varias variantes (p. ej. las distintas
    // resoluciones de Destino): cuenta la mejor.
    const bestPerKey = new Map<string, RankedAction>();
    for (const r of ranked) {
      const k = actionKey(r.cand);
      if (!bestPerKey.has(k) || r.total > bestPerKey.get(k)!.total) bestPerKey.set(k, r);
    }
    // Carrera: si el rival está cerca de ganar, cada casilla de Destino se representa por la
    // resolución que le frena (si alguna lo hace), aunque no fuera de las mejor puntuadas hoy.
    if (race.alert) {
      const fateByKey = new Map<string, ScoredAction[]>();
      for (const c of allInCopy) {
        if (c.kind !== ActionType.FATE) continue;
        const k = actionKey(c);
        fateByKey.set(k, [...(fateByKey.get(k) ?? []), c]);
      }
      for (const [k, variants] of fateByKey) {
        const current = bestPerKey.get(k)?.cand;
        const ordered = current ? [current, ...variants.filter(v => v !== current)] : variants;
        const { pick, loseRate } = pickFateAgainstRace(ordered, playerId, chosen, profile, false);
        if (pick !== current && loseRate === 0) {
          bestPerKey.set(k, { cand: pick, total: pick.breakdown.total, continuation: 0 });
          raceRescueKeys.add(k);
        }
      }
    }
    perCopy.push(bestPerKey);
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

  // Fase 2: las LOOKAHEAD_TOP mejores acciones y "no hacer nada más" se comparan también por lo
  // que dejan para el turno siguiente (tras el turno del rival). Así una carta que rinde en
  // turnos futuros (Cuervo, Reloj…) o dejar el objetivo cumplido y a salvo cuentan ya hoy.
  // Opciones DISTINTAS: la misma carta jugada en varias ubicaciones cuenta una vez (su mejor
  // ubicación). Si no, variantes casi iguales ("Jugar Desaparecer" en 4 sitios) llenaban los
  // huecos y una carta como el Cuervo, que hoy puntúa algo negativo, nunca se miraba a futuro.
  const repOf = (k: string) => perCopy.find(m => m.has(k))?.get(k)?.cand;
  const groupOf = (k: string) => {
    const c = repOf(k);
    return c?.kind === ActionType.PLAY_CARD && c.cardInstId ? `PLAY:${state.allCards[c.cardInstId]?.name ?? c.cardInstId}` : k;
  };
  const bestPerGroup = new Map<string, { k: string; mean: number; isFate: boolean; cont: number }>();
  for (const [k, t] of totals) {
    const g = groupOf(k);
    const e = { k, mean: t.sum / t.n, isFate: t.isFate, cont: t.contSum / t.n };
    if (!bestPerGroup.has(g) || e.mean > bestPerGroup.get(g)!.mean) bestPerGroup.set(g, e);
  }
  const top = [...bestPerGroup.values()]
    .sort((a, b) => b.mean - a.mean)
    .slice(0, LOOKAHEAD_TOP);
  // Un Destino que frena la victoria del rival se mira siempre a futuro, aunque hoy puntúe poco:
  // es justo ahí (el turno del rival) donde se ve su valor.
  for (const k of raceRescueKeys) {
    const t = totals.get(k);
    if (t && !top.some(x => x.k === k)) top.push({ k, mean: t.sum / t.n, isFate: t.isFate, cont: t.contSum / t.n });
  }
  if (top.length > 0) {
    const futOf = (k: string | null) => {
      let sum = 0;
      copies.forEach((copy, i) => {
        if (k === null) { sum += futureValue(stopTurn(copy, playerId), playerId, profile); return; }
        const r = perCopy[i].get(k);
        if (!r) return;
        const after = autoResolveOwnPendings(r.cand.resultState, playerId, chosen, profile);
        // Lo mejor entre seguir jugando (voraz) y parar justo después de esta acción. "No hacer
        // nada más" se valora parando; si la acción solo se valorase con la continuación voraz, una
        // continuación mala hundía su futuro y "parar" ganaba incluso a jugadas gratis. Partida
        // real (2026-12-09): Maléfica en El Bosque con 1 de Poder terminó el turno sin hacer
        // Ganar 3 (futuro: parar 42,3 · Ganar Poder y seguir 12,8).
        const greedy = futureValue(finishTurnGreedy(after, playerId, chosen, profile), playerId, profile);
        sum += plannerOptions.stopFloor ? Math.max(greedy, futureValue(stopTurn(after, playerId), playerId, profile)) : greedy;
      });
      return sum / copies.length;
    };
    let lookKey: string | null = null;
    const stopFut = futOf(null);
    let lookVal = LOOKAHEAD_DISCOUNT * stopFut;
    let lookCont = 0;
    let lookBase = 0;
    const futByKey = new Map<string, number>(); // solo para el registro de depuración
    for (const t of top) {
      const fut = futOf(t.k);
      futByKey.set(t.k, fut);
      const v = t.mean + LOOKAHEAD_DISCOUNT * fut;
      if (beatsBest(t.isFate, v, lookVal)) { lookKey = t.k; lookVal = v; lookCont = t.cont; lookBase = t.mean; }
    }
    if (isCapturingDecisions()) {
      const chosenKey = lookKey;
      logDecision(() => ({
        fase: `Acción ${nextActionIndex()}`,
        opciones: [
          { opcion: 'No hacer nada más (terminar el turno)', puntuacion: LOOKAHEAD_DISCOUNT * stopFut, detalle: { valorFuturo: stopFut } },
          ...[...totals.entries()].map(([k, t]): DecisionOption => {
            const mean = t.sum / t.n;
            const fut = futByKey.get(k);
            const rep = repOf(k);
            const detalle: Record<string, number> = {
              ...(rep ? breakdownDetail(rep.breakdown) : {}),
              mediaTurnoActual: mean,
              ...(fut === undefined ? {} : { valorFuturo: fut }),
              ...(raceRescueKeys.has(k) ? { frenaVictoriaRival: 1 } : {}),
            };
            return { opcion: keyLabel(k, repOf), puntuacion: fut === undefined ? mean : mean + LOOKAHEAD_DISCOUNT * fut, detalle };
          }),
        ],
        elegida: chosenKey === null ? 'No hacer nada más (terminar el turno)' : keyLabel(chosenKey, repOf),
        motivo: `${raceLabel(race)}${raceRescueKeys.size > 0 ? ' Hay un Destino que frena su victoria: se compara a futuro.' : ''}\n` + (chosenKey === null
          ? `${top.length === 1 ? 'La única opción candidata no mejora' : `Ninguna de las ${top.length} mejores opciones mejora`} "no hacer nada más" sumando el turno siguiente (× ${LOOKAHEAD_DISCOUNT}).`
          : `Mejor valor ${top.length === 1 ? 'de la única opción candidata' : `de las ${top.length} mejores opciones`} mirando el turno siguiente: media del turno actual en ${copies.length} copias barajadas + ${LOOKAHEAD_DISCOUNT} × valor del turno siguiente (tras el del rival).`)
          + ' El desglose (progreso, impacto en el rival, sinergia de mano/cartas muertas, alineación con la intención…) es el de la jugada en la primera copia.',
      }));
    }
    if (AI_DEBUG_TRACE) console.error(`[LOOK] todas=${[...totals.entries()].map(([k, t]) => `${k}=${(t.sum / t.n).toFixed(1)}`).join(' ; ')} | top=${top.map(t => t.k).join(',')} | futuro: parar=${stopFut.toFixed(1)} ${[...futByKey].map(([k, f]) => `${k}=${f.toFixed(1)}`).join(' ')} | elegida=${lookKey}`);
    if (lookKey === null) return { next: null, val: 0, continuation: 0 };
    bestKey = lookKey; bestVal = lookBase; bestCont = lookCont;
  }

  // Nada puntúa positivo en ninguna copia: el último recurso de siempre (ciclar la mano con
  // Descartar) no depende del azar, se decide sobre la partida real.
  if (!bestKey) {
    const fallback = bestActivateRollout(state, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH);
    logDecision(() => ({
      fase: `Acción ${nextActionIndex()}`,
      opciones: [],
      elegida: fallback.next?.label ?? 'No hacer nada más (terminar el turno)',
      motivo: 'Ninguna opción puntúa por encima de "no hacer nada" en las copias barajadas: último recurso (ciclar la mano con Descartar si se puede).',
    }));
    return fallback;
  }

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
  if (pick && race.alert && pick.cand.kind === ActionType.FATE) {
    const others = all.filter(c => actionKey(c) === bestKey && c !== pick!.cand);
    const res = pickFateAgainstRace([pick.cand, ...others], playerId, chosen, profile, true);
    logDecision(() => ({
      fase: 'Destino: qué carta y dónde',
      opciones: res.tried.map(t => ({ opcion: t.label, puntuacion: -RACE_LOSS * t.loseRate, detalle: { riesgoDerrota: t.loseRate } })),
      elegida: res.pick.label,
      motivo: `${raceLabel(race)} Se elige la resolución con menor riesgo de que el rival gane en su próximo turno `
        + `(simulado en ${copies.length} copias con su mano y mazos barajados); a igual riesgo, la mejor puntuada.`,
    }));
    return { next: res.pick, val: bestVal, continuation: bestCont, raceRescue: res.loseRate < 1 };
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
): { finalState: GameState; scoreSum: number; actionsCount: number; topRulePriority: number } {
  let s = autoResolveOwnPendings(state, playerId, chosen, profile);
  let scoreSum = 0;
  let actionsCount = 0;
  let iterations = 0;
  /** Prioridad de la regla del manual más fuerte que se cumplió en esta secuencia (0 = ninguna). */
  let topRulePriority = 0;
  while (s.turnPhase === TurnPhase.ACTIVATE && !s.winner && iterations++ < MAX_ACTIVATE_ITERATIONS) {
    const immediate = record || isPlaybookEnabled(getPlayer(s, playerId).villainId)
      ? generateAllScoredCandidates(s, playerId, chosen, profile) : null;
    if (record && AI_DEBUG_TRACE) {
      const pl = getPlayer(s, playerId);
      const avail = getAvailableSlotIndices(s, playerId, pl.pawnLocationId);
      console.error(`[TRACE] pawn=${pl.pawnLocationId} avail=${JSON.stringify(avail)} immediate=${immediate!.length} top=${immediate!.slice(0,3).map(c=>`${c.label}:${c.breakdown.total.toFixed(1)}`).join(',')}`);
    }
    // Manual de juego: si una regla del villano aplica, se hace esa jugada. Única excepción: con
    // la alerta de carrera, si la búsqueda encuentra un Destino que frena la victoria del rival,
    // manda el Destino (perder la partida pesa más que cualquier regla).
    const ruled = immediate ? pickByPlaybook(s, playerId, immediate) : null;
    let next: ScoredAction | null;
    let continuation = 0;
    let viaRule: PlaybookRule | null = null;
    if (record) {
      const searched = !ruled || raceStatus(s, playerId).alert ? chooseActionUnderHiddenInfo(s, playerId, chosen, profile) : null;
      if (ruled && !searched?.raceRescue) {
        next = ruled.cand;
        viaRule = ruled.rule;
        // Destino por una regla con la alerta de carrera: qué carta y dónde se elige por si
        // frena la victoria del rival (simulado), no por la puntuación — esta casi no valora las
        // Monedas que Robar a los Ricos le quita a Juan, porque son recuperables.
        if (next.kind === ActionType.FATE && raceStatus(s, playerId).alert) {
          const ruleNext = next;
          const variants = [ruleNext, ...immediate!.filter(c => c !== ruleNext && c.kind === ActionType.FATE && c.slotIdx === ruleNext.slotIdx)];
          next = pickFateAgainstRace(variants, playerId, chosen, profile, true).pick;
        }
      } else {
        next = searched!.next;
        continuation = searched!.continuation;
      }
    } else if (ruled) {
      next = ruled.cand;
      viaRule = ruled.rule;
    } else {
      ({ next, continuation } = bestActivateRollout(s, playerId, chosen, profile, ACTIVATE_ROLLOUT_DEPTH));
    }
    if (viaRule) {
      topRulePriority = Math.max(topRulePriority, viaRule.priority);
      if (record) {
        const rule = viaRule;
        const pickedLabel = next!.label;
        logDecision(() => ({
          fase: `Acción ${nextActionIndex()} (manual de juego)`,
          opciones: immediate!.slice(0, 8).map(c => ({
            opcion: c.label,
            puntuacion: c.breakdown.total,
            detalle: { ...breakdownDetail(c.breakdown), cumpleRegla: rule.matches(s, c, playerId) ? 1 : 0 },
          })),
          elegida: pickedLabel,
          motivo: `Regla del manual "${rule.name}" (prioridad ${rule.priority}): se hace siempre que sea posible, `
            + 'por delante de la puntuación por pesos. Entre las jugadas que la cumplen, la mejor puntuada.\n'
            + raceLabel(raceStatus(s, playerId)),
        }));
      }
    }
    if (!next) break;
    s = autoResolveOwnPendings(next.resultState, playerId, chosen, profile);
    scoreSum += next.breakdown.total;
    actionsCount++;
    if (record) {
      // Combo: la continuación que habilita esta acción vale bastante más que su propio delta —
      // el rollout la eligió por lo que viene DESPUÉS, no por sí sola.
      const isCombo = continuation >= COMBO_CONTINUATION_THRESHOLD;
      record.actionsTaken.push({
        label: next.label, total: next.breakdown.total,
        ...(isCombo ? { isCombo: true } : {}), ...(viaRule ? { rule: viaRule.name } : {}),
      });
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
  return { finalState: s, scoreSum, actionsCount, topRulePriority };
}

// ─── Fase MOVE: destino con lectura del rival ──────────────────────────────────────

function simulateTurnAtDest(
  state: GameState, playerId: PlayerId, dest: LocationId, chosen: IntentionDef, profile: OpponentProfile | undefined,
): { finalState: GameState; scoreSum: number; actionsCount: number; topRulePriority: number } {
  const moved = movePawn(state, playerId, dest);
  const { finalState, scoreSum, actionsCount, topRulePriority } = runActivateSequence(moved, playerId, chosen, profile);
  let s = finalState;
  if (s.turnPhase === TurnPhase.ACTIVATE) s = endActivatePhase(s);
  if (s.turnPhase === TurnPhase.DRAW) s = drawCards(s, playerId);
  return { finalState: s, scoreSum, actionsCount, topRulePriority };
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
  return quickStateValue(moved, playerId, chosen, profile) - quickStateValue(state, playerId, chosen, profile)
    - KEY_CARD_LOSS * keyCardsLostOnArrival(state, moved, playerId);
}

/** Coste de perder una carta clave de la mano al llegar a un destino. Grande a propósito: la
 *  carta clave es la que gana o abre la victoria (el Mapa de Garfio, la última Maldición...). */
const KEY_CARD_LOSS = 50;

/**
 * Cartas clave (VillainPlugin.archetypeKeep o la carta de cierre, sin contar las muertas) que
 * estaban en la mano y ya no están tras mover el peón — p. ej. Tic Tac, que hace descartar la
 * mano al llegar a su ubicación. Indicación del usuario (2026-12-11): Tic Tac no paraliza, solo
 * cuesta la mano; ir a su ubicación compensa o no según lo que se pierda. Perder cartas que no
 * son clave no cuenta (es casi ciclar la mano), así que con una mano de relleno se puede ir.
 */
function keyCardsLostOnArrival(state: GameState, moved: GameState, playerId: PlayerId): number {
  const plugin = getPlugin(getPlayer(state, playerId).villainId);
  const keep = plugin.archetypeKeep;
  const closing = plugin.closing?.isClosingCard;
  if (!keep && !closing) return 0;
  const after = new Set(getPlayer(moved, playerId).handInstIds);
  const dead = new Set(getDeadHandCards(state, playerId));
  return getPlayer(state, playerId).handInstIds.filter(id => {
    const c = state.allCards[id];
    return c && !after.has(id) && !dead.has(id) && (keep?.(state, c, playerId) || closing?.(c));
  }).length;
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

  // Carrera (alerta encendida): 1 si tras mi turno simulado en `dest` el rival gana en su
  // próximo turno y ni siquiera un Destino desde ahí lo evita; 0 si no gana o si se le frena.
  const destLoses = (copy: GameState, simFinal: GameState, dest: LocationId): number => {
    if (!opponentWinsNext(simFinal, playerId, profile)) return 0;
    const arrived = autoResolveOwnPendings(movePawn(copy, playerId, dest), playerId, chosen, profile);
    if (arrived.turnPhase !== TurnPhase.ACTIVATE || arrived.winner) return 1;
    const fates = generateAllScoredCandidates(arrived, playerId, chosen, profile).filter(c => c.kind === ActionType.FATE);
    if (fates.length === 0) return 1;
    return pickFateAgainstRace(fates, playerId, chosen, profile, false).loseRate;
  };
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
  const race = raceStatus(state, playerId);
  const evaluated = hinted.map(({ id }) => {
    const arrivalCost = arrivalProgressCost(state, movePawn(state, playerId, id), playerId, chosen, profile);
    let scoreSum = 0;
    let threat = 0;
    let actionsCount = 0;
    let loseRate = 0;
    // Regla del manual que se cumple en este destino EN TODAS las copias (la mano es la misma).
    let rulePriority = Infinity;
    for (const copy of copies) {
      const sim = simulateTurnAtDest(copy, playerId, id, chosen, profile);
      scoreSum += sim.scoreSum / copies.length;
      threat += (opponent ? estimateOpponentThreat(sim.finalState, opponent.id, profile) : 0) / copies.length;
      actionsCount = Math.max(actionsCount, sim.actionsCount);
      if (race.alert) loseRate += destLoses(copy, sim.finalState, id) / copies.length;
      rulePriority = Math.min(rulePriority, sim.topRulePriority);
    }
    // "Hizo algo" cuenta CUALQUIER acción real tomada (incluida Descartar para ciclar la mano,
    // que no consume una ranura de `usedActionSlotIndices` por ser una acción libre) — antes solo
    // se miraba `usedActionSlotIndices`, así que un destino cuya única acción viable era
    // Descartar (p. ej. Cabaña, ver memoria project_ai_maleficent_discard_move_deadlock_fix)
    // nunca se distinguía de un destino genuinamente sin nada que hacer, y el "no hacer nada"
    // (val=0 exacto) le ganaba siempre a Descartar (val ligeramente negativo) — la IA se quedaba
    // rebotando para siempre entre ubicaciones sin salida, ignorando la única que sí progresaba.
    return {
      destId: id, val: scoreSum + arrivalCost - threat * 0.4 - RACE_LOSS * loseRate,
      didSomething: actionsCount > 0, scoreSum, threat, arrivalCost, loseRate,
      rulePriority: Number.isFinite(rulePriority) ? rulePriority : 0,
    };
  });

  let best = evaluated.slice().sort((a, b) => b.val - a.val)[0];
  // Manual de juego: si en algún destino se puede cumplir una regla fuerte (carta clave, objetivo),
  // se va al de la regla más prioritaria (a igual prioridad, el de mejor valor). Nunca a un destino
  // con más riesgo de derrota que el mínimo posible (carrera), ni a uno que rompe progreso propio
  // al llegar: pisar un Fuego Verde y volver a maldecir esa ubicación cumple "Maldición en una
  // ubicación sin maldecir" sin ganar nada.
  const minLose = Math.min(...evaluated.map(e => e.loseRate));
  const steer = evaluated
    .filter(e => e.rulePriority >= PLAYBOOK_STEERS_MOVE && e.loseRate <= minLose + 1e-9 && e.arrivalCost > -FREE_ARRIVAL_EPS)
    .sort((a, b) => b.rulePriority - a.rulePriority || b.val - a.val)[0];
  if (steer) best = steer;
  else if (!best.didSomething) {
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
  // (Con la alerta de carrera, el escape nunca puede llevar a un destino con más riesgo de derrota.)
  const powerDead = steer ? null : findPowerDeadEndEscape(state, playerId, evaluated);
  if (powerDead && powerDead.loseRate <= best.loseRate) best = powerDead;
  logDecision(() => ({
    fase: 'Mover peón',
    opciones: evaluated.map(e => ({
      opcion: `Ir a ${locName(e.destId)}`,
      puntuacion: e.val,
      detalle: {
        turnoActual: e.scoreSum,
        // Negativo = romper progreso propio al llegar (p. ej. pisar un Fuego Verde de Maléfica).
        costeLlegada: e.arrivalCost,
        amenazaRival: e.threat,
        ...(race.alert ? { riesgoDerrota: e.loseRate, penalizacionCarrera: -RACE_LOSS * e.loseRate } : {}),
        ...(e.rulePriority > 0 ? { reglaManualPrioridad: e.rulePriority } : {}),
      },
    })),
    elegida: `Ir a ${locName(best.destId)}`,
    motivo: `${raceLabel(race)}\n` + (steer
      ? `Manual de juego: en ${locName(steer.destId)} se cumple una regla de prioridad ${steer.rulePriority} (≥ ${PLAYBOOK_STEERS_MOVE}: carta clave u objetivo), así que se va allí aunque otro destino puntúe más.`
      : powerDead && best === powerDead
      ? 'Callejón sin Poder: ningún destino sin coste da Poder; se acepta perder progreso en el destino con Ganar Poder.'
      : `Mejor valor medio en ${copies.length} copias barajadas: turno simulado + coste de llegada (pérdida de progreso propio) − 0,4 × amenaza del rival${race.alert ? ` − ${RACE_LOSS} × riesgo de que el rival gane en su próximo turno (contando el Destino que se pueda hacer allí)` : ''}${best.didSomething ? '' : ' (aunque no haga nada)'}.`),
  }));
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

  s = maybeUseRaven(s, playerId, chosen, profile, record, true);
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

  const pawnAfterMove = getPlayer(s, playerId).pawnLocationId;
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
    pensamiento: {
      ...describeThought(state, playerId, record.actionsTaken.flatMap(a => (a.rule ? [a.rule] : [])), chosen.name),
      muevoA: pawnAfterMove === getPlayer(state, playerId).pawnLocationId
        ? `Me quedo en ${locName(pawnAfterMove)}` : locName(pawnAfterMove),
      acciones: record.actionsTaken.map(a => a.label),
    },
  };
  logTurnAudit(audit);

  return { finalState: s, steps: record.steps, audit };
}

// Exportados para runAIStep.ts (resolución de pendientes entre turnos, misma firma que antes).
export { resolveTrampaForAI as resolveTrampaForAIWithIntention, bestTrampaVanquish as bestTrampaVanquishWithIntention };
