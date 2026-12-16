import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Tic Tac (indicación del usuario, 2026-12-11): no paraliza, solo cuesta la mano. Ir a su
// ubicación compensa o no según lo que haya en la mano: con el Mapa (carta clave, cuesta 4) no
// se va a la Laguna aunque allí esté el Poder que falta, porque se perdería el Mapa.
describe('Garfio y Tic Tac', () => {
  it('con el Mapa en la mano no va a la ubicación de Tic Tac (perdería el Mapa)', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('hook', 'jhon', seed);
      sc.heroAt('lagoon', 'hook_f_tictac');
      sc.hand('hook_v_mapa', 'hook_v_canon', 'hook_v_obsesion', 'hook_v_susto').set({ power: 1, pawn: 'jollyroger' });
      const mapa = getPlayer(sc.s, sc.me).handInstIds.find(id => sc.s.allCards[id]?.defId === 'hook_v_mapa')!;
      const { finalState } = planTurn(sc.s, sc.me);
      expect(getPlayer(finalState, sc.me).villainDiscardInstIds).not.toContain(mapa);
    }
  }, 120_000);

  it('no paga un Cañón en la Laguna de Tic Tac teniendo el Vencer del Jolly Roger libre', () => {
    // Captura del usuario (2026-12-11, ronda 5): Pelotón + Sable en el Jolly Roger, Matón Pirata
    // y Tic Tac en la Laguna; la IA pagó 2 por un Cañón allí. Vencer derrota a cualquier Héroe
    // del Reino desde el Jolly Roger: el Cañón no aportaba nada.
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('hook', 'queen', seed);
      sc.villainAt('jollyroger', 'hook_v_peloton');
      sc.villainAt('lagoon', 'hook_v_maton');
      sc.heroAt('lagoon', 'hook_f_tictac');
      sc.hand('hook_v_canon', 'hook_v_sable', 'hook_v_obsesion', 'hook_v_susto').set({ power: 4, pawn: 'skullrock' });
      const { finalState } = planTurn(sc.s, sc.me);
      const canonAtLagoon = getPlayer(finalState, sc.me).locationStates.lagoon.villainCardInstIds
        .some(id => finalState.allCards[id]?.defId.startsWith('hook_v_canon'));
      expect(canonAtLagoon).toBe(false);
    }
  }, 120_000);

  it('sin cartas clave en la mano sí va a la Laguna de Tic Tac a por el Poder (no paraliza)', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('hook', 'jhon', seed);
      sc.heroAt('lagoon', 'hook_f_tictac');
      sc.hand('hook_v_canon', 'hook_v_obsesion', 'hook_v_susto', 'hook_v_estuche').set({ power: 1, pawn: 'jollyroger' });
      const { finalState } = planTurn(sc.s, sc.me);
      expect(getPlayer(finalState, sc.me).pawnLocationId).toBe('lagoon');
    }
  }, 120_000);
});
