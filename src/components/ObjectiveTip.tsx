import type { CSSProperties } from 'react';
import type { GameState, PlayerState } from '../core/types';
import { getPlugin } from '../core/villains/registry';
import { parseProgress } from './shared/winProgress';

interface Props {
  state: GameState;
  player: PlayerState;
  /** Hacia dónde se abre respecto a su ancla. */
  side: 'top' | 'left';
}

/**
 * Caja que aparece al pasar el ratón por el retrato de un villano (el de abajo, junto a la mano,
 * y el del botón lateral del rival): su objetivo y cómo va (Maldiciones, Postigos, Monedas…).
 * El ancla le pone la clase que la muestra en :hover (ver .objective-tip en board.css).
 */
export function ObjectiveTip({ state, player, side }: Props) {
  const plugin   = getPlugin(player.villainId);
  const progress = parseProgress(plugin.getWinProgress?.(state, player) ?? null);
  const isTurn   = state.players[state.currentPlayerIndex]?.id === player.id && !state.winner;
  return (
    <div className={`objective-tip is-${side}`} role="tooltip" style={{ '--villain': plugin.color } as CSSProperties}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="objective-tip-villain">{plugin.name}</span>
        <span className="objective-tip-player">{player.name}{isTurn ? ' · su turno' : ''}</span>
      </div>
      <p className="objective-tip-goal">{plugin.description}</p>
      {progress.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {progress.map((item, i) => (
            <span key={i} className={`guide-progress ${item.done ? 'is-done' : ''}`}>
              {progress.length > 1 ? (item.done ? '◆ ' : '◇ ') : ''}{item.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
