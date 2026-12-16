/// <reference lib="webworker" />
// El worker es solo el transporte: toda la lógica vive en runAIStep (reutilizable
// también por el simulador headless scripts/simulate.ts).
import { runAIStep } from './runAIStep';
import type { GameState } from '../types';
import type { AIStepResult } from './runAIStep';
import type { OpponentProfile } from './opponentModel';
import { startDecisionCapture, stopDecisionCapture } from './intent/decisionLog';
import { movePawn, endActivatePhase, drawCards } from '../engine/actions/turn';
import { getPlugin } from '../villains/registry';
import { TurnPhase } from '../types';
import type { DecisionRecord } from './intent/decisionLog';

export type AIWorkerResponse = AIStepResult & {
  /** Solo en modo depuración (?debug=true): las decisiones que tomó la IA en este paso. */
  decisions?: DecisionRecord[];
};
export interface AIWorkerRequest {
  state: GameState;
  /** Perfil del jugador humano (Fase 2), construido desde el historial de partidas. */
  profile?: OpponentProfile;
  /** Modo depuración (?debug=true en la página): anotar las decisiones de la IA. Ver src/lib/aiDebug.ts. */
  debug?: boolean;
}

/** Si la IA lanza un error, el worker no respondía nunca y la partida se quedaba "pensando".
 *  Ahora se termina el turno de la IA de la forma más simple posible (mover si hace falta, sin
 *  acciones, robar) y el error queda en la consola con el estado, para poder reproducirlo. */
function safeEndTurn(state: GameState): AIWorkerResponse {
  let s = state;
  const steps: GameState[] = [];
  try {
    const p = s.players[s.currentPlayerIndex];
    if (p.isAI && !s.winner) {
      if (s.turnPhase === TurnPhase.MOVE) {
        const dest = getPlugin(p.villainId).locations
          .find(l => l.id !== p.pawnLocationId && !p.locationStates[l.id]?.isLocked);
        if (dest) { s = movePawn(s, p.id, dest.id); steps.push(s); }
      }
      if (s.turnPhase === TurnPhase.ACTIVATE) s = endActivatePhase(s);
      if (s.turnPhase === TurnPhase.DRAW && !s.winner) { s = drawCards(s, p.id); steps.push(s); }
    }
  } catch (err) {
    console.error('[IA] tampoco se pudo cerrar el turno de forma segura', err);
    s = state;
  }
  return { final: s, steps };
}

self.onmessage = (e: MessageEvent<AIWorkerRequest>) => {
  if (e.data.debug) startDecisionCapture();
  let response: AIWorkerResponse;
  try {
    response = runAIStep(e.data.state, e.data.profile);
  } catch (err) {
    console.error('[IA] error en el turno de la IA; se cierra el turno sin acciones. Estado:', err, e.data.state);
    response = safeEndTurn(e.data.state);
  }
  if (e.data.debug) response = { ...response, decisions: stopDecisionCapture() };
  self.postMessage(response);
};
