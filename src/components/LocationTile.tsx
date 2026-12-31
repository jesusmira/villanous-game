import { useLayoutEffect, useRef, useState } from 'react';
import { CardDeck } from '../core/types';
import type { LocationDef, LocationState, GameState, CardInstId, CardInst } from '../core/types';
import type { CSSProperties } from 'react';
import { CardComponent } from './CardComponent';
import { AttachTargetModal } from './AttachTargetModal';
import { createPortal } from 'react-dom';
import { useDropTarget } from '../hooks/dragCore';
import { Crown } from 'lucide-react';
import { ACTION_IMG } from './shared/actionImages';
import { assetUrl } from '../lib/assets';

/* Border color class per action type */
/** Cuánto asoma por la derecha cada Objeto unido a un Héroe (en % del ancho de la carta). */
const ITEM_PEEK_PCT = 30;

const ACTION_BORDER: Record<string, string> = {
  GAIN_POWER:     'border-primary',
  PLAY_CARD:      'border-primary',
  ACTIVATE_CARD:  'border-primary',
  FATE:           'border-error',
  VANQUISH:       'border-error',
  DISCARD:        'border-error',
  MOVE_HERO:      'border-secondary-fixed',
  MOVE_ITEM_ALLY: 'border-secondary-fixed',
};

const ACTION_TEXT_COLOR: Record<string, string> = {
  GAIN_POWER:     'text-primary',
  PLAY_CARD:      'text-primary',
  ACTIVATE_CARD:  'text-primary',
  FATE:           'text-error',
  VANQUISH:       'text-error',
  DISCARD:        'text-error',
  MOVE_HERO:      'text-secondary-fixed',
  MOVE_ITEM_ALLY: 'text-secondary-fixed',
};

const ACTION_LABELS: Record<string, string> = {
  GAIN_POWER:     'Ganar Poder',
  PLAY_CARD:      'Jugar Carta',
  MOVE_ITEM_ALLY: 'Mover Obj/Ali',
  MOVE_HERO:      'Mover Héroe',
  VANQUISH:       'Vencer',
  ACTIVATE_CARD:  'Activar',
  FATE:           'Destino',
  DISCARD:        'Descartar',
};

interface Props {
  locDef: LocationDef;
  locState: LocationState;
  state: GameState;
  villainColor: string;
  isCurrentPawn: boolean;
  coveredSlotIndices: number[];
  availableSlotIndices: number[];
  /** Casillas ya usadas este turno (solo en la ubicación del peón del jugador activo). */
  usedSlotIndices?: number[];
  /** Casillas tapadas que Sir Hiss permite elegir (clicables aunque estén tapadas). */
  hissChoiceSlotIndices?: number[];
  /**
   * Casillas tapadas aquí por un Héroe Agrandado (Reina de Corazones) que FÍSICAMENTE está en
   * OTRA ubicación — ver `enlargedTargetLocationId`/`enlargedTargetSlotIndex` en CardInst y
   * `getCoveredSlotIndices` (slotHelpers.ts), que ya las cuenta como tapadas pero sin indicar de
   * dónde viene el bloqueo. Sin esto, una casilla tapada por un Agrandado remoto se veía igual
   * que una tapada por un Héroe que sí está aquí, perdiendo la pista visual de que el origen del
   * bloqueo está en otro sitio.
   */
  remoteEnlargedCoverage?: { slotIndex: number; card: CardInst }[];
  /** Aviso "contra ti": clave que cambia en cada aviso sobre esta ubicación (reinicia el pulso rojo). */
  alertKey?: number;
  /** Turno de la IA: clave que cambia cada vez que actúa aquí (reinicia el pulso dorado). */
  focusKey?: number;
  selectedCardId: CardInstId | null;
  onSlotClick?: (slotIndex: number) => void;
  onCardClick: (cardInstId: CardInstId) => void;
  /** MOVE phase: click the whole tile to move pawn here */
  onLocationClick?: (locId?: string) => void;
  /** MOVE phase: this location is a valid movement destination */
  isMovableTarget?: boolean;
  /** ACTIVATE phase: highlight when a hand card is selected */
  playHighlight?: { playState: 'valid' | 'cant-afford' | 'blocked'; cost: number };
  /** ACTIVATE phase: called when a card is dropped here */
  onCardDrop?: () => void;
  /** Fate click-select: clicking this location plays the selected fate card */
  onFateLocationClick?: () => void;
  /** ACTIVATE phase: drag a villain card from this tile */
  onVillainCardDragStart?: (cardId: string) => void;
  onVillainCardDragEnd?: () => void;
  /** ACTIVATE phase: drag a hero card from this tile */
  onHeroCardDragStart?: (cardId: string) => void;
  onHeroCardDragEnd?: () => void;
  /** MOVE phase: raven card instance id — makes that card draggable to any location */
  ravenInstId?: string;
  onRavenDragStart?: (cardId: string) => void;
  onRavenDragEnd?: () => void;
  /** MOVE phase: sheriff card instance id — draggable to adjacent locations */
  sherifInstId?: string;
  onSherifDragStart?: (cardId: string) => void;
  onSherifDragEnd?: () => void;
  /** Board artwork image URL for this villain */
  boardImageUrl?: string | null;
  /** Index of this location in the villain's location array (0–3) */
  locationIndex?: number;
}

export function LocationTile({
  locDef, locState, state, villainColor, isCurrentPawn,
  coveredSlotIndices, availableSlotIndices, usedSlotIndices = [], hissChoiceSlotIndices = [], remoteEnlargedCoverage = [], alertKey, focusKey, selectedCardId,
  onSlotClick, onCardClick,
  onLocationClick, isMovableTarget, playHighlight, onCardDrop,
  boardImageUrl, locationIndex = 0,
  onVillainCardDragStart, onVillainCardDragEnd,
  onHeroCardDragStart, onHeroCardDragEnd,
  onFateLocationClick,
  ravenInstId, onRavenDragStart, onRavenDragEnd,
  sherifInstId, onSherifDragStart, onSherifDragEnd,
}: Props) {
  const { ref: dropRef, isOver: isDragOver } = useDropTarget(onCardDrop);

  // CSS background-position: 4 equal sections → 0%, 33.33%, 66.67%, 100%
  const bgPos = `${locationIndex * (100 / 3)}% center`;
  const allFromVillainSlot = locState.villainCardInstIds.map(id => state.allCards[id]).filter(Boolean);
  // Fate items (Polvo de Hada, Burla, etc.) live in villainCardInstIds but belong at the TOP with heroes
  const fateItemCards  = allFromVillainSlot.filter(c => c.deck === CardDeck.FATE && c.instId);
  const villainCards   = allFromVillainSlot.filter(c => c.deck !== CardDeck.FATE && c.instId);
  const heroCards      = locState.heroCardInstIds.map(id => state.allCards[id]).filter(c => c && c.instId);
  // TOP overlay: hero cards + fate items (enemies/threats). Un Héroe Menguado (Reina de
  // Corazones) se renderiza aparte, en miniatura y posicionado sobre la única casilla que sigue
  // tapando, para que se vea claramente que la otra queda libre — no en la fila normal.
  const shrunkHeroCards = heroCards.filter(c => c.isShrunk);
  // Objetos de Destino UNIDOS a un Héroe de la fila: no van sueltos en la pila, sino detrás de su
  // Héroe asomando por la derecha (Héroe delante; el 2.º Objeto detrás del 1.º, más a la derecha).
  // Los de un Héroe Menguado o sin Héroe siguen como carta suelta de la pila, como antes.
  const rowHeroes      = heroCards.filter(c => !c.isShrunk);
  const itemsOfHero    = (heroId: string) => fateItemCards.filter(c => c.attachedToInstId === heroId);
  const looseFateItems = fateItemCards.filter(c => !rowHeroes.some(h => h.instId === c.attachedToInstId));
  const topCards       = [...rowHeroes, ...looseFateItems];
  // BOTTOM ally zone: villain deck cards only (allies, items, curses, effects)
  const allyZoneCards  = villainCards;

  // Pila de Héroes: con 2+ cartas arriba, se apilan como un mazo (la de delante entera, las demás
  // asomando por arriba) y al tocarla se abren todas en grande (AttachTargetModal). Desde ahí se puede
  // traer una al frente, p. ej. para arrastrarla con Mover Héroe.
  const [frontId, setFrontId] = useState<string | null>(null);
  const [pileOpen, setPileOpen] = useState(false);
  // Ubicación que se acaba de desbloquear (p. ej. el Árbol del Ahorcado de Garfio): el candado
  // tiembla, salta abierto y se desvanece, y la ubicación se ilumina. Antes solo sonaba.
  const [prevLocked, setPrevLocked] = useState(locState.isLocked);
  const [unlockKey, setUnlockKey] = useState(0);
  if (prevLocked !== locState.isLocked) {
    setPrevLocked(locState.isLocked);
    if (prevLocked && !locState.isLocked) setUnlockKey(k => k + 1);
  }
  const isPile = topCards.length > 1;
  const pileCards = isPile && frontId && topCards.some(c => c.instId === frontId)
    ? [...topCards.filter(c => c.instId !== frontId), topCards.find(c => c.instId === frontId)!]
    : topCards;

  // Sir Hiss: con el peón aquí, puede usarse UNA casilla tapada por Héroes. Mientras esa elección
  // esté disponible, las cartas de Héroe se deslizan hacia arriba lo justo para dejar a la vista
  // la fila de casillas, y vuelven a bajar en cuanto se usa (getHissChoiceSlotIndices deja de
  // devolver casillas). El desplazamiento se MIDE (no es fijo) porque el tamaño de las cartas y
  // de la ubicación cambia con la pantalla; se guarda en la variable CSS --hiss-lift sin pasar por
  // estado. Cuándo se APLICA lo decide el CSS (.hiss-lift-tile en animations.css): en táctil
  // siempre; con ratón, solo mientras el puntero está sobre los Héroes o sobre una casilla de Hiss.
  const hissLiftActive = hissChoiceSlotIndices.length > 0 && heroCards.length > 0;
  const tileRef = useRef<HTMLDivElement>(null);
  const row1Ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tile = tileRef.current;
    if (!tile) return;
    if (!hissLiftActive) { tile.style.setProperty('--hiss-lift', '0px'); return; }
    const measure = () => {
      const row1 = row1Ref.current;
      if (!row1) return;
      // Borde inferior de las cartas SIN el desplazamiento que tengan aplicado ahora mismo (puede
      // ser 0, el total o un valor intermedio de la transición): se lee de su transform real.
      const layers = tile.querySelectorAll<HTMLElement>('[data-hero-layer]');
      let bottom = -Infinity;
      layers.forEach(el => {
        const ty = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
        bottom = Math.max(bottom, el.getBoundingClientRect().bottom - ty);
      });
      const lift = Math.max(0, Math.ceil(bottom - row1.getBoundingClientRect().top + 6));
      tile.style.setProperty('--hiss-lift', `${lift}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [hissLiftActive, topCards.length, shrunkHeroCards.length]);
  const liftTransform = 'translateY(calc(-1 * var(--hiss-lift-now, 0px)))';

  /* Split action slots: normal = 2 top + 2 bottom; actionsInBottomRow = 0 top + all bottom */
  const row1 = locDef.actionsInBottomRow ? [] : locDef.actions.slice(0, 2);
  const row2Slots = locDef.actionsInBottomRow
    ? locDef.actions.map((slot, i) => ({ slot, idx: i }))
    : locDef.actions.slice(2, 4).map((slot, i) => ({ slot, idx: i + 2 }));

  return (
    // La zona de "soltar" (dropRef) vive en TODO el bloque, no solo en la imagen de la
    // ubicación de más abajo: los Aliados/Objetos y los Héroes (arriba, en overlay) están
    // fuera de esa imagen, así que soltar una carta justo donde se agarró — el caso normal —
    // caía en una franja sin ninguna zona registrada y el movimiento no hacía nada. En
    // ratón (recorridos más largos, casi siempre cruzan hacia la imagen de otra ubicación)
    // colaba por casualidad; en táctil, con gestos cortos, prácticamente nunca.
    <div ref={dropRef} className="flex flex-col gap-2">

      {/* ── Location card ─────────────────────────────────── */}
      <div ref={tileRef} className={`loc-tile-box relative w-full aspect-3/4 ${hissLiftActive ? 'hiss-lift-tile' : ''}`}>

        {/* ── Top overlay: hero cards + fate items ─────────────── */}
        {/* Una carta: centrada, como siempre. Varias: pila tipo mazo — la de delante entera y las
            demás asomando por arriba (-13 px por carta). Tocar la pila abre todas en grande. */}
        {topCards.length > 0 && (
          <div data-hero-layer className="absolute top-0 inset-x-0 z-30 flex justify-center pointer-events-none hiss-lift-layer"
            style={{ transform: liftTransform, paddingTop: isPile ? `${(pileCards.length - 1) * 13}px` : undefined }}>
            {/* Si el Héroe de delante lleva Objetos, se corre a la izquierda la mitad de lo que
                asoman, para que el conjunto Héroe + Objetos quede centrado. */}
            <div className="relative" style={{
              transform: `translateX(-${(itemsOfHero(pileCards[pileCards.length - 1].instId).length * ITEM_PEEK_PCT) / 2}%)`,
            }}>
              {pileCards.map((card, idx) => {
                const isHero = heroCards.includes(card);
                const depth = pileCards.length - 1 - idx;   // 0 = la de delante
                const isFront = depth === 0;
                const items = isHero ? itemsOfHero(card.instId) : [];
                return (
                  <div key={card.instId}
                    className={`pointer-events-auto ${isFront ? 'relative' : 'absolute inset-x-0 top-0'}`}
                    style={isFront ? { zIndex: pileCards.length } : {
                      zIndex: idx,
                      transform: `translateY(${-depth * 13}px) scale(${1 - depth * 0.03})`,
                      transformOrigin: 'top center',
                      filter: `brightness(${1 - depth * 0.12})`,
                    }}
                  >
                    {/* Objetos unidos: DETRÁS del Héroe, asomando por la derecha (el 2.º detrás
                        del 1.º, un poco más a la derecha). `isolation` para que su z-index negativo
                        quede dentro de este Héroe y no detrás de la ubicación. */}
                    {items.length > 0 && (
                      <div className="absolute inset-0" style={{ isolation: 'isolate' }}>
                        {items.map((item, k) => (
                          <div key={item.instId} className="absolute inset-0"
                            style={{ zIndex: items.length - k, transform: `translateX(${(k + 1) * ITEM_PEEK_PCT}%)`, filter: `brightness(${0.92 - k * 0.08})` }}>
                            <CardComponent
                              card={item}
                              state={state}
                              inspectable
                              selected={selectedCardId === item.instId}
                              onClick={() => (isPile ? setPileOpen(true) : onCardClick(item.instId))}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="relative" style={{ zIndex: items.length + 1 }}>
                    <CardComponent
                      card={card}
                      state={state}
                      inspectable
                      selected={selectedCardId === card.instId}
                      onClick={() => (isPile ? setPileOpen(true) : onCardClick(card.instId))}
                      // Solo la de delante se arrastra (Mover Héroe); para otra, traerla al frente.
                      draggable={isFront && isHero && !!onHeroCardDragStart}
                      onDragStart={isFront && isHero && onHeroCardDragStart ? () => onHeroCardDragStart(card.instId) : undefined}
                      onDragEnd={isFront && isHero ? () => onHeroCardDragEnd?.() : undefined}
                    />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {/* Mismo modal que "Elige un Héroe" (cartas grandes, Ver tablero, Cancelar): tocar una la
            pone delante de la pila. Portal a <body>: la pila vive dentro de capas con transform
            (Sir Hiss) que romperían el position: fixed del modal. */}
        {pileOpen && isPile && createPortal(
          <AttachTargetModal
            state={state}
            cardName={locDef.name}
            reqTarget="HERO"
            candidates={[...pileCards].reverse().map(c => c.instId)}
            subtitle="El que elijas se pondrá delante de la pila."
            onSelect={id => { setFrontId(id); setPileOpen(false); }}
            onCancel={() => setPileOpen(false)}
          />,
          document.body,
        )}

        {/* ── Héroes Menguados: en miniatura, sobre la única casilla que siguen tapando ── */}
        {shrunkHeroCards.map(card => {
          const slotIdx = card.shrunkKeptSlotIndex ?? 0;
          return (
            <div key={card.instId} data-hero-layer
              className="absolute z-30 pointer-events-auto hover:z-40 hiss-lift-layer drop-shadow-[0_10px_20px_rgba(0,0,0,0.8)]"
              style={{ top: '6%', left: slotIdx === 0 ? '30%' : '70%', transform: `translateX(-50%) ${liftTransform}` }}
            >
              <CardComponent
                card={card}
                state={state}
                inspectable
                selected={selectedCardId === card.instId}
                onClick={() => onCardClick(card.instId)}
                sizeClassName="card-size-shrunk-slot"
                draggable={!!onHeroCardDragStart}
                onDragStart={onHeroCardDragStart ? () => onHeroCardDragStart(card.instId) : undefined}
                onDragEnd={() => onHeroCardDragEnd?.()}
              />
            </div>
          );
        })}

        {/* ── Visual background — starts at 15% to leave room for hero overlay ── */}
        <div
          onClick={onFateLocationClick && playHighlight?.playState === 'valid' ? onFateLocationClick : onLocationClick ? () => onLocationClick(locDef.id) : undefined}
          className={`loc-frame absolute inset-x-0 bottom-0 rounded-xl overflow-hidden pointer-events-auto
            ${locState.isLocked
              ? 'is-locked cursor-not-allowed'
              : isMovableTarget
                ? 'is-target'
                : isDragOver && playHighlight?.playState === 'valid'
                  ? 'is-target-hot'
                  : playHighlight?.playState === 'valid'
                    ? 'is-target'
                    : playHighlight?.playState === 'cant-afford'
                      ? 'is-cant-afford'
                      : playHighlight?.playState === 'blocked'
                        ? 'is-blocked-target'
                        : isCurrentPawn ? 'is-pawn' : 'is-idle'}
          `}
          style={{ top: '15%', height: '85%' }}
        >
          {/* Board artwork image */}
          {boardImageUrl && (
            <div
              className="loc-art absolute inset-0 pointer-events-none"
              style={{
                backgroundImage: `url(${boardImageUrl})`,
                backgroundSize: '400% auto',
                backgroundPosition: bgPos,
                backgroundRepeat: 'no-repeat',
              }}
            />
          )}

          {/* Gradient overlays for readability */}
          <div className="absolute inset-0 pointer-events-none"
            style={{ background: boardImageUrl
              ? `linear-gradient(160deg, ${villainColor}22 0%, rgba(14,14,14,0.2) 100%)`
              : `linear-gradient(160deg, ${villainColor}28 0%, #0e0e0e 65%)` }} />
          <div className="loc-art-shade absolute inset-0 pointer-events-none bg-linear-to-t from-background/75 via-background/10 to-transparent" />

          {/* Aviso "contra ti": pulso rojo cuando el rival acaba de tocar esta ubicación */}
          {alertKey ? <span key={alertKey} className="loc-alert-ring" aria-hidden="true" /> : null}
          {/* Turno de la IA: pulso dorado donde acaba de actuar */}
          {focusKey ? <span key={`f${focusKey}`} className="loc-focus-ring" aria-hidden="true" /> : null}

          {/* Recién desbloqueada: velo que se aclara + candado que salta y se va */}
          {unlockKey > 0 && !locState.isLocked && (
            <div key={`u${unlockKey}`} className="loc-unlock" aria-hidden="true">
              <div className="loc-unlock-veil" />
              <div className="loc-unlock-glow" />
              <div className="loc-unlock-lock">
                <img src={assetUrl('ui/lock.webp')} alt="" className="w-full h-full object-cover" />
              </div>
            </div>
          )}

          {/* Locked overlay */}
          {locState.isLocked && (
            <>
              <div className="absolute inset-0 bg-background/65 backdrop-blur-[2px]" />
              <div className="absolute bottom-2 right-2 z-10">
                <div className="rounded-2xl overflow-hidden border border-outline-variant/20 w-16 h-16">
                  <img
                    src={assetUrl('ui/lock.webp')}
                    alt="Bloqueado"
                    className="w-full h-full object-cover opacity-80"
                  />
                </div>
              </div>
            </>
          )}

          {/* Pawn indicator */}
          {isCurrentPawn && !locState.isLocked && (
            <div data-pawn="" className="absolute top-2 right-2 lg:top-2.5 lg:right-2.5 z-20 w-7 h-7 lg:w-9 lg:h-9 rounded-full flex items-center justify-center
              bg-[radial-gradient(circle_at_35%_30%,#3a2c14_0%,#140f08_75%)] border border-gold-bright/80
              shadow-[0_0_0_1px_rgba(0,0,0,0.7),0_0_16px_rgba(230,196,106,0.55),0_4px_10px_rgba(0,0,0,0.7)]">
              <Crown
                className="w-4 h-4 lg:w-5 lg:h-5"
                strokeWidth={1.75}
                style={{
                  color: '#f6dd94',
                  fill: 'rgba(246,221,148,0.18)',
                  filter: 'drop-shadow(0 0 4px rgba(246,221,148,0.7))',
                }}
              />
            </div>
          )}

          {/* Location name + coste badge */}
          <div className="absolute inset-0 flex flex-col justify-end items-center p-3 gap-1.5">
            {playHighlight && (
              <div className={`relative z-20 flex items-center gap-1 px-2.5 py-0.5 rounded-full font-stats text-[10px] font-bold border backdrop-blur-sm shadow-[0_4px_10px_rgba(0,0,0,0.6)] ${
                playHighlight.playState === 'valid'
                  ? 'bg-[#2a1f0a]/85 border-gold-bright/70 text-gold-bright'
                  : playHighlight.playState === 'cant-afford'
                    ? 'bg-[#2b160b]/85 border-[#d68c50]/70 text-[#f0b483]'
                    : 'bg-[#2a0d12]/80 border-red-400/40 text-red-300'
              }`}>
                {playHighlight.playState === 'valid'        && '✓'}
                {playHighlight.playState === 'cant-afford'  && '✗'}
                {playHighlight.playState === 'blocked'      && '⊘'}
                {playHighlight.cost > 0 && <span>{playHighlight.cost}</span>}
              </div>
            )}
            {/* Desktop: título normal */}
            <h3 className="loc-nameplate relative z-20 hidden lg:block font-serif font-semibold text-[10px] md:text-xs uppercase tracking-[0.16em] text-center"
              style={{
                color: locState.isLocked ? '#958c9e' : '#f3e2b3',
                textShadow: '0 1px 2px rgba(0,0,0,0.9), 0 0 12px rgba(230,196,106,0.25)',
              }}>
              {locDef.name}
            </h3>

            {/* Mobile: botón clicable */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                onLocationClick?.(locDef.id);
              }}
              disabled={!onLocationClick && !onCardDrop}
              className="relative z-20 lg:hidden font-semibold text-[10px] uppercase tracking-[0.14em] px-2 py-1 rounded-md border transition-all duration-200 active:scale-95 min-h-8 w-full backdrop-blur-sm"
              style={{
                color: locState.isLocked ? '#958c9e' : '#f3e2b3',
                borderColor: !onLocationClick && !onCardDrop ? 'rgba(149,140,158,0.3)' : 'rgba(246,221,148,0.6)',
                background: !onLocationClick && !onCardDrop ? 'rgba(10,8,16,0.55)' : 'linear-gradient(180deg, rgba(60,44,18,0.75), rgba(20,15,10,0.8))',
                textShadow: '0 1px 2px rgba(0,0,0,0.9)',
              }}>
              {locDef.name}
            </button>
          </div>
        </div>

        {/* ── Action tokens — always visible; greyed out when locked ── */}
        <div className={`absolute inset-x-0 bottom-0 flex flex-col justify-between items-center py-4 px-2 pointer-events-none transition-opacity ${locState.isLocked ? 'opacity-30' : ''}`}
          style={{ top: '15%', height: '85%' }}>
          <div ref={row1Ref} className="flex justify-center gap-2 lg:gap-3 w-full pointer-events-auto">
            {row1.map((slot, idx) => (
              <ActionToken
                key={idx}
                slotType={slot.type}
                slotValue={slot.value}
                covered={locState.isLocked || coveredSlotIndices.includes(idx)}
                available={!locState.isLocked && availableSlotIndices.includes(idx)}
                used={usedSlotIndices.includes(idx)}
                hissChoice={!locState.isLocked && hissChoiceSlotIndices.includes(idx)}
                remoteCoverageBy={remoteEnlargedCoverage.find(r => r.slotIndex === idx)?.card}
                onClick={() => onSlotClick?.(idx)}
              />
            ))}
          </div>
          <div className="flex justify-center gap-2 lg:gap-3 w-full mb-10 pointer-events-auto">
            {row2Slots.map(({ slot, idx }) => (
              <ActionToken
                key={idx}
                slotType={slot.type}
                slotValue={slot.value}
                covered={locState.isLocked || coveredSlotIndices.includes(idx)}
                available={!locState.isLocked && availableSlotIndices.includes(idx)}
                used={usedSlotIndices.includes(idx)}
                hissChoice={!locState.isLocked && hissChoiceSlotIndices.includes(idx)}
                remoteCoverageBy={remoteEnlargedCoverage.find(r => r.slotIndex === idx)?.card}
                onClick={() => onSlotClick?.(idx)}
              />
            ))}
          </div>
        </div>
      </div>

      {/* ── Ally / villain card zone — heroes NOT here ──────── */}
      <div className={`card-slot ally-zone group ${allyZoneCards.length === 0 ? 'is-empty' : ''}`}>
        {allyZoneCards.length === 0 ? (
          <span className="ally-zone-label absolute bottom-1 left-2 font-serif text-[7px] font-semibold text-gold/35 uppercase tracking-[0.2em] group-hover:text-gold/60 transition-colors">
            Aliados y objetos
          </span>
        ) : (
          /* Stacked cards - overlap based on count */
          <div className={`ally-stack flex transition-all duration-200 ${allyZoneCards.length === 1 ? 'justify-center w-full' : ''}`}
            style={{
              '--n': allyZoneCards.length,
              marginLeft: allyZoneCards.length > 1 ? '2px' : '0px',
              gap: '0px',
              marginRight: allyZoneCards.length > 1 ? `${(allyZoneCards.length - 1) * 20}px` : '0px'
            } as CSSProperties}>
            {allyZoneCards.map(card => {
              const isRaven  = card.instId === ravenInstId  && !!onRavenDragStart;
              const isSherif = card.instId === sherifInstId && !!onSherifDragStart;
              return (
              <div key={card.instId} className="ally-stack-item hover:z-10 shrink-0">
                <CardComponent
                  card={card}
                  state={state}
                  inspectable
                  selected={selectedCardId === card.instId}
                  onClick={() => onCardClick(card.instId)}
                  draggable={isRaven || isSherif || !!onVillainCardDragStart}
                  onDragStart={
                    isRaven
                      ? () => onRavenDragStart!(card.instId)
                      : isSherif
                        ? () => onSherifDragStart!(card.instId)
                        : () => onVillainCardDragStart?.(card.instId)
                  }
                  onDragEnd={() => isRaven ? onRavenDragEnd?.() : isSherif ? onSherifDragEnd?.() : onVillainCardDragEnd?.()}
                />
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Action token sub-component ──────────────────────────── */
interface ActionTokenProps {
  slotType: string;
  slotValue?: number;
  covered: boolean;
  available: boolean;
  /** Ya usada este turno: apagada, sin brillo. */
  used?: boolean;
  /** Casilla tapada que Sir Hiss permite elegir: clicable y resaltada pese a estar tapada. */
  hissChoice?: boolean;
  /** Si esta casilla está tapada por un Héroe Agrandado que está FÍSICAMENTE en otra ubicación
   *  (ver prop gemela en LocationTile), la carta de ese Héroe — para la miniatura + tooltip. */
  remoteCoverageBy?: CardInst;
  onClick: () => void;
}

function ActionToken({ slotType, slotValue, covered, available, used = false, hissChoice = false, remoteCoverageBy, onClick }: ActionTokenProps) {
  const borderClass  = ACTION_BORDER[slotType] ?? 'border-primary';
  const textClass    = ACTION_TEXT_COLOR[slotType] ?? 'text-primary';
  const imgSrc       = ACTION_IMG[slotType];
  // Una casilla ofrecida por Sir Hiss se trata como utilizable, no como tapada.
  const blocked      = covered && !hissChoice;
  const label        = hissChoice
    ? `Sir Hiss: ${ACTION_LABELS[slotType] ?? slotType}`
    : remoteCoverageBy
      ? `Agrandado por ${remoteCoverageBy.name} (en otra ubicación)`
      : blocked
        ? 'Tapado por un Héroe'
        : used ? `${ACTION_LABELS[slotType] ?? slotType} · usada` : (ACTION_LABELS[slotType] ?? slotType);
  const isAvailable  = (available && !covered) || hissChoice;
  const stateClass   = blocked ? 'is-blocked' : isAvailable ? 'is-available' : used ? 'is-used' : '';
  const isGainPower  = slotType === 'GAIN_POWER';
  const remoteImgSrc = remoteCoverageBy?.imageFile
    ? assetUrl(`cards/${remoteCoverageBy.villainId}/${remoteCoverageBy.imageFile}.webp`)
    : undefined;

  return (
    /* group wrapper: hosts both the corner badge and the tooltip */
    <div className="relative group">
      <button
        disabled={blocked || !available}
        onClick={onClick}
        className={`
          action-token ${stateClass}
          action-token-size relative rounded-full border-2
          overflow-hidden
          ${blocked || !available ? 'cursor-not-allowed' : 'cursor-pointer'}
          ${hissChoice
            ? 'border-tertiary hiss-choice'
            : remoteCoverageBy
              ? 'border-tertiary ring-2 ring-tertiary/50'
              : isAvailable ? borderClass : 'border-black/40'}
        `}
      >
        {/* Image fills the entire circle */}
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={label}
            className={`absolute inset-0 w-full h-full object-cover ${blocked ? 'grayscale' : ''}`}
          />
        ) : (
          <span className={`font-stats text-xs font-bold ${textClass}`}>?</span>
        )}

        {/* GAIN_POWER: value number centered on top of the image — gold color */}
        {isGainPower && slotValue !== undefined && !used && (
          <span
            className="action-token-value absolute inset-0 flex items-center justify-center font-stats font-bold leading-none"
            style={{
              color: '#e9c349',
              textShadow: '0 0 8px rgba(0,0,0,1), 0 1px 4px rgba(0,0,0,0.9)',
            }}
          >
            {slotValue}
          </span>
        )}
      </button>

      {/* Usada: sello dorado con ✓ (fuera del botón para que no lo apague su filtro). */}
      {used && !blocked && <span className="action-token-used-mark" aria-hidden="true">✓</span>}
      {/* Tapada por un Héroe: banda roja en diagonal — se distingue de "usada" de un vistazo. */}
      {blocked && <span className="action-token-blocked-mark" aria-hidden="true" />}

      {/* Tooltip — appears above the token on hover */}
      {/* hidden (no solo opacity-0): oculto pero presente ensanchaba la página en móviles estrechos
          cuando la ficha estaba pegada al borde derecho. */}
      <div className="hidden group-hover:block absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-50 pointer-events-none">
        <div className="bg-[#120e1a]/95 backdrop-blur-sm border border-gold/40 rounded-md px-2 py-1 whitespace-nowrap shadow-[0_8px_20px_rgba(0,0,0,0.7)]">
          <span className="font-stats text-[9px] font-semibold text-[#f3e2b3] uppercase tracking-wider">
            {label}
          </span>
        </div>
        {/* Arrow */}
        <div className="w-2 h-2 bg-[#120e1a] border-b border-r border-gold/40 rotate-45 mx-auto -mt-1" />
      </div>

      {/* Corner badge for non-GAIN_POWER slots with a value (outside overflow-hidden) */}
      {!isGainPower && slotValue !== undefined && (
        <span className="action-token-badge absolute -top-1 -right-1 w-4 h-4 rounded-full bg-tertiary text-on-tertiary font-stats font-bold text-[8px] flex items-center justify-center shadow-md z-10">
          {slotValue}
        </span>
      )}

      {/* Miniatura del Héroe Agrandado remoto que tapa esta casilla (esquina opuesta al badge de
          valor, para no solaparse) — outside overflow-hidden, igual que el badge de arriba. */}
      {remoteCoverageBy && (
        <div className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full border-2 border-tertiary overflow-hidden shadow-md z-10 bg-surface-container-highest">
          {remoteImgSrc
            // Las imágenes de carta son el escaneo COMPLETO (ilustración arriba + caja de texto
            // color crema debajo, ver assets-src/cards/*/*.png) — no hay un recorte de solo-arte
            // por separado. object-position top + un zoom extra recorta la caja de texto de abajo,
            // dejando solo la ilustración visible en la insignia.
            ? <img
                src={remoteImgSrc}
                alt={remoteCoverageBy.name}
                className="w-full h-full object-cover object-top"
                style={{ transform: 'scale(1.45)', transformOrigin: 'top' }}
              />
            : <span className="w-full h-full flex items-center justify-center font-stats text-[7px] text-tertiary">A</span>}
        </div>
      )}
    </div>
  );
}
