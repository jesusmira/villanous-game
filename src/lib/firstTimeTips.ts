/**
 * Consejos de la primera vez (FirstTimeTips): qué consejos ya ha visto este navegador y si el
 * jugador los ha apagado. Se guarda en localStorage para no repetirlos entre partidas.
 */
const KEY = 'villanos.tips.v1';

export interface TipsMemory { seen: string[]; off: boolean }

export function loadTips(): TipsMemory {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TipsMemory>;
      return { seen: Array.isArray(parsed.seen) ? parsed.seen : [], off: !!parsed.off };
    }
  } catch { /* sin localStorage (modo privado estricto): consejos solo en memoria */ }
  return { seen: [], off: false };
}

export function saveTips(m: TipsMemory): void {
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* ignorar */ }
}

/** Vuelve a activar todos los consejos (desde "Cómo jugar"). */
export function resetTips(): void {
  saveTips({ seen: [], off: false });
  window.dispatchEvent(new Event('villanos:tips-reset'));
}
