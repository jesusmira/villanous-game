import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { CardType } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// Indicaciones del usuario (2026-12-11) para proteger las Maldiciones de Maléfica:
//  · hacer Destino tapando una casilla de Destino del rival (Juan con Nottingham tapada solo puede
//    hacer Destino una ronda de cada dos);
//  · mover una Maldición de una ubicación con Héroes a una vacía ("Una vez en sueños" necesita un
//    Héroe en la ubicación).
describe('Maléfica: proteger las Maldiciones', () => {
  it('hace Destino y pone el Héroe en Nottingham (le tapa un Destino a Juan)', () => {
    // El planificador no conoce el orden del mazo de Destino del rival (lo baraja en varias copias)
    // y solo se desvía si la regla se cumple en todas: en alguna semilla prefiere Ganar Poder.
    let covered = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.rivalFateTop('jhon_f_toby', 'jhon_f_skippy');
      sc.hand('mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno', 'mal_v_risueno').set({ power: 0, pawn: 'bosque' });
      const { finalState } = planTurn(sc.s, sc.me);
      const rival = getPlayer(finalState, sc.rival);
      if (rival.locationStates.jhon_nottingham.heroCardInstIds.length > 0) covered++;
    }
    expect(covered).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('con Poder para dos Maldiciones, va a El Bosque (dos casillas de Jugar) y juega las dos', () => {
    // Idea del usuario (2026-12-11): el rival rompe ~1 Maldición por turno; hay que poner más de
    // una por turno. El Bosque sin Héroes: Ganar 3 + dos Jugar.
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.hand('mal_v_sueno', 'mal_v_selva', 'mal_v_tirania', 'mal_v_malicia').set({ power: 5, pawn: 'castillo' });
      const { finalState } = planTurn(sc.s, sc.me);
      const cursed = Object.values(getPlayer(finalState, sc.me).locationStates)
        .filter(ls => ls.villainCardInstIds.some(id => finalState.allCards[id]?.cardType === CardType.CURSE)).length;
      expect(cursed).toBeGreaterThanOrEqual(2);
    }
  }, 120_000);

  it('mueve un Sueño Sin Sueños de una ubicación con Héroe a una sin Héroes', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      const sueno = sc.villainAt('castillo', 'mal_v_sueno');
      sc.heroAt('castillo', 'mal_f_flora');
      sc.hand('mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno', 'mal_v_risueno').set({ power: 0, pawn: 'bosque' });
      const { finalState } = planTurn(sc.s, sc.me);
      const p = getPlayer(finalState, sc.me);
      const loc = Object.entries(p.locationStates).find(([, ls]) => ls.villainCardInstIds.includes(sueno))?.[0];
      expect(loc).toBeDefined();
      expect(p.locationStates[loc!].heroCardInstIds.length).toBe(0);
      expect(Object.values(p.locationStates).filter(ls => ls.villainCardInstIds.some(id => finalState.allCards[id]?.cardType === CardType.CURSE)).length).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);
});
