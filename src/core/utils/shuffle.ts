/**
 * Azar del motor (barajados y cortes de mazo).
 *
 * Sin semilla (partidas normales) usa Math.random, como siempre. Con semilla
 * (`GameState.rngSeed`, la pone el simulador) cada barajado es determinista: sale de la semilla,
 * de una clave que dice QUÉ se baraja (p. ej. "destino:player_1") y de las cartas barajadas.
 * No hay un generador global que avance: así las simulaciones internas de la IA, que también
 * barajan sobre copias del estado, no cambian las cartas que salen en la partida real, y la misma
 * semilla repite el mismo reparto aunque la IA piense distinto (comparaciones pareadas).
 */
export interface SeededKey {
  seed: number | undefined;
  key: string;
}

/** Hash de 32 bits de una cadena (FNV-1a). */
function hashString(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Generador mulberry32: rápido y suficiente para barajar. Devuelve [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rngFor(seeded: SeededKey | undefined, salt: string): () => number {
  if (seeded?.seed === undefined) return Math.random;
  return mulberry32(hashString(`${seeded.seed}|${seeded.key}|${salt}`));
}

export function shuffle<T>(arr: T[], seeded?: SeededKey): T[] {
  const a = [...arr];
  const rand = rngFor(seeded, a.map(String).join(','));
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Entero aleatorio en [0, n). Mismas reglas de semilla que `shuffle`. */
export function randomInt(n: number, seeded?: SeededKey, salt = ''): number {
  return Math.floor(rngFor(seeded, `int:${n}:${salt}`)() * n);
}
