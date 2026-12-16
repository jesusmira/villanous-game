import { CardType } from '../../types';
import type { VillainPlugin, GameState, PlayerId } from '../../types';
import { getPlayer } from '../../engine/stateHelpers';
import { effects } from './effects';
import { locations, villainCardDefs, fateCardDefs } from './cards';
import { conditionHandlers } from './resolvers';
import { intentions, deadCards, structuralThreats, aiWeights } from './intentions';
import { playbook, playbookAvoid, archetypeKeep, closing, heroMatters, powerReserve, ravenCycle } from './playbook';

function checkWinCondition(state: GameState, playerId: PlayerId): boolean {
  const player = getPlayer(state, playerId);
  for (const locId of Object.keys(player.locationStates)) {
    const locState = player.locationStates[locId];
    const hasCurse = locState.villainCardInstIds.some(
      id => state.allCards[id]?.cardType === CardType.CURSE,
    );
    if (!hasCurse) return false;
  }
  return true;
}

function getWinProgress(state: GameState, player: ReturnType<typeof getPlayer>): string {
  const withCurse = locations.filter(l => {
    const ls = player.locationStates[l.id];
    return ls.villainCardInstIds.some(id => state.allCards[id]?.cardType === CardType.CURSE);
  }).length;
  return `Maldiciones: ${withCurse}/${locations.length}`;
}

export const maleficentPlugin: VillainPlugin = {
  id: 'maleficent',
  name: 'Maléfica',
  color: '#4a0080',
  description: 'Empieza tu turno con una Maldición en cada ubicación.',
  winsAtTurnStart: true,
  locations,
  villainCardDefs,
  fateCardDefs,
  effects,
  startingPower: 0,
  startingLocationId: 'montanas',
  handSize: 4,
  checkWinCondition,
  getWinProgress,
  conditionHandlers,
  intentions,
  deadCards,
  structuralThreats,
  aiWeights,
  playbook,
  playbookAvoid,
  // Arquetipo combo (2026-12-15): ciclar la mano buscando Maldiciones. Medido vs Juan (10
  // partidas): rondas medias 35,7 → 27,4, turnos vacíos 2,8 % → 0 %, llega al combo de cierre.
  archetype: 'combo',
  archetypeKeep,
  closing,
  heroMatters,
  powerReserve,
  ravenCycle,
};
