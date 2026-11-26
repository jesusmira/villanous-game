import { useEffect, useRef } from 'react';
import confetti from 'canvas-confetti';
import type { GameState } from '../core/types';
import { Image } from './Image';
import { assetUrl } from '../lib/assets';
import { ModalStage } from './shared/ModalStage';

interface Props {
  state: GameState;
  onPlayAgain: () => void;
}

/** Brasas de la derrota: posiciones fijas en un anillo alrededor del avatar (en % de su caja),
 *  con retardo y tamaño distintos para que no salgan todas a la vez. */
const EMBERS = Array.from({ length: 14 }, (_, i) => {
  const a = ((360 / 14) * i + (i % 2 ? 9 : -6)) * (Math.PI / 180);
  const r = 50 + (i % 3) * 4;
  return {
    left: 50 + r * Math.cos(a),
    top: 50 + r * Math.sin(a),
    delay: ((i * 0.37) % 1.6).toFixed(2),
    size: 4 + (i % 3) * 2,
  };
});

const CONFETTI_COLORS = ['#e9c349', '#f97316', '#d3bcf9'];

export function VictoryModal({ state, onPlayAgain }: Props) {
  const avatarRef = useRef<HTMLDivElement>(null);
  const winner = state.players.find(p => p.id === state.winner);
  // Victoria si gana una persona (o si no juega ninguna); Derrota si la IA te gana a ti.
  const humanLost = !!winner?.isAI && state.players.some(p => !p.isAI);

  useEffect(() => {
    if (!state.winner || humanLost) return;

    // El confeti sale del propio avatar, no del centro de la pantalla: primero una explosión en
    // todas direcciones cuando el avatar llega a lo alto de su rebote de entrada, y luego ráfagas
    // hacia los lados mientras sigue saltando (~8 s).
    const originOf = () => {
      const r = avatarRef.current?.getBoundingClientRect();
      return r
        ? { x: (r.left + r.width / 2) / window.innerWidth, y: (r.top + r.height / 2) / window.innerHeight }
        : { x: 0.5, y: 0.35 };
    };
    const burst = (angle: number, spread: number, particleCount: number, startVelocity: number) =>
      confetti({
        particleCount, angle, spread, origin: originOf(), startVelocity,
        gravity: 0.8, decay: 0.92, ticks: 220, colors: CONFETTI_COLORS,
      });

    const first = setTimeout(() => { burst(90, 360, 90, 32); }, 420);
    const animationEnd = Date.now() + 8000;
    const interval = setInterval(() => {
      if (Date.now() >= animationEnd) { clearInterval(interval); return; }
      burst(60, 50, 35, 26);
      burst(120, 50, 35, 26);
    }, 1300);

    return () => { clearTimeout(first); clearInterval(interval); };
  }, [state.winner, humanLost]);

  if (!state.winner) return null;

  // Jugada final: las líneas del log desde el último separador de turno. Si el ganador
  // es la IA, esto es exactamente su turno ganador — lo que el jugador no vio en vivo.
  const lastTurnSeparator = state.log.reduce(
    (last, line, i) => (line.startsWith('--- Turno de') ? i : last), -1,
  );
  const finalTurnLines = state.log
    .slice(lastTurnSeparator + 1)
    .filter(line => line.trim().length > 0);

  const statClass = humanLost ? 'text-[#ff9c90]' : 'text-gold-bright';

  return (
    <ModalStage
      tone={humanLost ? 'fate' : 'gold'}
      eyebrow={humanLost ? 'Derrota' : '¡Victoria!'}
      title={humanLost ? <span className="victory-title--lose">{winner?.name ?? ''}</span> : (winner?.name ?? '')}
      subtitle="ha ganado la partida"
      widthClass="max-w-md"
      actions={<button onClick={onPlayAgain} className="btn btn--primary">Jugar de nuevo</button>}
    >
      {/* Retrato del villano ganador. Es lo PRIMERO del contenido y .modal-stage-content tiene
          overflow-y:auto, así que sin el margen superior (mt-10) su halo se cortaba en seco por
          arriba (mismo caso que la moneda de StartRevealModal); también deja sitio a las brasas.
          Victoria: rebota y suelta el confeti. Derrota: anillo rojo, temblor fuerte y brasas. */}
      <div ref={avatarRef} className={`victory-avatar order-first mt-10 ${humanLost ? 'victory-avatar--lose' : 'victory-avatar--win'}`}>
        <div className="villain-avatar-ring victory-avatar-ring">
          <div className="w-24 h-24 sm:w-32 sm:h-32 rounded-full overflow-hidden bg-black">
            <Image
              src={assetUrl(`villains/${winner?.villainId}.webp`)}
              alt={winner?.name}
              className="w-full h-full object-cover scale-125"
            />
          </div>
        </div>
        {humanLost && EMBERS.map((e, i) => (
          <span
            key={i}
            className="victory-ember"
            style={{ left: `${e.left}%`, top: `${e.top}%`, animationDelay: `${e.delay}s`, width: e.size, height: e.size }}
          />
        ))}
      </div>

      <div className="flex items-center justify-center gap-6">
        <span className="stage-stat">Poder <b className={statClass}>{winner?.power ?? 0}</b></span>
        <span className="stage-stat">Ronda <b className={statClass}>{state.roundNumber}</b></span>
      </div>

      {finalTurnLines.length > 0 && (
        <div className="modal-stage-section">
          <span className="modal-stage-label">Jugada final</span>
          <div className="history-sheet history-scroll w-full max-h-40! overflow-y-auto flex flex-col gap-1">
            {finalTurnLines.map((line, i) => (
              <p key={i} className="font-narrative text-[15px] leading-snug text-[#efe6d2]/80">{line}</p>
            ))}
          </div>
        </div>
      )}
    </ModalStage>
  );
}
