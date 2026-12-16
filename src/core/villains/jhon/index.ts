import type { VillainPlugin, GameState, PlayerId, PlayerState } from '../../types';
import { getPlayer } from '../../engine/stateHelpers';
import { effects } from './effects';
import { locations, villainCardDefs, fateCardDefs, JhonLocationId } from './cards';
import { conditionHandlers, onVanquish, onHeroDiscarded } from './resolvers';
import { intentions, deadCards, structuralThreats, aiWeights } from './intentions';
import { playbook, closing, heroMatters } from './playbook';

// ── Win condition ─────────────────────────────────────────────────────────────
/** "Empieza tu turno con al menos 20 Monedas de Poder": el momento lo controla winsAtTurnStart
 *  (antes se aproximaba con "fase Mover de su turno", que también daba la victoria si el Sheriff
 *  le llevaba a 20 antes de mover el peón, ya empezado el turno). */
function checkWinCondition(state: GameState, playerId: PlayerId): boolean {
  return getPlayer(state, playerId).power >= 20;
}

function getWinProgress(_state: GameState, player: PlayerState): string {
  return `${player.power}/20 ⚡`;
}

// ── Plugin export ─────────────────────────────────────────────────────────────
export const jhonPlugin: VillainPlugin = {
  id: 'jhon',
  name: 'Príncipe Juan',
  color: '#e8c84a',
  description: 'Empieza tu turno con al menos 20 Monedas de Poder.',
  winsAtTurnStart: true,
  startingPower: 0,
  startingLocationId: JhonLocationId.BOSQUE,
  handSize: 4,

  locations,
  villainCardDefs,
  fateCardDefs,
  effects,

  checkWinCondition,
  getWinProgress,
  onVanquish,
  onHeroDiscarded,

  conditionHandlers,
  intentions,
  deadCards,
  structuralThreats,
  aiWeights,
  playbook,
  closing,
  heroMatters,
};
