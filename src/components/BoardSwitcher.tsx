import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { GameState } from '../core/types';
import { getPlugin } from '../core/villains/registry';
import { assetUrl } from '../lib/assets';
import { useVisibleBoardIndex } from '../hooks/useVisibleBoardIndex';
import { scrollToBoard, ONE_BOARD_PER_SCREEN } from '../lib/scrollToBoard';

/**
 * Botón flotante en el borde derecho (escritorio) para saltar al otro tablero y volver: muestra el
 * retrato del villano al que lleva y una flecha hacia donde está (↓ abajo, ↑ arriba). Con más de
 * dos jugadores lleva al siguiente, en orden y dando la vuelta.
 */
export function BoardSwitcher({ state }: { state: GameState }) {
  const players = state.players;
  const visible = useVisibleBoardIndex(players.map(p => p.id));

  // Rueda del ratón (escritorio, un tablero por pantalla): cada gesto pasa al tablero siguiente o
  // anterior. Con el ajuste de scroll obligatorio, un giro corto volvía al mismo tablero y
  // parecía que la rueda no funcionaba. Solo sobre el contenido de la página (no dentro de
  // modales ni de la mano) y con una pausa para que un gesto largo no salte varios.
  const idsKey = players.map(p => p.id).join('|');
  const visibleRef = useRef(visible);
  useEffect(() => { visibleRef.current = visible; }, [visible]);
  useEffect(() => {
    const ids = idsKey.split('|');
    if (ids.length < 2) return;
    let lockedUntil = 0;
    const onWheel = (e: WheelEvent) => {
      if (!window.matchMedia(ONE_BOARD_PER_SCREEN).matches) return;
      if (e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      const t = e.target as Element | null;
      if (!t || !(t.closest('main') || t === document.body || t === document.documentElement)) return;
      e.preventDefault();
      const now = performance.now();
      if (now < lockedUntil || Math.abs(e.deltaY) < 4) return;
      const next = visibleRef.current + (e.deltaY > 0 ? 1 : -1);
      if (next < 0 || next >= ids.length) return;
      lockedUntil = now + 700;
      visibleRef.current = next;
      scrollToBoard(ids[next]);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [idsKey]);

  if (players.length < 2) return null;

  const targetIdx = (visible + 1) % players.length;
  const target = players[targetIdx];
  const plugin = getPlugin(target.villainId);
  const goingDown = targetIdx > visible;
  const label = `Ver el tablero de ${plugin.name}${target.isAI ? ' (IA)' : ''}`;

  return (
    <div className="board-switcher-dock objective-tip-anchor">
    <button type="button" className="board-switcher" onClick={() => scrollToBoard(target.id)}
      title={label} aria-label={label} style={{ '--villain': plugin.color } as CSSProperties}>
      {!goingDown && <ChevronUp className="board-switcher-arrow" aria-hidden="true" />}
      <span className="board-switcher-avatar">
        <img src={assetUrl(`villains/${target.villainId}.webp`)} alt="" />
      </span>
      <span className="board-switcher-name">{plugin.name}</span>
      {goingDown && <ChevronDown className="board-switcher-arrow" aria-hidden="true" />}
    </button>
    </div>
  );
}
