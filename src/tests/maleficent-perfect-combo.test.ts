import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { CardType } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// "Combo perfecto" de Maléfica (usuario, 2026-12-11): El Cuervo en juego + Poder + El Bosque sin
// Héroes (dos casillas de Jugar) + 3 Maldiciones en la mano, y el rival sin Destino posible en su
// próximo turno (Nottingham tapada y su peón en el Bosque de Sherwood, que tendrá que dejar).
// Cuervo pone una, el Bosque dos más: 4 ubicaciones malditas y gana al empezar su turno.
describe('Maléfica: combo perfecto', () => {
  it('con Cuervo, Bosque libre, Poder y 3 Maldiciones, deja las 4 ubicaciones malditas', () => {
    let done = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.villainAt('cabana', 'mal_v_cuervo');
      sc.villainAt('castillo', 'mal_v_sueno');
      sc.rivalHeroAt('jhon_nottingham', 'jhon_f_kluck');
      sc.rivalSet({ pawn: 'jhon_bosque' });
      sc.hand('mal_v_selva', 'mal_v_sueno', 'mal_v_fuego', 'mal_v_tirania').set({ power: 8, pawn: 'montanas' });
      const { finalState } = planTurn(sc.s, sc.me);
      const cursed = Object.values(getPlayer(finalState, sc.me).locationStates)
        .filter(ls => ls.villainCardInstIds.some(id => finalState.allCards[id]?.cardType === CardType.CURSE)).length;
      if (cursed === 4) done++;
    }
    expect(done).toBe(3);
  }, 120_000);

  it('limpia El Bosque: va al Castillo y derrota al Héroe del Bosque con el Aliado que hay allí', () => {
    // Con poco Poder, "Poder para las Maldiciones" (88) va por delante de limpiar El Bosque (82),
    // orden del usuario (2026-12-15): se exige en 2 de 3 semillas.
    let cleaned = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.villainAt('bosque', 'mal_v_salvaje');
      // Dos Héroes: desde 2026-12-15 solo se limpia El Bosque si tapan una casilla de Jugar (2+).
      sc.heroAt('bosque', 'mal_f_flora');
      sc.heroAt('bosque', 'mal_f_fauna');
      sc.hand('mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno', 'mal_v_risueno').set({ power: 2, pawn: 'montanas' });
      const { finalState } = planTurn(sc.s, sc.me);
      if (getPlayer(finalState, sc.me).locationStates.bosque.heroCardInstIds.length < 2) cleaned++;
    }
    expect(cleaned).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('con Héroes en El Bosque, pone allí un Aliado que alcanza y limpia El Bosque', () => {
    // El Aliado que derrota a un Héroe se descarta: lo que se comprueba es que El Bosque pierde un
    // Héroe (va al Castillo, juega el Esbirro Salvaje en El Bosque y vence). 2 de 3 semillas: en
    // alguna, ganar Poder (88) va antes que limpiar (82), orden del usuario.
    let cleaned = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      const flora = sc.heroAt('bosque', 'mal_f_flora');
      const fauna = sc.heroAt('bosque', 'mal_f_fauna');
      sc.hand('mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno').set({ power: 4, pawn: 'cabana' });
      const { finalState } = planTurn(sc.s, sc.me);
      const left = getPlayer(finalState, sc.me).locationStates.bosque.heroCardInstIds;
      if (!(left.includes(fauna) && left.includes(flora))) cleaned++;
    }
    expect(cleaned).toBeGreaterThanOrEqual(2);
  }, 120_000);
});
