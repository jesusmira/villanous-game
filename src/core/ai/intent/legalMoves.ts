// ─── Enumeradores de jugadas LEGALES ──────────────────────────────────────────────
// Combinatoria de reglas: qué candidatos son legales para una ranura dada. NO decide cuál es
// mejor — eso es responsabilidad de actionScoring.ts + planner.ts. Cada función devuelve TODOS
// los candidatos razonables (no solo uno), para que el planificador pueda comparar alternativas
// reales y el auditor pueda registrar qué se descartó.
import { ActionType, CardType } from '../../types';
import type { ActivateCardCtx, CardInstId, GameState, LocationId, PlayerId } from '../../types';
import { getPlugin, getEffectDef } from '../../villains/registry';
import { EffectId, CardDefId } from '../../villains/effectIds';
import { HookLocationId } from '../../villains/hook/cards';
import { JhonLocationId } from '../../villains/jhon/cards';
import { ppDistanceToJollyRoger } from '../../villains/hook/intentions';
import { getPlayer, getEffectiveStrength, computeKingdomCostMod } from '../../engine/stateHelpers';
import { getCoveredSlotIndices } from '../../engine/slotHelpers';
import {
  canPlayCard, canVanquish, allyCannotVanquishHero, canMoveItemAlly, canMoveHero, canFate, canActivateCard,
  canDiscard, canPayToDiscardItem, canPlaceCardFromHand, canVanquishFree,
} from '../../engine/RuleEngine';
import {
  gainPower, playCard, vanquish, moveItemAlly, moveHero, startFate, resolveFate,
  activateCard, discardFromHand, payToDiscardItem,
} from '../../engine/GameEngine';
import { resolveCuervo, resolveWicketPick } from '../../engine/PendingStateResolver';
import type { CuervoResolutionParams } from '../../engine/PendingStateResolver';
import { buildPlayCtx } from '../contextBuilder';
import { getDeadHandCards } from './context';
import type { ActionCandidate } from './types';

function locHasCurse(state: GameState, playerId: PlayerId, locId: LocationId): boolean {
  const ls = getPlayer(state, playerId).locationStates[locId];
  return ls.villainCardInstIds.some(id => state.allCards[id]?.cardType === CardType.CURSE);
}

// ─── GAIN_POWER ────────────────────────────────────────────────────────────────

function genGainPower(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  return [{
    kind: ActionType.GAIN_POWER,
    slotIdx,
    label: 'Ganar Poder',
    resultState: gainPower(state, playerId, slotIdx),
    isRepositioning: false,
  }];
}

// ─── PLAY_CARD ─────────────────────────────────────────────────────────────────
// A diferencia del motor anterior (que elegía UNA ubicación por heurística antes de puntuar),
// aquí se enumeran TODAS las ubicaciones legales por carta — el planificador decide cuál sirve
// mejor a la intención del turno.

/**
 * Resuelve un `pendingWicketPick` (Por orden de la Reina, Gato Risón...) con la MISMA heurística
 * que ya usa `runAIStep.ts` al final del turno: prioriza convertir a Postigo las que están en
 * ubicaciones del Reino aún sin cubrir (progreso real hacia el objetivo); al revertir a Soldado
 * el orden es indiferente. Exportada para que `runAIStep.ts` reutilice esta MISMA lógica en vez
 * de mantener dos copias — ver también el comentario en `genPlayCard` sobre por qué hace falta
 * aquí, no solo al final del turno.
 */
export function resolveWicketPickHeuristic(state: GameState): GameState {
  const pending = state.pendingWicketPick;
  if (!pending) return state;
  const candidates = [...pending.eligibleInstIds];
  if (pending.kind === 'TO_WICKET') {
    const player = getPlayer(state, pending.actingPlayerId);
    const uncoveredLocIds = new Set(
      Object.values(player.locationStates)
        .filter(ls => !ls.villainCardInstIds.some(id => state.allCards[id]?.isWicket))
        .map(ls => ls.id),
    );
    candidates.sort((a, b) => {
      const aPri = uncoveredLocIds.has(state.allCards[a]?.locationId ?? '') ? 0 : 1;
      const bPri = uncoveredLocIds.has(state.allCards[b]?.locationId ?? '') ? 0 : 1;
      return aPri - bPri;
    });
  }
  return resolveWicketPick(state, candidates.slice(0, pending.max));
}

function genPlayCard(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  const plugin = getPlugin(player.villainId);
  const out: ActionCandidate[] = [];
  for (const cardId of player.handInstIds) {
    const card = state.allCards[cardId];
    if (!card) continue;
    for (const loc of plugin.locations) {
      if (!canPlayCard(state, playerId, cardId, slotIdx, loc.id).valid) continue;
      const ctx = buildPlayCtx(state, playerId, cardId, loc.id);
      let resultState = playCard(state, playerId, cardId, slotIdx, loc.id, ctx);
      // Cartas cuyo ON_PLAY deja una elección pendiente (Por orden de la Reina → a qué Soldados
      // convertir) deben resolverse YA para que scoreAction() vea el efecto REAL, no solo el
      // coste pagado — sin esto, `resultState` no muestra ningún progreso (los Soldados elegibles
      // siguen sin convertir) y la carta puntúa como una pérdida pura de Poder, aunque en la
      // práctica convierta 2 ubicaciones a la vez. Confirmado con una partida real + prueba
      // directa contra el motor: "Jugar Por orden de la Reina" puntuaba negativo SIEMPRE, incluso
      // con 2 Soldados listos para convertir.
      if (resultState.pendingWicketPick?.actingPlayerId === playerId) {
        resultState = resolveWicketPickHeuristic(resultState);
      }
      out.push({
        kind: ActionType.PLAY_CARD,
        slotIdx,
        label: `Jugar ${card.name} en ${loc.name}`,
        resultState,
        isRepositioning: false,
        cardInstId: cardId,
      });
    }
  }
  return out;
}

// ─── VANQUISH ──────────────────────────────────────────────────────────────────
// Un candidato por héroe elegible (con la selección mínima de aliados que alcanza su Fuerza),
// re-validado con canVanquish — las reglas del motor (Burla primero, etc.) ya filtran lo ilegal.
// Peter Pan se excluye fuera del Jolly Roger: vencerlo ahí no cuenta para el objetivo y lo saca
// PERMANENTEMENTE del reino (autosabotaje irreversible, no una preferencia de la IA).

function genVanquish(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  const out: ActionCandidate[] = [];
  const heroEntries = Object.entries(player.locationStates).flatMap(
    ([locId, ls]) => ls.heroCardInstIds.map(heroId => ({ locId, heroId })),
  );

  for (const { locId, heroId } of heroEntries) {
    const hero = state.allCards[heroId];
    if (!hero) continue;
    if (hero.defId === CardDefId.HOOK_PETER_PAN && locId !== HookLocationId.JOLLY_ROGER) continue;

    const heroLocDef = getPlugin(player.villainId).locations.find(l => l.id === locId);
    // Un Postigo (Reina) no puede Vencer (RuleEngine.ts lo rechaza explícitamente) aunque su
    // cardType siga siendo ALLY. Sin excluirlo aquí, el orden greedy por Fuerza podía escoger un
    // Postigo "inflado" con Objetos (ver context.ts:allyStrength) ANTES que Aliados de verdad,
    // y como luego canVanquish() rechaza TODO el conjunto por llevar un Postigo, se perdía la
    // oportunidad de Vencer aunque hubiera Aliados reales suficientes para lograrlo sin él.
    const sameLocAllies = (player.locationStates[locId]?.villainCardInstIds ?? []).filter(
      id => state.allCards[id]?.cardType === CardType.ALLY && !state.allCards[id]?.isWicket,
    );
    const adjAllies: CardInstId[] = (heroLocDef?.adjacentIds ?? []).flatMap(adjId =>
      (player.locationStates[adjId]?.villainCardInstIds ?? []).filter(id => {
        const a = state.allCards[id];
        return a?.cardType === CardType.ALLY && a.effectIds.includes(EffectId.PELOTON_ADJ_VANQUISH);
      }),
    );
    // Aliados vetados contra este Héroe (Arqueros Lobo vs Skippy) fuera ANTES de la selección
    // greedy: si no, el conjunto entero lo rechazaría canVanquish y se perdería un Vencer posible.
    const candidates = [...sameLocAllies, ...adjAllies].filter(id => !allyCannotVanquishHero(state, heroId, id));
    if (candidates.length === 0) continue;

    const heroStr = getEffectiveStrength(state, heroId);
    const needsMultiple = hero.effectIds.some(id => getEffectDef(id)?.requiresMultipleAlliesToVanquish);
    const sorted = [...candidates].sort((a, b) => getEffectiveStrength(state, b) - getEffectiveStrength(state, a));
    let total = 0;
    const chosen: CardInstId[] = [];
    for (const allyId of sorted) {
      chosen.push(allyId);
      total += getEffectiveStrength(state, allyId);
      if (total >= heroStr && (!needsMultiple || chosen.length >= 2)) break;
    }
    if (total < heroStr) continue;
    if (!canVanquish(state, playerId, heroId, chosen, slotIdx).valid) continue;

    out.push({
      kind: ActionType.VANQUISH,
      slotIdx,
      label: `Vencer a ${hero.name}`,
      resultState: vanquish(state, playerId, heroId, chosen, slotIdx),
      isRepositioning: false,
    });
  }
  return out;
}

// ─── MOVE_ITEM_ALLY ────────────────────────────────────────────────────────────

function genMoveItemAlly(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  const plugin = getPlugin(player.villainId);
  const out: ActionCandidate[] = [];
  for (const [locId, ls] of Object.entries(player.locationStates)) {
    const curLocDef = plugin.locations.find(l => l.id === locId);
    if (!curLocDef) continue;
    for (const cardId of ls.villainCardInstIds) {
      const c = state.allCards[cardId];
      if (c?.cardType !== CardType.ITEM && c?.cardType !== CardType.ALLY && c?.cardType !== CardType.CURSE) continue;
      for (const adjId of curLocDef.adjacentIds) {
        if (!canMoveItemAlly(state, playerId, cardId, adjId, slotIdx).valid) continue;
        const destName = plugin.locations.find(l => l.id === adjId)?.name ?? adjId;
        out.push({
          kind: ActionType.MOVE_ITEM_ALLY,
          slotIdx,
          label: `Mover ${c.name} a ${destName}`,
          resultState: moveItemAlly(state, playerId, cardId, adjId, slotIdx),
          isRepositioning: true,
        });
      }
    }
  }
  return out;
}

// ─── MOVE_HERO ─────────────────────────────────────────────────────────────────
// Genérico (no exclusivo de Garfio): cualquier héroe del propio reino puede reposicionarse a una
// ubicación adyacente si el motor lo permite (canMoveHero ya aplica cannotEnterLocationId, etc.)

function genMoveHero(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  const plugin = getPlugin(player.villainId);
  const out: ActionCandidate[] = [];
  for (const [locId, ls] of Object.entries(player.locationStates)) {
    const curLocDef = plugin.locations.find(l => l.id === locId);
    if (!curLocDef) continue;
    for (const heroId of ls.heroCardInstIds) {
      const hero = state.allCards[heroId];
      for (const adjId of curLocDef.adjacentIds) {
        // Peter Pan solo puede Vencerse en Jolly Roger (RuleEngine.ts:202-205): mover el peón,
        // esta enumeración NUNCA debe ofrecer alejarlo o dejarlo a la misma distancia — de lo
        // contrario, si ese turno resulta elegida otra intención distinta de "mover a PP hacia
        // Jolly Roger" (p. ej. Ganar Poder), nada penaliza específicamente retrocederlo y puede
        // acabar eligiéndose por casualidad (ver project_hook_ai_redesign_jolly_roger).
        if (hero?.defId === CardDefId.HOOK_PETER_PAN
          && ppDistanceToJollyRoger(adjId) >= ppDistanceToJollyRoger(locId)) continue;
        if (!canMoveHero(state, playerId, heroId, adjId, slotIdx).valid) continue;
        const destName = plugin.locations.find(l => l.id === adjId)?.name ?? adjId;
        out.push({
          kind: ActionType.MOVE_HERO,
          slotIdx,
          label: `Mover a ${hero?.name} a ${destName}`,
          resultState: moveHero(state, playerId, heroId, adjId, slotIdx),
          isRepositioning: true,
        });
      }
    }
  }
  return out;
}

// ─── FATE ──────────────────────────────────────────────────────────────────────
// startFate revela cartas reales del mazo de Destino del rival (no es enumerable de antemano).
// Se activa una vez y, sobre lo revelado, se enumeran todas las resoluciones legales.

/** Héroe sobre el que poner las Monedas de Robar a los Ricos: el que menos tiene encima (reparte);
 *  a igualdad, uno fuera de La Prisión (además tapa casillas); luego el más fuerte (cuesta más
 *  derrotarlo para recuperarlas). */
export function robarRicosTarget(state: GameState, jhonId: PlayerId): CardInstId | undefined {
  const heroes = Object.entries(getPlayer(state, jhonId).locationStates)
    .flatMap(([locId, ls]) => ls.heroCardInstIds.map(id => ({ id, locId })));
  return heroes.sort((a, b) =>
    (state.allCards[a.id]?.storedPower ?? 0) - (state.allCards[b.id]?.storedPower ?? 0)
    || Number(a.locId === JhonLocationId.PRISON) - Number(b.locId === JhonLocationId.PRISON)
    || getEffectiveStrength(state, b.id) - getEffectiveStrength(state, a.id))[0]?.id;
}

function genFate(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  if (!canFate(state, playerId, slotIdx).valid) return [];
  const oppIdx = (state.currentPlayerIndex + 1) % state.players.length;
  const st = startFate(state, playerId, oppIdx, slotIdx);
  if (!st.pendingFate) return [{ kind: ActionType.FATE, slotIdx, label: 'Destino', resultState: st, isRepositioning: false }];

  const { revealedInstIds, targetPlayerIndex } = st.pendingFate;
  const oppPlayer = st.players[targetPlayerIndex];
  const oppPlugin = getPlugin(oppPlayer.villainId);
  const validFateLocs = oppPlugin.locations.filter(l => !oppPlayer.locationStates[l.id]?.isLocked);
  const fallbackLoc = validFateLocs[0] ?? oppPlugin.locations[0];

  const out: ActionCandidate[] = [];
  for (const cardId of revealedInstIds) {
    const card = st.allCards[cardId];
    if (!card) continue;

    if (card.cardType === CardType.HERO) {
      for (const locDef of validFateLocs) {
        const result = resolveFate(st, cardId, locDef.id, {});
        if (result.pendingFate) continue; // resolución rechazada por el motor (p. ej. Lady Kluck)
        out.push({
          kind: ActionType.FATE, slotIdx, label: `Destino: ${card.name} → ${locDef.name}`,
          resultState: result, isRepositioning: false,
        });
      }
    } else if (card.cardType === CardType.ITEM) {
      const heroTargets = validFateLocs.flatMap(locDef =>
        (oppPlayer.locationStates[locDef.id]?.heroCardInstIds ?? [])
          .map(heroId => ({ locId: locDef.id, heroId })),
      );
      if (heroTargets.length > 0) {
        for (const { locId, heroId } of heroTargets) {
          const result = resolveFate(st, cardId, locId, { targetCardInstId: heroId });
          out.push({
            kind: ActionType.FATE, slotIdx,
            label: `Destino: ${card.name} → ${st.allCards[heroId]?.name}`,
            resultState: result, isRepositioning: false,
          });
        }
      } else {
        out.push({
          kind: ActionType.FATE, slotIdx, label: `Destino: ${card.name} (sin objetivo)`,
          resultState: resolveFate(st, cardId, fallbackLoc.id, {}), isRepositioning: false,
        });
      }
    } else if (card.effectIds.includes(EffectId.JHON_ROBAR_RICOS)) {
      // Robar a los Ricos (usuario, 2026-12-15): repartir las Monedas entre los Héroes, no todas
      // sobre el mismo — Juan tendrá que derrotar a varios para recuperarlas. Antes no se pasaba
      // objetivo y el motor las ponía siempre sobre el primer Héroe que encontraba.
      const heroId = robarRicosTarget(st, oppPlayer.id);
      out.push({
        kind: ActionType.FATE, slotIdx,
        label: `Destino: ${card.name}${heroId ? ` → ${st.allCards[heroId]?.name}` : ''}`,
        resultState: resolveFate(st, cardId, fallbackLoc.id, heroId ? { targetCardInstId: heroId } : {}),
        isRepositioning: false,
      });
    } else {
      out.push({
        kind: ActionType.FATE, slotIdx, label: `Destino: ${card.name}`,
        resultState: resolveFate(st, cardId, fallbackLoc.id, {}), isRepositioning: false,
      });
    }
  }
  if (out.length === 0) {
    out.push({
      kind: ActionType.FATE, slotIdx, label: 'Destino',
      resultState: resolveFate(st, revealedInstIds[0] ?? '', fallbackLoc.id, {}), isRepositioning: false,
    });
  }
  return out;
}

// ─── ACTIVATE_CARD (p. ej. El Cuervo) ─────────────────────────────────────────
// Un candidato por ubicación destino; el pendiente que genera (pendingCuervo) se resuelve con la
// mejor sub-acción legal disponible ahí (mecánica de reglas: qué ranura queda libre en destino).

/** Decide cómo resolver la acción del Cuervo en su destino (mecánica de reglas: qué ranura
 *  queda libre ahí), sin aplicar el cambio — el llamador ejecuta resolveCuervo(). */
export function chooseCuervoAction(state: GameState): { action: ActionType; params: CuervoResolutionParams } {
  const pc = state.pendingCuervo;
  if (!pc) return { action: ActionType.GAIN_POWER, params: {} };
  const player = getPlayer(state, pc.playerId);
  const ls = player.locationStates[pc.locationId];
  const locDef = getPlugin(player.villainId).locations.find(l => l.id === pc.locationId);
  const coveredSlots = getCoveredSlotIndices(state, pc.playerId, pc.locationId);
  const isSlotAvailable = (type: ActionType) =>
    (locDef?.actions ?? []).some((a, idx) => a.type === type && !coveredSlots.includes(idx));

  // 1) Maldición: cubrir una ubicación nueva vale más que cualquier otra cosa que el Cuervo
  // pueda hacer.
  if (player.villainId === 'maleficent' && ls && isSlotAvailable(ActionType.PLAY_CARD) && !locHasCurse(state, pc.playerId, pc.locationId)) {
    const blockedByHero = ls.heroCardInstIds.some(hid =>
      state.allCards[hid]?.effectIds.some(eid => getEffectDef(eid)?.blocksCursePlay),
    );
    if (!blockedByHero) {
      // La más barata que pueda pagar: así le queda Poder a Maléfica para jugar otra en su
      // ubicación el mismo turno (combo del Cuervo: 2-3 Maldiciones por turno).
      const costOf = (id: CardInstId) => {
        const c = state.allCards[id];
        return Math.max(0, c.baseCost + c.costModifier + computeKingdomCostMod(state, player.id, c, pc.locationId));
      };
      const curseId = player.handInstIds
        .filter(id => state.allCards[id]?.cardType === CardType.CURSE && player.power >= costOf(id))
        .sort((a, b) => costOf(a) - costOf(b))[0];
      if (curseId) {
        return { action: ActionType.PLAY_CARD, params: { cardInstId: curseId, targetLocationId: pc.locationId } };
      }
    }
  }

  // 2) Vencer: el motor (resolveCuervo) ya soporta VANQUISH perfectamente, pero antes esta
  // función nunca lo pedía — el Cuervo podía "elegir" ir a Castillo por Primavera y, al llegar,
  // limitarse a Ganar Poder, desperdiciando el viaje. Solo Aliados de la MISMA ubicación (el
  // Cuervo no arrastra los de casillas adyacentes, a diferencia de Peloton).
  if (isSlotAvailable(ActionType.VANQUISH) && ls && ls.heroCardInstIds.length > 0) {
    for (const heroId of ls.heroCardInstIds) {
      const hero = state.allCards[heroId];
      if (!hero) continue;
      const heroStr = getEffectiveStrength(state, heroId);
      const needsMultiple = hero.effectIds.some(id => getEffectDef(id)?.requiresMultipleAlliesToVanquish);
      const allies = ls.villainCardInstIds
        .filter(id => state.allCards[id]?.cardType === CardType.ALLY && !allyCannotVanquishHero(state, heroId, id))
        .sort((a, b) => getEffectiveStrength(state, b) - getEffectiveStrength(state, a));
      const chosen: CardInstId[] = [];
      let total = 0;
      for (const allyId of allies) {
        chosen.push(allyId);
        total += getEffectiveStrength(state, allyId);
        if (total >= heroStr && (!needsMultiple || chosen.length >= 2)) break;
      }
      if (total >= heroStr) {
        return { action: ActionType.VANQUISH, params: { cardInstId: heroId, allyInstIds: chosen } };
      }
    }
  }

  // 3) Mover Aliado/Objeto: completa un acercamiento de UN salto a un héroe que bloquea
  // Maldiciones (p. ej. Primavera) — el Cuervo puede tomar la carta de CUALQUIERA de sus
  // ubicaciones, no solo la de destino, igual que MOVE_ITEM_ALLY normal. Solo se propone si ya
  // hay algo a un salto exacto: la aproximación gradual de varios saltos ya la cubre el
  // movimiento normal del peón (ver nearbyAllyProgress en maleficent/intentions.ts).
  if (isSlotAvailable(ActionType.MOVE_ITEM_ALLY)) {
    const plugin = getPlugin(player.villainId);
    // Repartir Maldiciones apiladas (combo de la versión clásica): una Maldición de una ubicación
    // con 2+ (que sigue cubierta) a una adyacente sin maldecir suma una ubicación — también si allí
    // está Primavera, que solo impide JUGARLAS.
    for (const [srcLocId, srcLs] of Object.entries(player.locationStates)) {
      const srcCurses = srcLs.villainCardInstIds.filter(id => state.allCards[id]?.cardType === CardType.CURSE);
      if (srcCurses.length < 2) continue;
      const srcLocDef = plugin.locations.find(l => l.id === srcLocId);
      const target = srcLocDef?.adjacentIds.find(adjId =>
        !locHasCurse(state, pc.playerId, adjId) && !player.locationStates[adjId]?.isLocked);
      if (target) {
        return { action: ActionType.MOVE_ITEM_ALLY, params: { cardInstId: srcCurses[0], targetLocationId: target } };
      }
    }
    const blockedLocIds = new Set(
      plugin.locations
        .filter(l => {
          const locState = player.locationStates[l.id];
          const hasCurse = locState.villainCardInstIds.some(id => state.allCards[id]?.cardType === CardType.CURSE);
          if (hasCurse) return false;
          return locState.heroCardInstIds.some(hid =>
            state.allCards[hid]?.effectIds.some(eid => getEffectDef(eid)?.blocksCursePlay),
          );
        })
        .map(l => l.id),
    );
    if (blockedLocIds.size > 0) {
      for (const [srcLocId, srcLs] of Object.entries(player.locationStates)) {
        const srcLocDef = plugin.locations.find(l => l.id === srcLocId);
        if (!srcLocDef) continue;
        const targetAdj = srcLocDef.adjacentIds.find(adjId => blockedLocIds.has(adjId));
        if (!targetAdj) continue;
        // Truco contra Primavera: no se pueden JUGAR Maldiciones en su ubicación, pero sí MOVERLAS
        // allí. Se mueve una Maldición sobrante (de una ubicación con 2+, que sigue cubierta); si no
        // hay, un Aliado u Objeto como antes.
        const srcCurses = srcLs.villainCardInstIds.filter(id => state.allCards[id]?.cardType === CardType.CURSE);
        const cardId = (srcCurses.length >= 2 ? srcCurses[0] : undefined) ?? srcLs.villainCardInstIds.find(id => {
          const c = state.allCards[id];
          return c?.cardType === CardType.ALLY || c?.cardType === CardType.ITEM;
        });
        if (cardId) {
          return { action: ActionType.MOVE_ITEM_ALLY, params: { cardInstId: cardId, targetLocationId: targetAdj } };
        }
      }
    }
  }

  // 4) Ganar Poder.
  if (isSlotAvailable(ActionType.GAIN_POWER)) return { action: ActionType.GAIN_POWER, params: {} };

  // 5) Descartar: una carta realmente muerta (getDeadHandCards), no la primera de la mano a
  // ciegas como antes.
  if (isSlotAvailable(ActionType.DISCARD) && player.handInstIds.length > 0) {
    const dead = getDeadHandCards(state, pc.playerId);
    const toDiscard = player.handInstIds.find(id => dead.includes(id)) ?? player.handInstIds[0];
    return { action: ActionType.DISCARD, params: { cardInstIds: [toDiscard] } };
  }
  return { action: ActionType.GAIN_POWER, params: { amountOverride: 0 } };
}

/**
 * TODAS las acciones legales del Cuervo en su ubicación de destino (menos Destino), para que el
 * planificador las valore una a una (usuario, 2026-12-15). Ver el comentario dentro.
 */
export function cuervoActionOptions(state: GameState): { action: ActionType; params: CuervoResolutionParams }[] {
  const pc = state.pendingCuervo;
  if (!pc) return [];
  const me = pc.playerId;
  const player = getPlayer(state, me);
  const plugin = getPlugin(player.villainId);
  const locDef = plugin.locations.find(l => l.id === pc.locationId);
  const covered = getCoveredSlotIndices(state, me, pc.locationId);
  const has = (type: ActionType) => (locDef?.actions ?? []).some((a, i) => a.type === type && !covered.includes(i));
  // Sin lista fija (usuario, 2026-12-15: "no limites al Cuervo… jugar carta, descartarse, vencer,
  // menos Destino, todas las demás las tienes que ver"): todas las acciones legales del destino;
  // el planificador las valora y el manual veta las prohibidas. La de chooseCuervoAction va primero.
  const out: { action: ActionType; params: CuervoResolutionParams }[] = [chooseCuervoAction(state)];

  // Jugar cualquier carta de la mano que se pueda pagar y colocar allí (Efectos sin objetivo incluidos).
  if (has(ActionType.PLAY_CARD)) {
    for (const id of player.handInstIds) {
      const c = state.allCards[id];
      if (!c || c.cardType === CardType.CONDITION) continue;
      if (c.cardType === CardType.EFFECT && c.effectIds.some(e => getEffectDef(e)?.requiresTargetCard)) continue;
      if (!canPlaceCardFromHand(state, me, id, pc.locationId).valid) continue;
      out.push({ action: ActionType.PLAY_CARD, params: { cardInstId: id, targetLocationId: pc.locationId } });
    }
  }

  // Vencer a cualquier Héroe del Reino con los Aliados de su ubicación (los más fuertes primero).
  if (has(ActionType.VANQUISH)) {
    for (const ls of Object.values(player.locationStates)) {
      for (const heroId of ls.heroCardInstIds) {
        const allies = ls.villainCardInstIds
          .filter(id => state.allCards[id]?.cardType === CardType.ALLY && !allyCannotVanquishHero(state, heroId, id))
          .sort((a, b) => getEffectiveStrength(state, b) - getEffectiveStrength(state, a));
        const chosen: CardInstId[] = [];
        for (const allyId of allies) {
          chosen.push(allyId);
          if (canVanquishFree(state, me, heroId, chosen).valid) {
            out.push({ action: ActionType.VANQUISH, params: { cardInstId: heroId, allyInstIds: [...chosen] } });
            break;
          }
        }
      }
    }
  }

  // Mover cualquier Aliado, Objeto suelto o Maldición a una ubicación adyacente (no el propio Cuervo).
  if (has(ActionType.MOVE_ITEM_ALLY)) {
    for (const [srcId, ls] of Object.entries(player.locationStates)) {
      const adj = plugin.locations.find(l => l.id === srcId)?.adjacentIds ?? [];
      for (const id of ls.villainCardInstIds) {
        const c = state.allCards[id];
        if (!c || c.effectIds.includes(EffectId.RAVEN_ACTIVATE)) continue;
        if (!([CardType.ALLY, CardType.ITEM, CardType.CURSE] as string[]).includes(c.cardType)) continue;
        if (c.cardType === CardType.ITEM && c.attachedToInstId) continue;
        for (const dest of adj) {
          if (player.locationStates[dest]?.isLocked) continue;
          out.push({ action: ActionType.MOVE_ITEM_ALLY, params: { cardInstId: id, targetLocationId: dest } });
        }
      }
    }
  }

  // Mover un Héroe a una ubicación adyacente.
  if (has(ActionType.MOVE_HERO)) {
    for (const [srcId, ls] of Object.entries(player.locationStates)) {
      const adj = plugin.locations.find(l => l.id === srcId)?.adjacentIds ?? [];
      for (const heroId of ls.heroCardInstIds) {
        for (const dest of adj) {
          if (player.locationStates[dest]?.isLocked) continue;
          out.push({ action: ActionType.MOVE_HERO, params: { cardInstId: heroId, targetLocationId: dest } });
        }
      }
    }
  }

  if (has(ActionType.GAIN_POWER)) out.push({ action: ActionType.GAIN_POWER, params: {} });

  // Descartar: todas las cartas muertas juntas, o cualquier carta suelta.
  if (has(ActionType.DISCARD) && player.handInstIds.length > 0) {
    const dead = getDeadHandCards(state, me).filter(id => player.handInstIds.includes(id));
    if (dead.length > 1) out.push({ action: ActionType.DISCARD, params: { cardInstIds: dead } });
    for (const id of player.handInstIds) out.push({ action: ActionType.DISCARD, params: { cardInstIds: [id] } });
  }

  const seen = new Set<string>();
  return out.filter(o => {
    const k = `${o.action}:${JSON.stringify(o.params)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function resolvePendingCuervoAt(state: GameState): GameState {
  if (!state.pendingCuervo) return state;
  const { action, params } = chooseCuervoAction(state);
  return resolveCuervo(state, action, params);
}

function genActivateCard(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  const plugin = getPlugin(player.villainId);
  const out: ActionCandidate[] = [];
  for (const ls of Object.values(player.locationStates)) {
    for (const cardId of ls.villainCardInstIds) {
      if (!canActivateCard(state, playerId, cardId, slotIdx).valid) continue;
      const card = state.allCards[cardId];
      if (card.effectIds.includes(EffectId.RAVEN_ACTIVATE)) {
        // El Cuervo tiene que moverse a OTRA ubicación para actuar (ver activateRaven).
        const openLocs = plugin.locations.filter(l => !player.locationStates[l.id]?.isLocked && l.id !== card.locationId);
        for (const loc of openLocs) {
          const ctx: ActivateCardCtx = { targetLocationId: loc.id };
          let next = activateCard(state, playerId, cardId, slotIdx, ctx);
          if (next.pendingCuervo) next = resolvePendingCuervoAt(next);
          out.push({
            kind: ActionType.ACTIVATE_CARD, slotIdx, label: `Activar ${card.name} → ${loc.name}`,
            resultState: next, isRepositioning: false,
          });
        }
      } else {
        let next = activateCard(state, playerId, cardId, slotIdx, {});
        if (next.pendingCuervo) next = resolvePendingCuervoAt(next);
        out.push({
          kind: ActionType.ACTIVATE_CARD, slotIdx, label: `Activar ${card.name}`,
          resultState: next, isRepositioning: false,
        });
      }
    }
  }
  return out;
}

// ─── DISCARD ───────────────────────────────────────────────────────────────────
// Candidatos acotados a las cartas VIVAS: se enumeran TODOS sus subconjuntos no vacíos (además de
// "solo la mano muerta", si hay) — con `handSize` fijo en 4 para los 3 villanos actuales, como
// mucho 2^4−1=15 candidatas de más, nada comparable a la combinatoria de PLAY_CARD (carta ×
// ubicación) que ya se genera cada iteración. Antes se limitaba a "muertas + como mucho 1 carta
// viva de más", así que una mano entera de cartas jugables pero inútiles para el problema real
// (p. ej. sin ningún Aliado cuando hace falta Fuerza de Aliado) solo podía refrescarse a razón de
// 1 carta por turno — hasta 4 turnos para una mano de 4, con el rival avanzando mientras tanto.
function genDiscard(state: GameState, playerId: PlayerId, slotIdx: number): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  if (player.handInstIds.length === 0 || !canDiscard(state, playerId, slotIdx).valid) return [];
  // Los Objetos SÍ son descartables — ni discardFromHand ni canDiscard los restringen, y el
  // jugador humano puede descartarlos libremente en la UI (GameBoard.tsx no filtra por tipo).
  // Excluirlos aquí (como hacía antes) dejaba sin efecto cualquier deadCards() que marcara un
  // Objeto suelto como muerto: se filtraba en silencio antes de llegar a una candidata real —
  // en Maléfica, los Objetos son el 32-42% de la mano durante una sequía de Maldiciones.
  const discardable = player.handInstIds;
  if (discardable.length === 0) return [];

  const dead = getDeadHandCards(state, playerId).filter(id => discardable.includes(id));
  const live = discardable.filter(id => !dead.includes(id));
  const out: ActionCandidate[] = [];

  if (dead.length > 0) {
    out.push({
      kind: ActionType.DISCARD, slotIdx, label: `Descartar mano muerta (${dead.length})`,
      resultState: discardFromHand(state, playerId, dead, slotIdx), isRepositioning: false,
    });
  }
  for (const subset of nonEmptySubsets(live)) {
    const toDiscard = [...dead, ...subset];
    const label = subset.length === 1
      ? `Descartar ${state.allCards[subset[0]]?.name}`
      : `Descartar ${subset.length} cartas`;
    out.push({
      kind: ActionType.DISCARD, slotIdx, label,
      resultState: discardFromHand(state, playerId, toDiscard, slotIdx), isRepositioning: false,
    });
  }
  return out;
}

/** Todos los subconjuntos no vacíos de `items`, sin importar el orden. */
function nonEmptySubsets<T>(items: T[]): T[][] {
  let subsets: T[][] = [[]];
  for (const item of items) subsets = [...subsets, ...subsets.map(s => [...s, item])];
  return subsets.slice(1);
}

// ─── PAY_TO_DISCARD (p. ej. Buen Disfraz) ─────────────────────────────────────
// No consume ranura de acción — se prueba aparte, en cualquier fase ACTIVATE.

function genPayToDiscard(state: GameState, playerId: PlayerId): ActionCandidate[] {
  const player = getPlayer(state, playerId);
  const payable = [...player.handInstIds, ...Object.values(player.locationStates).flatMap(ls => ls.villainCardInstIds)]
    .filter(id => state.allCards[id]?.effectIds.some(eid => getEffectDef(eid)?.payToDiscardCost));
  return payable
    .filter(id => canPayToDiscardItem(state, playerId, id).valid)
    .map(id => ({
      kind: 'PAY_TO_DISCARD' as const,
      label: `Pagar para descartar ${state.allCards[id]?.name}`,
      resultState: payToDiscardItem(state, playerId, id),
      isRepositioning: false,
    }));
}

/** Todos los candidatos legales para una ranura de acción dada. */
export function generateSlotCandidates(
  state: GameState, playerId: PlayerId, slotIdx: number, slotType: ActionType,
): ActionCandidate[] {
  switch (slotType) {
    case ActionType.GAIN_POWER:     return genGainPower(state, playerId, slotIdx);
    case ActionType.PLAY_CARD:      return genPlayCard(state, playerId, slotIdx);
    case ActionType.VANQUISH:       return genVanquish(state, playerId, slotIdx);
    case ActionType.MOVE_ITEM_ALLY: return genMoveItemAlly(state, playerId, slotIdx);
    case ActionType.MOVE_HERO:      return genMoveHero(state, playerId, slotIdx);
    case ActionType.FATE:           return genFate(state, playerId, slotIdx);
    case ActionType.ACTIVATE_CARD:  return genActivateCard(state, playerId, slotIdx);
    case ActionType.DISCARD:        return genDiscard(state, playerId, slotIdx);
    default:                        return [];
  }
}

/** Candidatos fuera de ranura (pagar para descartar). */
export function generatePayToDiscardCandidates(state: GameState, playerId: PlayerId): ActionCandidate[] {
  return genPayToDiscard(state, playerId);
}

export { resolvePendingCuervoAt };
