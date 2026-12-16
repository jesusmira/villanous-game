import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Plan de cierre (2026-12-09). Traza IA-vs-IA Juan vs Reina, semilla 1: la Reina tenía el Reino
// cubierto de Postigos en la ronda 6 pero 0 de Poder; pasó 6 turnos sin ganar Poder y en la
// ronda 14 descartó "Efectúa el tiro". Juan bajó de 9 a 0 de Poder en 14 turnos comprando cartas.
describe('Plan de cierre', () => {
  it('la Reina con el Reino cubierto y sin Poder gana Poder y no descarta el Tiro', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('queen', 'jhon', seed);
      sc.villainAt('queen_patio', 'queen_v_treboles', { isWicket: true });
      sc.villainAt('queen_laberinto', 'queen_v_rombos', { isWicket: true });
      sc.villainAt('queen_tulgey', 'queen_v_picas', { isWicket: true });
      sc.villainAt('queen_conejoblanco', 'queen_v_corazones', { isWicket: true });
      sc.hand('queen_v_tiro', 'queen_v_furia', 'queen_v_juicio', 'queen_v_lanza').set({ power: 0, pawn: 'queen_tulgey' });
      const tiro = getPlayer(sc.s, sc.me).handInstIds.find(id => sc.s.allCards[id]?.defId.startsWith('queen_v_tiro'))!;
      const { finalState } = planTurn(sc.s, sc.me);
      const p = getPlayer(finalState, sc.me);
      expect(p.villainDiscardInstIds).not.toContain(tiro);
      expect(p.power).toBeGreaterThan(0);
    }
  }, 120_000);

  it('Juan con 12 de Poder no lo gasta en Aliados ni Efectos: lo acumula', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('jhon', 'queen', seed);
      sc.hand('jhon_v_rino', 'jhon_v_lelo', 'jhon_v_hiss', 'jhon_v_tiro').set({ power: 12, pawn: 'jhon_bosque' });
      const { finalState } = planTurn(sc.s, sc.me);
      expect(getPlayer(finalState, sc.me).power).toBeGreaterThan(12);
    }
  }, 120_000);
});
