import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Traza Maléfica vs Juan (2026-12-11): 16 turnos con 0-1 de Poder porque iba a Montañas o al
// Castillo (Ganar 1) en vez de a El Bosque (3) o La Cabaña (2), y gastaba en Aliados.
describe('Maléfica: Poder para sus Maldiciones', () => {
  it('sin Poder y con una Maldición en la mano, va a ganar 2+ y no compra Aliados', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.hand('mal_v_sueno', 'mal_v_risueno', 'mal_v_siniestro', 'mal_v_tirania').set({ power: 0, pawn: 'castillo' });
      const { finalState } = planTurn(sc.s, sc.me);
      const p = getPlayer(finalState, sc.me);
      const cursePlayed = Object.values(p.locationStates).flatMap(ls => ls.villainCardInstIds)
        .some(id => finalState.allCards[id]?.defId.startsWith('mal_v_sueno'));
      expect(p.power >= 2 || cursePlayed).toBe(true);
      const alliesInPlay = Object.values(p.locationStates).flatMap(ls => ls.villainCardInstIds)
        .filter(id => /mal_v_(risueno|siniestro)/.test(finalState.allCards[id]?.defId ?? ''));
      expect(alliesInPlay).toHaveLength(0);
    }
  }, 120_000);
});
