import { describe, it, expect, afterEach } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { playbookOptions } from '../core/ai/intent/playbook';
import { getPlayer } from '../core/engine/stateHelpers';
import type { GameState, PlayerId } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// Reglas de sentido común (texto de "oponente experto" del usuario, 2026-12-09): no jugar
// Aliados sin Héroe al que vencer, ahorrar para la carta clave y el protocolo de pensamiento.
const inPlay = (s: GameState, me: PlayerId, prefix: string) =>
  Object.values(getPlayer(s, me).locationStates)
    .some(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.defId.startsWith(prefix)));

describe('Sentido común (arquetipo combo)', () => {
  afterEach(() => { playbookOptions.archetypeOverride = {}; });

  it('sin Héroes en el Reino no juega Aliados aunque tenga Poder de sobra', () => {
    playbookOptions.archetypeOverride.maleficent = 'combo';
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.hand('mal_v_salvaje', 'mal_v_risueno', 'mal_v_tirania', 'mal_v_malicia').set({ power: 8, pawn: 'castillo' });
      const { finalState } = planTurn(sc.s, sc.me);
      expect(inPlay(finalState, sc.me, 'mal_v_salvaje')).toBe(false);
      expect(inPlay(finalState, sc.me, 'mal_v_risueno')).toBe(false);
    }
  }, 120_000);

  it('no gasta en un Aliado si no le llega para el Fuego Verde que tiene en mano', () => {
    playbookOptions.archetypeOverride.maleficent = 'combo';
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('maleficent', 'jhon', seed);
      sc.heroAt('montanas', 'mal_f_flora');
      sc.hand('mal_v_fuego', 'mal_v_risueno', 'mal_v_tirania', 'mal_v_malicia').set({ power: 1, pawn: 'castillo' });
      const { finalState } = planTurn(sc.s, sc.me);
      if (!inPlay(finalState, sc.me, 'mal_v_fuego')) expect(inPlay(finalState, sc.me, 'mal_v_risueno')).toBe(false);
    }
  }, 120_000);

  it('la auditoría del turno trae el pensamiento (regla, mano, evaluación, movimiento, acciones)', () => {
    const sc = new Scenario('maleficent', 'jhon');
    sc.hand('mal_v_fuego', 'mal_v_risueno', 'mal_v_tirania', 'mal_v_malicia').set({ power: 2, pawn: 'castillo' });
    const { audit } = planTurn(sc.s, sc.me);
    const t = audit.pensamiento!;
    expect(t.regla.length).toBeGreaterThan(0);
    expect(t.mano).toContain('Fuego Verde');
    expect(t.evaluacion).toContain('rival');
    expect(t.muevoA.length).toBeGreaterThan(0);
    expect(t.acciones).toEqual(audit.actionsTaken.map(a => a.label));
  }, 60_000);
});
