import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { GameState } from '../core/types';
import { getPlugin } from '../core/villains/registry';
import { assetUrl } from '../lib/assets';
import { parseProgress } from './shared/winProgress';

/**
 * Hito de progreso a partir de la etiqueta de `getWinProgress`:
 *  · varios pasos (✅/❌) o uno solo sin "x/y" → pasos cumplidos;
 *  · "x/y" con y ≤ 6 (Maldiciones, Postigos) → x;
 *  · "x/y" mayor (Poder de Juan, x/20) → cuartos (5, 10, 15, 20), para no avisar en cada Moneda.
 */
function milestone(label: string | null): number {
  if (!label) return 0;
  const frac = /(\d+)\s*\/\s*(\d+)/.exec(label);
  if (frac) {
    const x = Number(frac[1]), y = Number(frac[2]);
    if (y <= 0) return 0;
    return y <= 6 ? x : Math.floor((Math.min(x, y) / y) * 4);
  }
  return parseProgress(label).filter(p => p.done).length;
}

interface Toast { key: number; playerId: string; text: string; done: boolean }

/**
 * Aviso flotante bajo la barra superior cuando un villano avanza hacia su objetivo (una Maldición
 * más, un Postigo más, Peter Pan derrotado, Juan cruza 5/10/15/20 Monedas). Recibe el estado que se
 * está mostrando, así que en el turno de la IA sigue la reproducción paso a paso.
 */
export function ObjectiveProgressToast({ state }: { state: GameState }) {
  const current: Record<string, number> = {};
  for (const p of state.players) current[p.id] = milestone(getPlugin(p.villainId).getWinProgress?.(state, p) ?? null);

  const [prev, setPrev] = useState(current);
  const [toast, setToast] = useState<Toast | null>(null);
  const changed = state.players.some(p => prev[p.id] !== current[p.id]);
  if (changed) {
    // Estado derivado ajustado durante el render (sin commit intermedio).
    setPrev(current);
    const up = state.players.find(p => prev[p.id] !== undefined && current[p.id] > prev[p.id]);
    if (up) {
      const plugin = getPlugin(up.villainId);
      const label = plugin.getWinProgress?.(state, up) ?? '';
      const items = parseProgress(label);
      const frac = /(\d+)\s*\/\s*(\d+)/.exec(label);
      const done = frac ? Number(frac[1]) >= Number(frac[2]) : items.length > 0 && items.every(i => i.done);
      setToast(t => ({ key: (t?.key ?? 0) + 1, playerId: up.id, text: items.map(i => i.text).join(' · '), done }));
    }
  }

  if (!toast) return null;
  const player = state.players.find(p => p.id === toast.playerId);
  if (!player) return null;
  const plugin = getPlugin(player.villainId);

  return (
    <div key={toast.key} className={`objective-toast ${toast.done ? 'is-done' : ''}`}
      style={{ '--villain': plugin.color } as CSSProperties}
      role="status" aria-live="polite"
      onAnimationEnd={e => { if (e.animationName === 'objective-toast') setToast(null); }}>
      <span className="objective-toast-avatar">
        <img src={assetUrl(`villains/${player.villainId}.webp`)} alt="" />
      </span>
      <span className="flex flex-col min-w-0">
        <span className="objective-toast-eyebrow">{toast.done ? '¡Objetivo cumplido!' : `Objetivo · ${plugin.name}`}</span>
        <span className="objective-toast-text">{toast.text}</span>
      </span>
    </div>
  );
}
