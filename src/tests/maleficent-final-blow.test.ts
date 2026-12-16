import { describe, it, expect, afterEach } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { CardType } from '../core/types';
import type { GameState, PlayerId } from '../core/types';
import { maleficentPlaybookOptions } from '../core/villains/maleficent/playbook';
import { Scenario } from './helpers/aiScenario';

// Golpe final (experimento con interruptor, ver maleficentPlaybookOptions.finalBlow): no exponer
// Maldiciones una a una — el rival las rompe en su turno — y desplegarlas todas el turno que se
// puede cerrar.
const cursedLocations = (s: GameState, me: PlayerId) =>
  Object.values(getPlayer(s, me).locationStates)
    .filter(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.cardType === CardType.CURSE)).length;

describe('Maléfica: golpe final', () => {
  afterEach(() => { maleficentPlaybookOptions.finalBlow = false; maleficentPlaybookOptions.fuegoAlFinal = false; });

  it('sin poder cerrar, no expone una Selva suelta (la guarda en la mano)', () => {
    maleficentPlaybookOptions.finalBlow = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.hand('mal_v_selva', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 3, pawn: 'montanas' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBe(0);
    expect(getPlayer(finalState, sc.me).handInstIds.some(id => finalState.allCards[id]?.defId.startsWith('mal_v_selva'))).toBe(true);
  }, 60_000);

  it('pudiendo cerrar (opción A: Cuervo + 2 en el Bosque), despliega las 3 que faltan en un turno', () => {
    maleficentPlaybookOptions.finalBlow = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.villainAt('montanas', 'mal_v_fuego');
    sc.villainAt('castillo', 'mal_v_cuervo');
    sc.hand('mal_v_selva', 'mal_v_selva', 'mal_v_sueno', 'mal_v_tirania').set({ power: 7, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBe(4);
  }, 60_000);

  it('Fuego Verde al final: juega la Selva y guarda el Fuego Verde', () => {
    maleficentPlaybookOptions.fuegoAlFinal = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.hand('mal_v_fuego', 'mal_v_selva', 'mal_v_salvaje', 'mal_v_tirania').set({ power: 3, pawn: 'montanas' });
    const { finalState } = planTurn(sc.s, sc.me);
    const me = getPlayer(finalState, sc.me);
    expect(me.handInstIds.some(id => finalState.allCards[id]?.defId.startsWith('mal_v_fuego'))).toBe(true);
    expect(cursedLocations(finalState, sc.me)).toBe(1);
  }, 60_000);

  it('Fuego Verde al final: lo usa para cerrar la última ubicación', () => {
    maleficentPlaybookOptions.fuegoAlFinal = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.villainAt('montanas', 'mal_v_selva');
    sc.villainAt('cabana', 'mal_v_sueno');
    sc.villainAt('castillo', 'mal_v_selva');
    sc.hand('mal_v_fuego', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 3, pawn: 'cabana' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBe(4);
  }, 60_000);
});
