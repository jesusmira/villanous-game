import { describe, it, expect, afterEach } from 'vitest';
import { maleficentPlaybookOptions, ravenCycle } from '../core/villains/maleficent/playbook';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Ciclo del Cuervo (partida real del usuario ganada vs Juan, 2026-12-15): El Cuervo descarta todo
// menos las Maldiciones y el peón gana Poder; al final del turno roba mano nueva.
describe('Maléfica: ciclo del Cuervo', () => {
  afterEach(() => { maleficentPlaybookOptions.ravenCycle = false; });
  it('si el Cuervo puede jugar la Maldición, la juega (va antes que ciclar)', () => {
    const sc = new Scenario('maleficent', 'jhon');
    sc.villainAt('castillo', 'mal_v_cuervo');
    sc.villainAt('montanas', 'mal_v_selva');
    sc.hand('mal_v_fuego', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 6, pawn: 'montanas' });
    const { steps } = planTurn(sc.s, sc.me);
    const fuegos = Object.values(getPlayer(steps[0], sc.me).locationStates).flatMap(ls => ls.villainCardInstIds)
      .filter(id => steps[0].allCards[id]?.defId.startsWith('mal_v_fuego'));
    expect(fuegos).toHaveLength(1);
  }, 60_000);

  it('con Poder de sobra y sin Maldición en la mano, el Cuervo descarta las cartas no clave (también Aliados)', () => {
    maleficentPlaybookOptions.ravenCycle = true;
    const sc = new Scenario('maleficent', 'jhon');
    const raven = sc.villainAt('castillo', 'mal_v_cuervo');
    sc.villainAt('montanas', 'mal_v_selva');
    sc.hand('mal_v_cetro', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 8, pawn: 'montanas' });
    const ids = getPlayer(sc.s, sc.me).handInstIds;
    const cetro = ids.find(id => sc.s.allCards[id].defId.startsWith('mal_v_cetro'))!;
    const rest = ids.filter(id => id !== cetro);
    const { steps } = planTurn(sc.s, sc.me);
    const afterRaven = steps[0];
    expect(afterRaven.allCards[raven].locationId).not.toBe('castillo');
    const hand = getPlayer(afterRaven, sc.me).handInstIds;
    for (const id of rest) expect(hand).not.toContain(id);
  }, 60_000);

  it('solo cicla con 8+ de Poder y sin Maldición en la mano (afinado)', () => {
    maleficentPlaybookOptions.ravenCycle = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.villainAt('castillo', 'mal_v_cuervo');
    sc.hand('mal_v_cetro', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 5 });
    expect(ravenCycle(sc.s, sc.me)).toBe(false);
    sc.set({ power: 8 });
    expect(ravenCycle(sc.s, sc.me)).toBe(true);
    const conMaldicion = new Scenario('maleficent', 'jhon');
    conMaldicion.villainAt('castillo', 'mal_v_cuervo');
    conMaldicion.hand('mal_v_fuego', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 9 });
    expect(ravenCycle(conMaldicion.s, conMaldicion.me)).toBe(false);
    maleficentPlaybookOptions.ravenCycle = false;
    expect(ravenCycle(sc.s, sc.me)).toBe(false);
  });
});
