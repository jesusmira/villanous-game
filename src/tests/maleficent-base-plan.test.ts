import { describe, it, expect, afterEach } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import type { GameState, LocationId, PlayerId } from '../core/types';
import { maleficentPlaybookOptions, hasSteppableDestination } from '../core/villains/maleficent/playbook';
import { Scenario } from './helpers/aiScenario';

// Plan del jugador (2 partidas ganadas, 2026-12-04): Maléfica vive en El Bosque y pone Fuego
// Verde en las ubicaciones a las que no va; nunca se deja sin una ubicación a la que moverse.
const fuegoAt = (s: GameState, me: PlayerId): LocationId[] =>
  Object.entries(getPlayer(s, me).locationStates)
    .filter(([, ls]) => ls.villainCardInstIds.some(id => s.allCards[id]?.defId.startsWith('mal_v_fuego')))
    .map(([id]) => id);

describe('Maléfica: plan base', () => {
  afterEach(() => { maleficentPlaybookOptions.planBase = false; });

  it('juega Fuego Verde pronto, fuera de El Bosque', () => {
    // fuegoAlFinal se probó y se apagó (2026-12-15): guardarlo alargaba las partidas (52,8 vs 36
    // rondas) y en una partida real tuvo 2 Fuego Verde y 7 de Poder parados 6 turnos.
    maleficentPlaybookOptions.planBase = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.hand('mal_v_fuego', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 4, pawn: 'montanas' });
    const { finalState } = planTurn(sc.s, sc.me);
    const at = fuegoAt(finalState, sc.me);
    expect(at).toHaveLength(1);
    expect(at).not.toContain('bosque');
  }, 60_000);

  it('sin otro sitio fuera de la ruta, pone Fuego Verde en la ruta en vez de guardarlo', () => {
    // Usuario (2026-12-15): "con Fuego Verde, El Bosque y La Cabaña sí se puede si lo consideras".
    maleficentPlaybookOptions.planBase = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.villainAt('cabana', 'mal_v_selva');
    sc.villainAt('castillo', 'mal_v_sueno');
    sc.hand('mal_v_fuego', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 4, pawn: 'cabana' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(fuegoAt(finalState, sc.me).some(l => l === 'bosque' || l === 'montanas')).toBe(true);
  }, 60_000);

  it('no deja Fuego Verde en todas las ubicaciones a las que podría moverse', () => {
    maleficentPlaybookOptions.planBase = true;
    const sc = new Scenario('maleficent', 'jhon');
    sc.villainAt('cabana', 'mal_v_fuego');
    sc.villainAt('castillo', 'mal_v_fuego');
    sc.hand('mal_v_fuego', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 6, pawn: 'bosque' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(hasSteppableDestination(finalState, sc.me)).toBe(true);
  }, 60_000);
});
