import type { CSSProperties } from 'react';
import type { GameState, VillainId } from '../core/types';
import { getPlugin } from '../core/villains/registry';
import { useVisibleBoardIndex } from '../hooks/useVisibleBoardIndex';

/** Partículas por villano: cuántas y de qué tipo (la forma y el movimiento van en CSS). */
const PARTICLE_COUNT: Record<VillainId, number> = { maleficent: 22, hook: 70, jhon: 18, queen: 14 };

/** Pseudoaleatorio fijo (misma posición en cada render, sin Math.random en el render). */
function seeded(i: number, salt: number): number {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Ambiente del villano cuyo tablero se está viendo (escritorio): un resplandor de su color y
 * partículas propias — chispas verdes que suben (Maléfica), niebla y estrellas de Nunca Jamás
 * (Garfio), destellos dorados que caen (Príncipe Juan) y pétalos de rosa (Reina de Corazones).
 * Una capa por jugador; al cambiar de tablero se funden. Va detrás de todo (z-index -1; el fondo
 * de la mesa está en <html>) y solo se anima la capa visible.
 */
export function VillainAmbient({ state }: { state: GameState }) {
  const visible = useVisibleBoardIndex(state.players.map(p => p.id));

  return (
    <div className="villain-ambient" aria-hidden="true">
      {state.players.map((p, idx) => {
        const n = PARTICLE_COUNT[p.villainId] ?? 16;
        return (
          <div key={p.id}
            className={`ambient-layer ambient-${p.villainId} ${idx === visible ? 'is-on' : ''}`}
            style={{ '--villain': getPlugin(p.villainId).color } as CSSProperties}>
            <div className="ambient-glow" />
            {p.villainId === 'hook' && <><div className="ambient-mist" /><div className="ambient-mist is-2" /></>}
            {Array.from({ length: n }, (_, i) => (
              <span key={i} className="ambient-p" style={{
                '--x': `${(seeded(i, 1) * 100).toFixed(2)}%`,
                '--y': `${(seeded(i, 2) * 100).toFixed(2)}%`,
                '--s': (0.5 + seeded(i, 3)).toFixed(2),
                '--d': `${(9 + seeded(i, 4) * 12).toFixed(1)}s`,
                '--delay': `${(-seeded(i, 5) * 20).toFixed(1)}s`,
                '--drift': `${((seeded(i, 6) - 0.5) * 120).toFixed(0)}px`,
              } as CSSProperties} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
