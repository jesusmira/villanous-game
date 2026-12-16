// ─── Resolución de condiciones reactivas para la IA (Cobardía, Perspicaz, Malicia...) ──
// FASE 4: antes, cualquier IA que debía reaccionar a una condición pendiente (pendingCondition)
// la ignoraba siempre (resolveCondition(s, null)), sin importar qué tuviera en mano. Para el
// Príncipe Juan eso dejaba Cobardía —"si el rival tiene 3+ Aliados, juega un Aliado gratis"—
// completamente inutilizable: nunca se dispara jugándola con Jugar Carta (su efecto es
// CONTINUOUS/reactivo, no ON_PLAY), así que sin esto ocupa hueco en mano toda la partida sin
// aportar nunca nada (confirmado con partidas simuladas: 0 activaciones en 25 partidas).
import { CardType } from '../types';
import type { GameState, PendingCondition, CardInstId, ConditionCtx, PlayerState } from '../types';
import { getEffectiveStrength, getPlayer } from '../engine/stateHelpers';
import { getDeadHandCards } from './intent/context';
import { getPlugin } from '../villains/registry';
import { resolveCondition } from '../engine/PendingStateResolver';
import { EffectId } from '../villains/effectIds';
import { chooseIntention, quickStateValue } from './intent/planner';

/**
 * Decide cómo debe reaccionar la IA a una condición pendiente. Simula cada combinación
 * candidata con la resolución REAL (resolveCondition) y se queda con la que mejor puntúa para
 * quien reacciona — "Ignorar" es siempre una candidata más, así que nunca elige jugar la
 * condición si eso empeora el estado.
 *
 * Cobardía (Juan) y Perspicaz (Garfio): Aliado gratis, se simulan todas las combinaciones.
 * Revisión 2026-12-14 (Maléfica perdía contra todos): Malicia, Tiranía (Maléfica), Furia y
 * Juicio (Reina) también se ignoraban siempre — cartas muertas en la mano de la IA. Ahora:
 *  · Juicio (+3 Poder) y Furia (menguar hasta 2 Héroes): siempre que se pueda.
 *  · Malicia (derrota un Héroe de Fuerza ≤ 4): siempre que haya objetivo; primero los Héroes que
 *    estorban (VillainPlugin.heroMatters), luego el de más Fuerza.
 *  · Tiranía (roba 3, descarta 3): si hay 3 cartas no clave que descartar (nunca las clave).
 *  · Obsesión (Garfio): buscar a Peter Pan mientras no esté en su Reino (el resto se descarta).
 */
export function chooseConditionResolution(
  state: GameState,
  pending: PendingCondition,
): { condInstId: CardInstId | null; ctx: ConditionCtx } {
  const player = getPlayer(state, pending.reactingPlayerId);
  const { chosen } = chooseIntention(state, pending.reactingPlayerId);

  let best: { condInstId: CardInstId | null; ctx: ConditionCtx } = { condInstId: null, ctx: {} };
  let bestVal = quickStateValue(resolveCondition(state, null), pending.reactingPlayerId, chosen);

  for (const condInstId of pending.eligibleCardInstIds) {
    const card = state.allCards[condInstId];
    if (!card) continue;
    const has = (id: string) => card.effectIds.includes(id);

    if (has(EffectId.JHON_COBARDIA_COND) || has(EffectId.PERSPICAZ_COND)) {
      for (const ctx of freeAllyCandidates(state, player)) {
        const val = quickStateValue(resolveCondition(state, condInstId, ctx), pending.reactingPlayerId, chosen);
        if (val > bestVal) { bestVal = val; best = { condInstId, ctx }; }
      }
    }
    // Reglas claras: se juegan en cuanto tienen efecto (no dependen de una puntuación fina).
    if (has('queen_juicio_cond')) return { condInstId, ctx: {} };
    if (has('queen_furia_cond') && Object.values(player.locationStates).some(ls => ls.heroCardInstIds.length > 0)) {
      return { condInstId, ctx: {} };
    }
    // Obsesión (Garfio): busca a Peter Pan en su mazo de Destino (se juega solo al revelarse). Se
    // juega mientras Peter Pan no esté en su Reino; cualquier otro Héroe que salga se descarta.
    if (has(EffectId.OBSESION_COND) && !peterPanInRealm(state, player)) return { condInstId, ctx: {} };
    if (has(EffectId.MALICIA_COND)) {
      const target = maliciaTarget(state, player);
      if (target) return { condInstId, ctx: { targetCardInstId: target } };
    }
    if (has(EffectId.TIRANIA_COND)) {
      const toss = tiraniaDiscards(state, player, condInstId);
      if (toss) return { condInstId, ctx: { discardInstIds: toss } };
    }
  }

  return best;
}

const peterPanInRealm = (state: GameState, player: PlayerState) => Object.values(player.locationStates)
  .some(ls => ls.heroCardInstIds.some(id => state.allCards[id]?.defId === 'hook_fate_peter_pan'));

/** Malicia: el Héroe de Fuerza ≤ 4 del Reino que más conviene derrotar — primero los que
 *  estorban (heroMatters), luego el de más Fuerza. */
function maliciaTarget(state: GameState, player: PlayerState): CardInstId | null {
  const matters = getPlugin(player.villainId).heroMatters;
  const heroes = Object.values(player.locationStates).flatMap(ls => ls.heroCardInstIds)
    .filter(id => state.allCards[id] && getEffectiveStrength(state, id) <= 4);
  heroes.sort((a, b) => {
    const ma = matters?.(state, state.allCards[a], player.id) ? 1 : 0;
    const mb = matters?.(state, state.allCards[b], player.id) ? 1 : 0;
    return mb - ma || getEffectiveStrength(state, b) - getEffectiveStrength(state, a);
  });
  return heroes[0] ?? null;
}

/** Tiranía: 3 cartas no clave de la mano para descartar (muertas primero), o null si no hay 3. */
function tiraniaDiscards(state: GameState, player: PlayerState, condInstId: CardInstId): CardInstId[] | null {
  const keep = getPlugin(player.villainId).archetypeKeep;
  const dead = new Set(getDeadHandCards(state, player.id));
  const junk = player.handInstIds
    .filter(id => id !== condInstId && state.allCards[id] && !(keep?.(state, state.allCards[id], player.id) && !dead.has(id)))
    .sort((a, b) => (dead.has(b) ? 1 : 0) - (dead.has(a) ? 1 : 0));
  return junk.length >= 3 ? junk.slice(0, 3) : null;
}

/** Combinaciones Aliado (en mano) × ubicación (desbloqueada) para una jugada gratuita. */
function freeAllyCandidates(state: GameState, player: PlayerState): ConditionCtx[] {
  const plugin = getPlugin(player.villainId);
  const allyInstIds = player.handInstIds.filter(id => state.allCards[id]?.cardType === CardType.ALLY);
  const unlockedLocs = plugin.locations.filter(l => !player.locationStates[l.id]?.isLocked);

  const out: ConditionCtx[] = [];
  for (const allyInstId of allyInstIds) {
    for (const loc of unlockedLocs) {
      out.push({ allyInstId, targetLocationId: loc.id });
    }
  }
  return out;
}
