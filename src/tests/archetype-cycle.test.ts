import { describe, it, expect, afterEach } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { playbookOptions } from '../core/ai/intent/playbook';
import { getPlayer } from '../core/engine/stateHelpers';
import type { GameState, PlayerId } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// Arquetipo combo (2026-12-05): ciclar la mano descartando todo lo que no es carta clave, como
// hacía el jugador humano en sus partidas ganadas con Maléfica.
const handDefs = (s: GameState, me: PlayerId) =>
  getPlayer(s, me).handInstIds.map(id => s.allCards[id]?.defId ?? '');

describe('Arquetipo combo: ciclar la mano', () => {
  afterEach(() => { playbookOptions.archetypeOverride = {}; });

  it('Maléfica en El Bosque descarta Condiciones y Aliados débiles y se queda las Maldiciones', () => {
    playbookOptions.archetypeOverride.maleficent = 'combo';
    const sc = new Scenario('maleficent', 'jhon');
    // Sin Poder para la Selva: no la puede jugar, pero tampoco debe tirarla.
    sc.hand('mal_v_selva', 'mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno').set({ power: 0, pawn: 'bosque' });
    const { finalState } = planTurn(sc.s, sc.me);
    const hand = handDefs(finalState, sc.me);
    const before = getPlayer(sc.s, sc.me).handInstIds;
    const junk = before.filter(id => !sc.s.allCards[id]?.defId.startsWith('mal_v_selva'));
    expect(junk.every(id => getPlayer(finalState, sc.me).villainDiscardInstIds.includes(id))).toBe(true);
    const selvaKept = hand.some(d => d.startsWith('mal_v_selva'))
      || Object.values(getPlayer(finalState, sc.me).locationStates)
        .some(ls => ls.villainCardInstIds.some(id => finalState.allCards[id]?.defId.startsWith('mal_v_selva')));
    expect(selvaKept).toBe(true);
  }, 60_000);

  it('no va a descartar por sistema: con 0 de Poder y la mano sin nada útil, gana Poder', () => {
    // Cambio 2026-12-15 (usuario): "no vayas a descartar siempre, mira si te sirven las cartas".
    // Antes esta prueba exigía ir a una ubicación con Descartar y vaciar la mano (regla
    // 'arq-ciclar-mover', quitada).
    playbookOptions.archetypeOverride.maleficent = 'combo';
    const sc = new Scenario('maleficent', 'jhon');
    sc.hand('mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno', 'mal_v_dragon').set({ power: 0, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(getPlayer(finalState, sc.me).power).toBeGreaterThan(0);
  }, 60_000);
});
