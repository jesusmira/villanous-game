/** Escritorio con un tablero por pantalla (ver .player-board en board.css): mismas medidas. */
export const ONE_BOARD_PER_SCREEN = '(min-width: 768px) and (min-height: 600px)';

/**
 * Lleva el tablero de `playerId` a la vista. En escritorio cada tablero ocupa la pantalla y el
 * scroll se ajusta a ellos (scroll-snap), así que basta con alinearlo arriba (su scroll-margin-top
 * ya deja sitio a la barra). En móvil, justo bajo la barra superior.
 */
export function scrollToBoard(playerId: string) {
  const el = document.querySelector<HTMLElement>(`[data-player-board="${playerId}"]`);
  if (!el) return;
  if (window.matchMedia(ONE_BOARD_PER_SCREEN).matches) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const nav = document.querySelector('nav')?.getBoundingClientRect().height ?? 48;
  window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - nav - 12, behavior: 'smooth' });
}
