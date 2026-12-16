// ─── Carrera de victoria: mi progreso frente al del rival ──────────────────────────
//
// Solo lectura y umbrales. La simulación ("¿gana el rival en su próximo turno?") vive en
// planner.ts, que es quien sabe jugar turnos rápidos; aquí se decide CUÁNDO merece la pena
// gastarla (la alerta) y cómo se explica en el registro de depuración.
//
// La alerta no puntúa nada por sí misma: solo enciende una comprobación concreta (simular el
// turno del rival y ver si gana). La penalización solo se aplica si esa simulación dice que
// pierde, así que no es un peso más que calibrar (ver directriz 2 de ajuste de IA).

import type { GameState, PlayerId } from '../../types';
import { getWinProgress } from './context';

/** Progreso del rival (0-100) a partir del cual se comprueba si gana en su próximo turno. */
export const RACE_ALERT_PROGRESS = 70;

/** Cuántas resoluciones de Destino (las mejor puntuadas) se prueban buscando la que le frena. */
export const RACE_FATE_BREADTH = 8;

export interface RaceStatus {
  /** Mi progreso hacia la victoria (0-100). */
  own: number;
  /** Progreso del rival (0-100). */
  opp: number;
  /** El rival está cerca de ganar: hay que comprobar si gana en su próximo turno. */
  alert: boolean;
}

export function raceStatus(state: GameState, playerId: PlayerId): RaceStatus {
  const opponent = state.players.find(p => p.id !== playerId);
  const own = getWinProgress(state, playerId);
  const opp = opponent ? getWinProgress(state, opponent.id) : 0;
  return { own, opp, alert: opp >= RACE_ALERT_PROGRESS };
}

/** Texto para el campo `motivo` del registro de depuración. */
export function raceLabel(r: RaceStatus): string {
  const base = `Carrera: mi progreso ${Math.round(r.own)} % · rival ${Math.round(r.opp)} %`;
  return r.alert
    ? `${base} → ALERTA (≥ ${RACE_ALERT_PROGRESS} %): se simula si el rival gana en su próximo turno.`
    : `${base}.`;
}
