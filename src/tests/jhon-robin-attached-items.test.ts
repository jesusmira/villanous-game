import { describe, it, expect } from 'vitest';
import { onVanquish } from '../core/villains/jhon/resolvers';
import { JhonLocationId } from '../core/villains/jhon/cards';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Bug (2026-12-18): al derrotar a Lady Marian, Robin Hood (ya en el Reino) se movía a su ubicación
// pero sus Objetos de Destino unidos se quedaban en la de origen, sueltos.
describe('Príncipe Juan: Robin Hood se mueve con sus Objetos', () => {
  it('Lady Marian derrotada → Robin Hood y su Buen Disfraz van juntos a su ubicación', () => {
    const sc = new Scenario('jhon', 'maleficent');
    const robin = sc.heroAt(JhonLocationId.BOSQUE, 'jhon_f_robin');
    const disfraz = sc.villainAt(JhonLocationId.BOSQUE, 'jhon_f_disfraz', { attachedToInstId: robin });
    sc.s = { ...sc.s, allCards: { ...sc.s.allCards, [robin]: { ...sc.s.allCards[robin], attachedItemInstIds: [disfraz] } } };
    const marian = sc.heroAt(JhonLocationId.NOTTINGHAM, 'jhon_f_marian');

    const s = onVanquish(sc.s, sc.me, marian, JhonLocationId.NOTTINGHAM);
    const ls = getPlayer(s, sc.me).locationStates;

    expect(ls[JhonLocationId.NOTTINGHAM].heroCardInstIds).toContain(robin);
    expect(ls[JhonLocationId.NOTTINGHAM].villainCardInstIds).toContain(disfraz);
    expect(ls[JhonLocationId.BOSQUE].villainCardInstIds).not.toContain(disfraz);
    expect(s.allCards[disfraz].locationId).toBe(JhonLocationId.NOTTINGHAM);
    expect(s.allCards[disfraz].attachedToInstId).toBe(robin);
  });
});
