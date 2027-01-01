import { useEffect, useLayoutEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { Lightbulb } from 'lucide-react';
import { TurnPhase } from '../core/types';
import type { GameState } from '../core/types';
import { loadTips, saveTips } from '../lib/firstTimeTips';
import type { TipsMemory } from '../lib/firstTimeTips';

interface TipDef {
  id: string;
  text: string;
  /** ¿Toca mostrarlo ahora? (solo se mira en el turno de la persona y sin ventanas abiertas) */
  when: (s: GameState, playerId: string) => boolean;
  /** Elemento al que señala; sin él, el consejo sale abajo en el centro. */
  anchor: (playerId: string) => Element | null;
}

const boardOf = (id: string) => document.querySelector(`[data-player-board="${id}"]`);

/** En orden de prioridad: se muestra el primero que toca y no se ha visto. */
const TIPS: TipDef[] = [
  {
    id: 'move',
    text: 'Empieza tu turno moviendo el peón (la corona): toca otra ubicación de tu Reino.',
    when: s => s.turnPhase === TurnPhase.MOVE,
    anchor: id => boardOf(id)?.querySelector('.loc-grid') ?? null,
  },
  {
    id: 'actions',
    text: 'Ahora usa las acciones de esta ubicación: las fichas que brillan. Cada una, una vez y en el orden que quieras.',
    when: s => s.turnPhase === TurnPhase.ACTIVATE,
    anchor: id => boardOf(id)?.querySelector('[data-pawn]')?.closest('.loc-frame') ?? null,
  },
  {
    id: 'playable',
    text: 'Las cartas con borde verde puedes jugarlas ya: arrástrala a una ubicación iluminada, o tócala para verla en grande y pulsa Jugar.',
    when: s => s.turnPhase === TurnPhase.ACTIVATE,
    anchor: () => document.querySelector('.hand-fan-slot.is-playable'),
  },
  {
    id: 'fate',
    text: 'Destino: robas 2 cartas del mazo de Destino de tu rival y eliges cuál ponerle en contra. ¡Frena su plan!',
    when: s => s.turnPhase === TurnPhase.ACTIVATE,
    anchor: id => [...(boardOf(id)?.querySelectorAll('.action-token.is-available img') ?? [])]
      .find(img => (img as HTMLImageElement).src.includes('/fate.'))?.closest('.action-token') ?? null,
  },
  {
    id: 'hero',
    text: 'Te han puesto un Héroe: tapa las acciones de arriba. Quítalo con Vencer, usando Aliados cuya Fuerza sume al menos la suya.',
    when: (s, id) => Object.values(s.players.find(p => p.id === id)?.locationStates ?? {}).some(l => l.heroCardInstIds.length > 0),
    anchor: id => boardOf(id)?.querySelector('[data-hero-layer] .villainous-card') ?? null,
  },
  {
    id: 'end-actions',
    text: 'Cuando no quieras hacer nada más, pulsa Fin acciones.',
    when: s => s.turnPhase === TurnPhase.ACTIVATE,
    anchor: () => document.querySelector('.turn-medallion'),
  },
  {
    id: 'draw',
    text: 'Pulsa Robar: rellenas tu mano y termina tu turno.',
    when: s => s.turnPhase === TurnPhase.DRAW,
    anchor: () => document.querySelector('.turn-medallion'),
  },
  {
    id: 'guide',
    text: 'Tu retrato abre tu Guía de Villano: tu objetivo, cuánto te falta y consejos. Pasa el ratón para ver tu progreso.',
    // Desde tu segundo turno, para no encadenar dos consejos nada más empezar.
    when: s => s.roundNumber >= 2,
    anchor: () => document.querySelector('.hand-avatar-dock') ?? document.querySelector('nav [aria-haspopup]'),
  },
];

interface Props {
  state: GameState;
  /** Persona a la que le toca (null si es la IA o no hay turno que explicar). */
  playerId: string | null;
  /** Hay algo delante (modal, repetición de la IA, aviso de turno…): no se muestra nada. */
  blocked: boolean;
}

/**
 * Consejos de la primera vez: una burbuja que señala el elemento del que habla, la primera vez
 * que aparece cada situación (mover, acciones, carta jugable, Destino, Héroe, robar…).
 * "Entendido" la marca como vista; "No mostrar más" apaga todos. Se recuerda en localStorage.
 */
export function FirstTimeTips({ state, playerId, blocked }: Props) {
  const [memory, setMemory] = useState<TipsMemory>(loadTips);
  const [pos, setPos] = useState<{ x: number; y: number; ax: number; below: boolean; anchored: boolean } | null>(null);

  // "Cómo jugar" puede volver a activarlos.
  useEffect(() => {
    const onReset = () => setMemory(loadTips());
    window.addEventListener('villanos:tips-reset', onReset);
    return () => window.removeEventListener('villanos:tips-reset', onReset);
  }, []);

  const tip = !memory.off && !blocked && playerId
    ? TIPS.find(t => !memory.seen.includes(t.id) && t.when(state, playerId) && t.anchor(playerId) !== null
        // El de la Guía puede salir sin ancla (móvil): abajo en el centro.
        || (t.id === 'guide' && !memory.seen.includes(t.id) && t.when(state, playerId)))
    : undefined;
  const tipId = tip?.id ?? null;

  // Posición junto al ancla, seguida en cada fotograma (scroll, mano que sube, animaciones) y
  // con la clase que la resalta.
  useLayoutEffect(() => {
    if (!tipId || !playerId) return;
    const def = TIPS.find(t => t.id === tipId)!;
    let frame = 0;
    let el: Element | null = null;
    const tick = () => {
      const next = def.anchor(playerId);
      if (next !== el) { el?.classList.remove('tip-target'); next?.classList.add('tip-target'); el = next; }
      if (!el) {
        setPos(p => (p && !p.anchored ? p : { x: window.innerWidth / 2, y: window.innerHeight - 140, ax: 0, below: false, anchored: false }));
      } else {
        const r = el.getBoundingClientRect();
        const below = r.top < 190;
        const cx = r.left + r.width / 2;
        const x = Math.round(Math.min(window.innerWidth - 170, Math.max(170, cx)));
        const y = Math.round(below ? Math.min(r.bottom, window.innerHeight - 160) + 14 : r.top - 14);
        // La burbuja no se sale de la pantalla; la flecha se desplaza para seguir apuntando al ancla.
        const ax = Math.round(Math.max(-140, Math.min(140, cx - x)));
        setPos(p => (p && p.x === x && p.y === y && p.ax === ax && p.below === below && p.anchored ? p : { x, y, ax, below, anchored: true }));
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(frame); el?.classList.remove('tip-target'); };
  }, [tipId, playerId]);

  if (!tip || !pos) return null;

  const dismiss = (all: boolean) => {
    const next = all ? { ...memory, off: true } : { ...memory, seen: [...memory.seen, tip.id] };
    setMemory(next);
    saveTips(next);
  };

  return (
    <div key={tip.id} role="status"
      className={`first-tip ${pos.below ? 'is-below' : 'is-above'} ${pos.anchored ? '' : 'is-free'}`}
      style={{ '--tip-x': `${pos.x}px`, '--tip-y': `${pos.y}px`, '--tip-arrow': `${pos.ax}px` } as CSSProperties}>
      <p className="first-tip-text"><Lightbulb className="first-tip-icon" aria-hidden="true" />{tip.text}</p>
      <div className="first-tip-actions">
        <button type="button" className="first-tip-off" onClick={() => dismiss(true)}>No mostrar más consejos</button>
        <button type="button" className="btn btn--primary btn--sm" onClick={() => dismiss(false)}>Entendido</button>
      </div>
    </div>
  );
}
