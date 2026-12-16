// Manual de juego de la Reina de Corazones (ver core/ai/intent/playbook.ts).
import { ActionType } from '../../types';
import type { CardInst, GameState, PlayerId } from '../../types';
import type { ClosingPlan, PlaybookRule } from '../../ai/intent/types';
import { countLocations, playsCard } from '../../ai/intent/playbook';
import { getPlayer, getEffectiveStrength } from '../../engine/stateHelpers';

const hasWicket = (cards: CardInst[]) => cards.some(c => c.isWicket);
const wickets = (s: GameState, me: PlayerId) => Object.values(getPlayer(s, me).locationStates)
  .flatMap(ls => ls.villainCardInstIds).filter(id => s.allCards[id]?.isWicket);
const wicketStrength = (s: GameState, me: PlayerId) =>
  wickets(s, me).reduce((sum, id) => sum + getEffectiveStrength(s, id), 0);

/** Fuerza total de Postigos con la que se dispara el Tiro. Las 5 cartas reveladas suman ≈ 8,3 de
 *  media sobre el mazo completo; con 9+ el tiro ya tiene buenas opciones. */
const SHOT_MIN_STRENGTH = 9;

const SOLDIER_PREFIXES = ['queen_v_treboles', 'queen_v_rombos', 'queen_v_corazones', 'queen_v_picas'];
const isSoldier = (c: CardInst | undefined) => !!c && SOLDIER_PREFIXES.some(p => c.defId.startsWith(p));

/** Ubicación de `me` donde está ahora la carta `id` (o undefined). */
const locationOf = (s: GameState, me: PlayerId, id: string) => Object.entries(getPlayer(s, me).locationStates)
  .find(([, ls]) => ls.villainCardInstIds.includes(id))?.[0];

/** ¿Hay ya un Soldado o un Postigo en esa ubicación? */
const hasSoldierOrWicket = (s: GameState, me: PlayerId, loc: string) =>
  (getPlayer(s, me).locationStates[loc]?.villainCardInstIds ?? []).some(id => isSoldier(s.allCards[id]) || s.allCards[id]?.isWicket);

/**
 * Héroes que de verdad estorban a la Reina (revisado con el usuario, 2026-12-11): solo Dodo,
 * porque los Soldados de su ubicación no se pueden convertir en Postigos — y solo mientras en esa
 * ubicación falte Postigo. Los demás actúan al salir (Gato Risón) o dan poco (Conejo Blanco,
 * Oruga): una vez en juego solo tapan casillas. Partida real del usuario (2026-12-10): ganó en la
 * ronda 9 sin derrotar a ninguno de sus 5 Héroes.
 */
export function heroMatters(s: GameState, hero: CardInst, me: PlayerId): boolean {
  if (!hero.defId.startsWith('queen_f_dodo')) return false;
  const loc = hero.locationId;
  return !!loc && !(getPlayer(s, me).locationStates[loc]?.villainCardInstIds ?? []).some(id => s.allCards[id]?.isWicket);
}

export const playbook: PlaybookRule[] = [
  {
    // La carta que gana. No se mira el resultado de la candidata (el motor ya "sabe" qué cartas
    // salen): solo la Fuerza de Postigos, que es lo que ve un jugador.
    id: 'queen-tiro',
    name: `Objetivo: Efectúa el tiro (Reino cubierto y Postigos con Fuerza ≥ ${SHOT_MIN_STRENGTH})`,
    priority: 100,
    matches: (before, cand, me) =>
      playsCard(before, cand, 'queen_v_tiro') && wicketStrength(before, me) >= SHOT_MIN_STRENGTH,
  },
  {
    // Cualquier jugada que deje una ubicación más con Postigo: activar un Soldado, Por orden de
    // la Reina, mover un Postigo a una ubicación vacía…
    id: 'queen-cubrir',
    name: 'Objetivo: Postigo en una ubicación que no lo tenía',
    priority: 90,
    matches: (before, cand, me) => countLocations(cand.resultState, me, hasWicket) > countLocations(before, me, hasWicket),
  },
  {
    // Combo: Por orden de la Reina convierte 2 Soldados sin gastar la casilla de Activar.
    id: 'queen-orden-combo',
    name: 'Combo: Por orden de la Reina convierte 2 Soldados en Postigos',
    priority: 85,
    matches: (before, cand, me) =>
      playsCard(before, cand, 'queen_v_orden') && wickets(cand.resultState, me).length - wickets(before, me).length >= 2,
  },
  {
    // Plan del jugador (partida real 2026-12-10): un Soldado en cada ubicación lo antes posible,
    // para luego convertirlos (activar / Por orden de la Reina). ≥ 80: también decide a dónde
    // mover el peón para poder jugarlo.
    id: 'queen-soldado-por-ubicacion',
    name: 'Plan: un Soldado Naipe en cada ubicación',
    priority: 84,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.PLAY_CARD || !cand.cardInstId || !isSoldier(before.allCards[cand.cardInstId])) return false;
      const loc = locationOf(cand.resultState, me, cand.cardInstId);
      return !!loc && !hasSoldierOrWicket(before, me, loc);
    },
  },
  {
    // Reino cubierto y sin Tiro en la mano: descartar la mano entera para robar hasta dar con
    // él. Traza 2026-12-10: con el Reino cubierto de la ronda 13 a la 30 y hasta 28 de Poder,
    // sin Tiro en la mano, solo activaba el Reloj. ≥ 80: lleva el peón a Patio (Descartar).
    id: 'queen-buscar-tiro',
    name: 'Cierre: descartar la mano para encontrar Efectúa el tiro',
    priority: 83,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.DISCARD) return false;
      const p = getPlayer(before, me);
      if (countLocations(before, me, hasWicket) < Object.keys(p.locationStates).length) return false;
      if (p.handInstIds.some(id => before.allCards[id]?.defId.startsWith('queen_v_tiro'))) return false;
      const left = getPlayer(cand.resultState, me).handInstIds.filter(id => p.handInstIds.includes(id)).length;
      return left === 0;
    },
  },
  {
    // Reloj: ingreso que crece con los Postigos. Jugarlo con 2+, y activarlo cuando da 2+.
    id: 'queen-reloj',
    name: 'Carta motor: Reloj (1 de Poder por Postigo)',
    priority: 70,
    matches: (before, cand, me) => {
      if (playsCard(before, cand, 'queen_v_reloj')) return wickets(before, me).length >= 2;
      return cand.kind === ActionType.ACTIVATE_CARD
        && wickets(cand.resultState, me).length === wickets(before, me).length
        && getPlayer(cand.resultState, me).power - getPlayer(before, me).power >= 2;
    },
  },
];

/** Jugadas prohibidas: el Tiro con Postigos de menos de SHOT_MIN_STRENGTH de Fuerza. Las 5
 *  cartas reveladas suman ≈ 8,3 de media; un Tiro fallido cuesta 4 de Poder y una de las 3
 *  copias (traza 2026-12-10: dos Tiros fallidos y luego 10 turnos sin la última copia). */
/** Reserva de Poder (VillainPlugin.powerReserve): lo de un Soldado + activarlo + el Tiro. Plan de
 *  la partida real del usuario (2026-12-10): Ganar Poder 7 de 9 turnos. */
export const powerReserve = (): number => QUEEN_POWER_RESERVE;

export const playbookAvoid: PlaybookRule[] = [
  {
    // Mover un Postigo sin que aumenten las ubicaciones con Postigo: no acerca al Tiro.
    id: 'queen-no-mover-postigo-en-vano',
    name: 'No mover Postigos si no se cubre una ubicación más',
    priority: 0,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.MOVE_ITEM_ALLY) return false;
      const was = new Set(wickets(before, me).map(id => `${id}@${locationOf(before, me, id)}`));
      const moved = wickets(cand.resultState, me).some(id => !was.has(`${id}@${locationOf(cand.resultState, me, id)}`));
      return moved && countLocations(cand.resultState, me, hasWicket) <= countLocations(before, me, hasWicket);
    },
  },
  {
    id: 'queen-no-tiro-debil',
    name: `No hacer el Tiro con Postigos de Fuerza < ${SHOT_MIN_STRENGTH}`,
    priority: 0,
    matches: (before, cand, me) =>
      playsCard(before, cand, 'queen_v_tiro') && cand.resultState.winner !== me && wicketStrength(before, me) < SHOT_MIN_STRENGTH,
  },
];

/** Plan de cierre: con un Postigo en cada ubicación, reunir los 4 de Poder de "Efectúa el tiro"
 *  y no descartarlo nunca. Reforzar Postigos (más Fuerza o más Postigos) sí se permite. */
export const closing: ClosingPlan = {
  powerTarget: (s, me) => {
    const total = Object.keys(getPlayer(s, me).locationStates).length;
    return countLocations(s, me, hasWicket) >= total ? TIRO_COST : null;
  },
  isClosingCard: c => c.defId.startsWith('queen_v_tiro'),
  allowSpend: (before, cand, me) =>
    wickets(cand.resultState, me).length > wickets(before, me).length
    || wicketStrength(cand.resultState, me) > wicketStrength(before, me),
};
const TIRO_COST = 4;
/** Poder por debajo del cual la Reina sigue haciendo Ganar Poder cada turno (Soldado + activar + Tiro). */
const QUEEN_POWER_RESERVE = 6;
