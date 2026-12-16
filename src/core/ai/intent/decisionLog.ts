// ─── Registro de decisiones de la IA (modo depuración) ────────────────────────────────────
//
// Solo lectura: anota qué opciones valoró el planificador, con qué puntuación, cuál eligió y por
// qué. No cambia ninguna decisión. Está APAGADO salvo que quien llama a la IA lo encienda
// (el worker, cuando la página se abre con ?debug=true, ver src/lib/aiDebug.ts). Apagado, cada
// punto de registro es un `if (!capture) return` y el objeto ni siquiera se construye.
//
// Vive en core (sin DOM): la IA corre en un Web Worker, donde no hay `window` ni URL.

export interface DecisionOption {
  opcion: string;
  /** Puntuación con la que la IA comparó esta opción (mayor = mejor). */
  puntuacion: number;
  /** Desglose opcional (media del turno actual, valor futuro, amenaza del rival…). */
  detalle?: Record<string, number>;
}

export interface DecisionRecord {
  /** Qué se decidía: "Mover peón", "Acción 1", "Acción 2"… */
  fase: string;
  opciones: DecisionOption[];
  elegida: string;
  motivo: string;
}

let capture: DecisionRecord[] | null = null;

/** Enciende el registro (lo vacía). */
export function startDecisionCapture(): void { capture = []; }

/** Apaga el registro y devuelve lo anotado desde startDecisionCapture. */
export function stopDecisionCapture(): DecisionRecord[] {
  const out = capture ?? [];
  capture = null;
  return out;
}

/** ¿Está encendido? Para no calcular nada extra cuando no hace falta. */
export function isCapturingDecisions(): boolean { return capture !== null; }

/** Anota una decisión. Recibe una función para no construir el objeto si está apagado. */
export function logDecision(build: () => DecisionRecord): void {
  if (!capture) return;
  capture.push(build());
}

/** Número de decisión de acción dentro del turno (Acción 1, 2…), para la etiqueta `fase`. */
export function nextActionIndex(): number {
  return (capture?.filter(d => d.fase.startsWith('Acción')).length ?? 0) + 1;
}
