import { describe, it, expect } from 'vitest';
import { resolveFate, endActivatePhase, drawCards } from '../core/engine/GameEngine';
import { TurnPhase } from '../core/types';
import type { GameState } from '../core/types';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Bug (2026-12-18, partida del usuario): Destino contra Maléfica con dos "Una vez en sueños" y sin
// Maldiciones. No se podía jugar ninguna, el turno terminaba con el Destino abierto y en el turno
// siguiente seguía disponible (cuando la IA ya había puesto una Maldición).
function fateWithTwoDreams(): { s: GameState; mal: string; dreams: string[] } {
  const sc = new Scenario('hook', 'maleficent');
  const malIdx = sc.s.players.findIndex(p => p.id !== sc.me);
  const mal = sc.s.players[malIdx];
  const dreams = mal.fateDeckInstIds.filter(id => sc.s.allCards[id].defId.startsWith('mal_f_suenos')).slice(0, 2);
  expect(dreams).toHaveLength(2);
  const players = sc.s.players.map((p, i) => i !== malIdx ? p : {
    ...p, fateDeckInstIds: p.fateDeckInstIds.filter(id => !dreams.includes(id)),
  });
  const s: GameState = {
    ...sc.s, players, turnPhase: TurnPhase.ACTIVATE,
    pendingFate: { actingPlayerId: sc.me, targetPlayerIndex: malIdx, revealedInstIds: dreams, autoPlayedInstIds: [] },
  };
  return { s, mal: mal.id, dreams };
}

describe('Destino: nunca se guarda para otro turno', () => {
  it('"Una vez en sueños" sin Maldiciones se juega igual (sin efecto) y se descartan las dos', () => {
    const { s, mal, dreams } = fateWithTwoDreams();
    const loc = Object.keys(getPlayer(s, mal).locationStates)[0];
    const after = resolveFate(s, dreams[0], loc);
    expect(after.pendingFate).toBeUndefined();
    expect(getPlayer(after, mal).fateDiscardInstIds).toEqual(expect.arrayContaining(dreams));
  });

  it('terminar las acciones con el Destino abierto descarta las cartas reveladas', () => {
    const { s, mal, dreams } = fateWithTwoDreams();
    const after = endActivatePhase(s);
    expect(after.pendingFate).toBeUndefined();
    expect(getPlayer(after, mal).fateDiscardInstIds).toEqual(expect.arrayContaining(dreams));
    // Y en el turno siguiente ya no hay Destino pendiente.
    const next = drawCards(after, after.players[after.currentPlayerIndex].id);
    expect(next.pendingFate).toBeUndefined();
  });
});
