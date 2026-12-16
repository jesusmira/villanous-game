import { describe, it, expect } from 'vitest';
import { robarRicosTarget } from '../core/ai/intent/legalMoves';
import { Scenario } from './helpers/aiScenario';

// Usuario (2026-12-15): contra Juan, "Robar a los ricos" reparte las Monedas entre los Héroes,
// no todas en el mismo: tendrá que derrotar a varios para recuperarlas.
describe('Robar a los Ricos reparte las Monedas', () => {
  it('elige el Héroe sin Monedas antes que el que ya tiene', () => {
    const sc = new Scenario('maleficent', 'jhon');
    const rico = sc.rivalHeroAt('jhon_bosque', 'jhon_f_fraile');
    const pobre = sc.rivalHeroAt('jhon_nottingham', 'jhon_f_skippy');
    sc.s = { ...sc.s, allCards: { ...sc.s.allCards, [rico]: { ...sc.s.allCards[rico], storedPower: 4 } } };
    expect(robarRicosTarget(sc.s, sc.rival)).toBe(pobre);
  });

  it('a igualdad de Monedas, prefiere un Héroe fuera de La Prisión', () => {
    const sc = new Scenario('maleficent', 'jhon');
    sc.rivalHeroAt('jhon_prison', 'jhon_f_fraile');
    const fuera = sc.rivalHeroAt('jhon_bosque', 'jhon_f_skippy');
    expect(robarRicosTarget(sc.s, sc.rival)).toBe(fuera);
  });
});
