// ─── Telemetría de la IA para auditar sus decisiones (modo depuración) ───────────────────────
//
// Solo se activa abriendo el juego con ?debug=true en la URL. Entonces, en cada turno de una IA,
// justo antes de aplicar (y mostrar) sus jugadas, se guarda un objeto en
// `window.__VILLANOUS_DEBUG__` y se escribe en consola con el prefijo [VILLANOUS_AI_DEBUG].
// Sin el parámetro, todo retorna de inmediato: no se construye nada ni se escribe en consola.
//
// No cambia ninguna decisión de la IA: el registro (core/ai/intent/decisionLog.ts) solo lee lo
// que el planificador ya calculaba, y únicamente cuando la página lo pide al worker.

import { getPlugin } from '../core/villains/registry';
import { getWinProgress } from '../core/ai/intent/context';
import type { GameState, PlayerState } from '../core/types';
import type { AIWorkerResponse } from '../core/ai/aiWorker';
import type { DecisionOption } from '../core/ai/intent/decisionLog';
import type { TurnAudit } from '../core/ai/intent/types';

let enabled: boolean | null = null;

/** ¿Está la página abierta con ?debug=true? Se lee una vez y se recuerda. */
export function isAIDebugEnabled(): boolean {
  if (enabled === null) {
    try {
      enabled = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('debug') === 'true';
    } catch {
      enabled = false;
    }
  }
  return enabled;
}

export interface AIDebugTurn {
  turno: number;
  estadoTablero: { ia: PlayerSummary; rival: PlayerSummary };
  opcionesEvaluadas: (DecisionOption & { fase: string })[];
  jugadaElegida: { intencion: string; decisiones: { fase: string; elegida: string }[]; acciones: string[] };
  motivo: string;
  /** Protocolo pre-turno (TurnAudit.pensamiento). */
  pensamiento?: TurnAudit['pensamiento'];
}

interface PlayerSummary {
  nombre: string;
  villano: string;
  poder: number;
  mano: string[];
  progreso: string;
  ubicacionPeon: string;
}

declare global {
  interface Window { __VILLANOUS_DEBUG__?: AIDebugTurn[] }
}

function summarize(state: GameState, p: PlayerState): PlayerSummary {
  const plugin = getPlugin(p.villainId);
  return {
    nombre: p.name,
    villano: plugin.name,
    poder: p.power,
    mano: p.handInstIds.map(id => state.allCards[id]?.name ?? id),
    progreso: `${Math.round(getWinProgress(state, p.id))}% (${plugin.getWinProgress(state, p)})`,
    ubicacionPeon: plugin.locations.find(l => l.id === p.pawnLocationId)?.name ?? p.pawnLocationId,
  };
}

/**
 * Registra un turno de IA. `before` = estado al empezar su turno (lo que la IA tenía delante);
 * `result` = respuesta del worker, aún sin aplicar. No hace nada sin ?debug=true o si en este
 * paso no jugó turno ninguna IA (p. ej. solo resolvió una reacción).
 */
export function recordAIDebugTurn(before: GameState, result: AIWorkerResponse): void {
  if (!isAIDebugEnabled() || !result.audit) return;
  const ai = before.players.find(p => p.id === result.audit!.playerId);
  const rival = before.players.find(p => p.id !== result.audit!.playerId);
  if (!ai || !rival) return;

  const decisions = result.decisions ?? [];
  const audit = result.audit;
  const entry: AIDebugTurn = {
    turno: before.roundNumber,
    estadoTablero: { ia: summarize(before, ai), rival: summarize(before, rival) },
    opcionesEvaluadas: decisions.flatMap(d => d.opciones.map(o => ({ fase: d.fase, ...o }))),
    jugadaElegida: {
      intencion: audit.chosenIntention.name,
      decisiones: decisions.map(d => ({ fase: d.fase, elegida: d.elegida })),
      acciones: audit.actionsTaken.map(a => (a.rule ? `${a.label} [regla: ${a.rule}]` : a.label)),
    },
    motivo: [
      `Intención del turno: "${audit.chosenIntention.name}" (puntuación ${audit.chosenIntention.score.toFixed(1)}, la más alta de ${audit.intentionScores.length}).`,
      ...decisions.map(d => `${d.fase} → ${d.elegida}: ${d.motivo}`),
    ].join('\n'),
    pensamiento: audit.pensamiento,
  };

  (window.__VILLANOUS_DEBUG__ ??= []).push(entry);
  const { turno, estadoTablero, opcionesEvaluadas, jugadaElegida, motivo, pensamiento } = entry;
  console.log('[VILLANOUS_AI_DEBUG]', JSON.stringify({ turno, pensamiento, estadoTablero, opcionesEvaluadas, jugadaElegida, motivo }));
}
