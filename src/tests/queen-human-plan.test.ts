import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Plan de la Reina sacado de una partida real del usuario (2026-12-10, ganada en la ronda 9):
// Ganar Poder cada turno, un Soldado en cada ubicación, convertirlos y Tiro — sin derrotar a
// ninguno de los Héroes irrelevantes que tenía en el Reino.
const SOLDIERS = ['queen_v_treboles', 'queen_v_rombos', 'queen_v_corazones', 'queen_v_picas'];

describe('Reina: plan del jugador', () => {
  it('ronda 1: gana Poder y pone Soldados en ubicaciones vacías', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('queen', 'maleficent', seed);
      sc.hand('queen_v_lanza', 'queen_v_treboles', 'queen_v_corazones', 'queen_v_lanza').set({ power: 0, pawn: 'queen_patio' });
      const { finalState, audit } = planTurn(sc.s, sc.me);
      expect(audit.actionsTaken.some(a => a.label.startsWith('Ganar Poder'))).toBe(true);
      const withSoldier = Object.values(getPlayer(finalState, sc.me).locationStates)
        .filter(ls => ls.villainCardInstIds.some(id => SOLDIERS.some(p => finalState.allCards[id]?.defId.startsWith(p)))).length;
      expect(withSoldier).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);

  it('con el Reino cubierto y sin Tiro en la mano, descarta la mano entera para buscarlo', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('queen', 'jhon', seed);
      sc.villainAt('queen_patio', 'queen_v_picas', { isWicket: true });
      sc.villainAt('queen_laberinto', 'queen_v_corazones', { isWicket: true });
      sc.villainAt('queen_tulgey', 'queen_v_picas', { isWicket: true });
      sc.villainAt('queen_conejoblanco', 'queen_v_corazones', { isWicket: true });
      sc.hand('queen_v_lanza', 'queen_v_juicio', 'queen_v_furia', 'queen_v_menguar').set({ power: 12, pawn: 'queen_tulgey' });
      const before = getPlayer(sc.s, sc.me).handInstIds;
      const { finalState } = planTurn(sc.s, sc.me);
      const discard = getPlayer(finalState, sc.me).villainDiscardInstIds;
      expect(before.every(id => discard.includes(id))).toBe(true);
    }
  }, 120_000);

  it('no hace el Tiro con Postigos de Fuerza menor que 9', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('queen', 'jhon', seed);
      sc.villainAt('queen_patio', 'queen_v_treboles', { isWicket: true });
      sc.villainAt('queen_laberinto', 'queen_v_treboles', { isWicket: true });
      sc.villainAt('queen_tulgey', 'queen_v_rombos', { isWicket: true });
      sc.villainAt('queen_conejoblanco', 'queen_v_rombos', { isWicket: true });
      sc.hand('queen_v_tiro', 'queen_v_juicio', 'queen_v_furia', 'queen_v_menguar').set({ power: 8, pawn: 'queen_patio' });
      const tiro = getPlayer(sc.s, sc.me).handInstIds.find(id => sc.s.allCards[id]?.defId.startsWith('queen_v_tiro'))!;
      const { finalState } = planTurn(sc.s, sc.me);
      if (!finalState.winner) expect(getPlayer(finalState, sc.me).handInstIds).toContain(tiro);
    }
  }, 120_000);

  it('no gasta un Soldado en derrotar a El Lirón, que no le estorba', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const sc = new Scenario('queen', 'maleficent', seed);
      const soldier = sc.villainAt('queen_tulgey', 'queen_v_picas');
      sc.heroAt('queen_tulgey', 'queen_f_liron');
      sc.hand('queen_v_lanza', 'queen_v_juicio', 'queen_v_furia', 'queen_v_lanza').set({ power: 3, pawn: 'queen_tulgey' });
      const { finalState } = planTurn(sc.s, sc.me);
      expect(getPlayer(finalState, sc.me).locationStates.queen_tulgey.villainCardInstIds).toContain(soldier);
    }
  }, 120_000);
});
