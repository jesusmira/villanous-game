import { describe, it, expect } from 'vitest';
import { createInitialState } from '../core/engine/actions/init';
import { runAIStep } from '../core/ai/runAIStep';
import { shuffle } from '../core/utils/shuffle';
import type { GameState } from '../core/types';

// La semilla (solo la usa el simulador) debe repetir exactamente la partida, para poder comparar
// dos versiones de la IA sobre los mismos repartos. Ver utils/shuffle.ts.

const opts = (seed?: number) => ({
  player1: { villainId: 'maleficent' as const, isAI: true, name: 'A' },
  player2: { villainId: 'jhon' as const, isAI: true, name: 'B' },
  seed,
});

const decks = (s: GameState) => s.players.map(p => [p.handInstIds, p.villainDeckInstIds, p.fateDeckInstIds]);

function playSteps(seed: number, steps: number): string[] {
  let s = createInitialState(opts(seed));
  for (let i = 0; i < steps && !s.winner; i++) s = runAIStep(s).final;
  return s.log;
}

describe('azar con semilla', () => {
  it('misma semilla → mismo reparto; otra semilla → otro reparto', () => {
    expect(decks(createInitialState(opts(7)))).toEqual(decks(createInitialState(opts(7))));
    expect(decks(createInitialState(opts(7)))).not.toEqual(decks(createInitialState(opts(8))));
  });

  it('misma semilla → la partida entre IAs se repite igual', () => {
    expect(playSteps(3, 8)).toEqual(playSteps(3, 8));
  }, 60_000); // la IA mira el turno siguiente (Fase 2): cada turno tarda más

  it('el barajado depende de la clave (qué mazo se baraja), no de cuántos barajados hubo antes', () => {
    const cards = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const first = shuffle(cards, { seed: 1, key: 'destino:player_0' });
    shuffle(cards, { seed: 1, key: 'villano:player_1' }); // otro barajado entre medias
    expect(shuffle(cards, { seed: 1, key: 'destino:player_0' })).toEqual(first);
    expect(shuffle(cards, { seed: 1, key: 'villano:player_1' })).not.toEqual(first);
  });

  it('sin semilla sigue siendo aleatorio', () => {
    const cards = Array.from({ length: 30 }, (_, i) => i);
    expect(shuffle(cards)).not.toEqual(shuffle(cards));
  });
});
