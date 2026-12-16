import { describe, it, expect } from 'vitest';
import { appendFileSync } from 'node:fs';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { getPlugin } from '../core/villains/registry';
import { Scenario } from './helpers/aiScenario';

// Partida real (2026-12-09, Garfio humano vs Maléfica IA), ronda 1: Maléfica en Montañas con
// El Cuervo, Esbirro Salvaje, Cetro y Forma de Dragón y 1 de Poder. Fue a El Bosque, descartó
// 3 cartas (El Cuervo entre ellas) y terminó el turno SIN hacer Ganar 3.
const DIAG = process.env.R1_DIAG;

describe('Maléfica, ronda 1 de una partida real', () => {
  it('en El Bosque no descarta El Cuervo y hace algo más que descartar', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const sc = new Scenario('maleficent', 'hook', seed);
      sc.hand('mal_v_cuervo', 'mal_v_salvaje', 'mal_v_cetro', 'mal_v_dragon').set({ power: 1, pawn: 'montanas' });
      const cuervo = getPlayer(sc.s, sc.me).handInstIds.find(id => sc.s.allCards[id]?.defId.startsWith('mal_v_cuervo'))!;
      const { finalState } = planTurn(sc.s, sc.me);
      const p = getPlayer(finalState, sc.me);
      expect(p.villainDiscardInstIds).not.toContain(cuervo);
      const cuervoPlayed = Object.values(p.locationStates).some(ls => ls.villainCardInstIds.includes(cuervo));
      expect(p.power > 1 || cuervoPlayed).toBe(true);
    }
  }, 120_000);

  it.runIf(!!DIAG)('DIAGNÓSTICO: sin la regla de cartas clave', () => {
    const plugin = getPlugin('maleficent');
    const saved = plugin.archetypeKeep;
    plugin.archetypeKeep = undefined;
    try {
      for (let seed = 1; seed <= 5; seed++) {
        const sc = new Scenario('maleficent', 'hook', seed);
        sc.hand('mal_v_cuervo', 'mal_v_salvaje', 'mal_v_cetro', 'mal_v_dragon').set({ power: 1, pawn: 'montanas' });
        const { finalState, audit } = planTurn(sc.s, sc.me);
        const p = getPlayer(finalState, sc.me);
        appendFileSync(DIAG!, JSON.stringify({
          seed, pawn: p.pawnLocationId, power: p.power,
          taken: audit.actionsTaken.map(a => `${a.label} (${a.total.toFixed(1)})`),
          ignored: audit.ignoredAlternatives.slice(0, 6).map(a => `${a.label} (${a.total.toFixed(1)})`),
          best: audit.turnScoreOptimal, got: audit.turnScoreAchieved,
        }) + '\n');
      }
    } finally { plugin.archetypeKeep = saved; }
  }, 120_000);
});
