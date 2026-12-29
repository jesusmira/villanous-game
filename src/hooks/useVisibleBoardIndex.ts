import { useEffect, useState } from 'react';

/**
 * Índice del tablero de jugador que se está viendo al hacer scroll: el último cuyo borde superior
 * ya ha pasado una línea al 40% de la altura de la ventana (los tableros son `[data-player-board]`
 * en PlayerBoard, en el mismo orden que `players`). Solo se actualiza desde eventos de scroll/
 * resize, así que no re-renderiza mientras no cambie de tablero.
 */
export function useVisibleBoardIndex(playerIds: string[]): number {
  const [index, setIndex] = useState(0);
  const idsKey = playerIds.join('|');

  useEffect(() => {
    const ids = idsKey.split('|');
    let frame = 0;
    const measure = () => {
      frame = 0;
      const line = window.innerHeight * 0.4;
      let active = 0;
      ids.forEach((id, i) => {
        const el = document.querySelector(`[data-player-board="${id}"]`);
        if (el && el.getBoundingClientRect().top <= line) active = i;
      });
      setIndex(active);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure); };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [idsKey]);

  return index;
}
