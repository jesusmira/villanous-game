import type { GameState } from '../core/types';
import { useGameStore } from '../state/gameStore';
import { CardComponent } from './CardComponent';
import { ModalStage } from './shared/ModalStage';

interface Props { state: GameState }

export function ShotRevealModal({ state }: Props) {
  const doResolveShotReveal = useGameStore(s => s.doResolveShotReveal);
  const { pendingShotReveal } = state;

  if (!pendingShotReveal) return null;
  const { revealedInstIds, totalCost, wicketStrength, won } = pendingShotReveal;
  const cards = revealedInstIds.map(id => state.allCards[id]).filter(Boolean);
  // Los Postigos que suman la Fuerza (mismo criterio que el efecto, ver queen_efectua_el_tiro), para
  // que la suma se pueda comprobar a simple vista.
  const owner = state.players.find(p => p.id === pendingShotReveal.actingPlayerId);
  const wickets = owner
    ? Object.values(owner.locationStates).flatMap(ls => ls.villainCardInstIds)
      .map(id => state.allCards[id]).filter(c => c?.isWicket)
    : [];

  return (
    <ModalStage
      zClass="z-110"
      tone={won ? 'gold' : 'fate'}
      eyebrow="Efectúa el tiro"
      widthClass="max-w-3xl lg:max-w-none"
      title={
        // Entrada con rebote: dorado y triunfal si se gana; en rojo, cayendo y temblando si falla.
        <span className={`shot-title ${won ? 'shot-title--win' : 'shot-title--fail'}`}>
          {won ? '¡Tiro conseguido!' : 'El tiro falla'}
        </span>
      }
      subtitle={won ? 'La Reina de Corazones gana la partida.' : 'Las cartas reveladas se descartan.'}
      actions={
        <button onClick={() => doResolveShotReveal()} className="btn btn--primary">Continuar</button>
      }
    >
      {/* Escritorio: a la izquierda las cartas reveladas (3 + 2) y a la derecha los Postigos (2 + 2),
          todas al mismo tamaño (card-size-shot lo ajusta para que quepa sin desplazar). Móvil: una
          sección debajo de otra. */}
      <div className="flex flex-col lg:flex-row items-center lg:items-start justify-center gap-5 lg:gap-0">
        <div className="modal-stage-section">
          <span className="modal-stage-label">Cartas reveladas</span>
          <div className="shot-group shot-group--reveal flex flex-wrap justify-center gap-3 sm:gap-4">
            {cards.map(card => (
              <CardComponent key={card.instId} card={card} state={state} sizeClassName="card-size-stage card-size-shot" />
            ))}
          </div>
        </div>
        {wickets.length > 0 && (
          <div className="modal-stage-section shot-group-divider">
            <span className="modal-stage-label">Postigos</span>
            <div className="shot-group shot-group--wickets flex flex-wrap justify-center gap-3 sm:gap-4">
              {/* De pie (sin el giro de Postigo del tablero) para que vayan al mismo tamaño que las demás. */}
              {wickets.map(w => (
                <CardComponent key={w.instId} card={{ ...w, isWicket: false }} state={state} sizeClassName="card-size-stage card-size-shot" />
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center justify-center gap-4 sm:gap-6">
        <span className="stage-stat">Precio total <b className={won ? 'text-gold-bright' : 'text-[#ff9c90]'}>{totalCost}</b></span>
        <span className="modal-stage-label">vs</span>
        <span className="stage-stat">Fuerza de Postigos <b className="text-gold-bright">{wicketStrength}</b></span>
      </div>
    </ModalStage>
  );
}
