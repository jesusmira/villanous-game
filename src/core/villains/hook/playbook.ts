// Manual de juego de Garfio (ver core/ai/intent/playbook.ts).
import type { PlaybookRule } from '../../ai/intent/types';
import type { CardInst, GameState, PlayerId } from '../../types';
import { playsCard } from '../../ai/intent/playbook';
import { getPlayer } from '../../engine/stateHelpers';
import { HookLocationId } from './cards';
import { heroHasBurla } from './aiHelpers';

export const playbook: PlaybookRule[] = [
  {
    // Medido (2026-12-03, 20 partidas vs Juan): pudiendo pagarlo, solo lo jugaba el 15 % de los
    // turnos. Sin el Árbol abierto Peter Pan no puede salir de allí: no hay victoria posible.
    id: 'hook-mapa',
    name: 'Carta clave: Mapa de Nunca Jamás (abre el Árbol del Ahorcado)',
    priority: 100,
    matches: (before, cand, me) =>
      playsCard(before, cand, 'hook_v_mapa')
      && !!getPlayer(before, me).locationStates[HookLocationId.HANGMAN]?.isLocked,
  },
];

/** Héroes que de verdad estorban a Garfio (revisado con el usuario, 2026-12-11):
 *  · Tic Tac: si Garfio va a su ubicación, descarta la mano. Solo estorba mientras Garfio
 *    necesite ir allí con mano para jugar cartas, es decir, mientras Peter Pan NO esté ya en el
 *    Jolly Roger; con Peter Pan allí, solo falta derrotarlo con los Aliados en juego.
 *  · Los que llevan Burla (hay que derrotarlos antes que al resto).
 *  Wendy (+1 Fuerza) y los demás del Jolly Roger sin Burla no estorban. Peter Pan es el
 *  objetivo, no un estorbo: derrotarlo en el Jolly Roger gana y eso nunca se prohíbe. */
export function heroMatters(s: GameState, hero: CardInst, me: PlayerId): boolean {
  if (heroHasBurla(s, hero.instId)) return true;
  if (hero.defId !== 'hook_f_tictac') return false;
  const ppAtJollyRoger = (getPlayer(s, me).locationStates[HookLocationId.JOLLY_ROGER]?.heroCardInstIds ?? [])
    .some(id => s.allCards[id]?.defId === 'hook_fate_peter_pan');
  return !ppAtJollyRoger;
}

/** Carta clave: el Mapa mientras el Árbol del Ahorcado siga bloqueado (sin él no hay victoria).
 *  Activa "no descartar cartas clave" y "ahorrar Poder para la carta clave" (cuesta 4). */
export function archetypeKeep(s: GameState, card: CardInst, me: PlayerId): boolean {
  return card.defId === 'hook_v_mapa' && !!getPlayer(s, me).locationStates[HookLocationId.HANGMAN]?.isLocked;
}

/** Reserva de Poder: 4 (el Mapa) mientras el Árbol siga bloqueado; luego 3 (un Aliado fuerte). */
export const powerReserve = (s: GameState, me: PlayerId): number =>
  getPlayer(s, me).locationStates[HookLocationId.HANGMAN]?.isLocked ? 4 : 3;
