import { useRef } from 'react';
import type { CSSProperties } from 'react';
import type { GameState, PlayerState, CardInstId } from '../core/types';
import { LocationIndicator } from './LocationIndicator';
import { getPlugin } from '../core/villains/registry';
import { assetUrl } from '../lib/assets';

const BOARD_IMAGES: Record<string, string> = {
  hook:       assetUrl('boards/hook.webp'),
  maleficent: assetUrl('boards/maleficent.webp'),
  jhon:       assetUrl('boards/jhon.webp'),
  queen:      assetUrl('boards/queen.webp'),
};
import { getCoveredSlotIndices, getAvailableSlotIndices, getHissChoiceSlotIndices } from '../core/engine/slotHelpers';
import { LocationTile } from './LocationTile';

interface Props {
  state: GameState;
  player: PlayerState;
  isActive: boolean;
  /** Aviso "contra ti": ubicación → clave que cambia en cada aviso (reinicia el pulso rojo). */
  alertLocKeys?: Record<string, number>;
  /** Turno de la IA: ubicación donde acaba de actuar → clave (reinicia el pulso dorado). */
  focusLocKeys?: Record<string, number>;
  onCardClick: (id: CardInstId) => void;
  selectedCardId: CardInstId | null;
  /** ACTIVATE phase: called with slot index when a token is clicked */
  onActionSlotClick?: (slotIdx: number) => void;
  /** MOVE phase: called with location id when a valid destination is clicked */
  onLocationClick?: (locId: string) => void;
  /** MOVE phase: which location ids are valid move targets */
  movableLocIds?: string[];
  /** ACTIVATE phase: play highlights for the selected hand card */
  playHighlights?: Record<string, { playState: 'valid' | 'cant-afford' | 'blocked'; cost: number }>;
  /** ACTIVATE phase: called when a card is dropped on this location */
  onCardDrop?: (locId: string) => void;
  /** Fate click-select: clicking a valid location plays the selected fate card */
  onFateLocationClick?: (locId: string) => void;
  /** ACTIVATE phase: drag a villain card from the board */
  onVillainCardDragStart?: (cardId: string) => void;
  onVillainCardDragEnd?: () => void;
  /** ACTIVATE phase: drag a hero card from the board */
  onHeroCardDragStart?: (cardId: string) => void;
  onHeroCardDragEnd?: () => void;
  /** MOVE phase: raven card instance id */
  ravenInstId?: string;
  onRavenDragStart?: (cardId: string) => void;
  onRavenDragEnd?: () => void;
  /** MOVE phase: sheriff card instance id (Príncipe Juan) */
  sherifInstId?: string;
  onSherifDragStart?: (cardId: string) => void;
  onSherifDragEnd?: () => void;
}

export function PlayerBoard({ state, player, isActive, alertLocKeys, focusLocKeys, onCardClick, selectedCardId, onActionSlotClick, onLocationClick, movableLocIds, playHighlights, onCardDrop, onVillainCardDragStart, onVillainCardDragEnd, onHeroCardDragStart, onHeroCardDragEnd, onFateLocationClick, ravenInstId, onRavenDragStart, onRavenDragEnd, sherifInstId, onSherifDragStart, onSherifDragEnd }: Props) {
  const plugin        = getPlugin(player.villainId);
  const scrollerRef   = useRef<HTMLDivElement>(null);
  // Ubicaciones iluminadas ahora mismo (destino válido de la carta elegida o del peón), para
  // marcarlas también en el indicador de móvil.
  const litLocIds = [
    ...Object.entries(playHighlights ?? {}).filter(([, h]) => h.playState === 'valid').map(([id]) => id),
    ...(movableLocIds ?? []),
  ];

  // Héroes Agrandados (Reina de Corazones) de este Reino, indexados por la ubicación VECINA que
  // tapan — ver `isEnlarged`/`enlargedTargetLocationId`/`enlargedTargetSlotIndex` en CardInst y
  // `getCoveredSlotIndices` (slotHelpers.ts), que ya cuenta esa casilla como tapada. Se calcula
  // una vez aquí (recorre TODO el Reino) en vez de dentro de cada LocationTile, que solo conoce
  // su propia ubicación.
  const enlargedByTargetLoc = new Map<string, { slotIndex: number; card: typeof state.allCards[string] }[]>();
  for (const ls of Object.values(player.locationStates)) {
    for (const heroId of ls.heroCardInstIds) {
      const hero = state.allCards[heroId];
      if (!hero?.isEnlarged || !hero.enlargedTargetLocationId || hero.enlargedTargetSlotIndex === undefined) continue;
      const list = enlargedByTargetLoc.get(hero.enlargedTargetLocationId) ?? [];
      list.push({ slotIndex: hero.enlargedTargetSlotIndex, card: hero });
      enlargedByTargetLoc.set(hero.enlargedTargetLocationId, list);
    }
  }

  // Sin ningún Aliado/Objeto en todo el tablero: las bandejas vacías se quedan en una franja
  // (escritorio incluido). Con alguno, las vacías mantienen su alto para que la fila no baile.
  const hasAllyCards = Object.values(player.locationStates).some(ls => ls.villainCardInstIds.length > 0);

  return (
    <article
      className={`player-board space-y-2 sm:space-y-5 ${hasAllyCards ? '' : 'no-allies'}`}
      style={{ '--villain': plugin.color } as CSSProperties}
      data-player-board={player.id}>

      {/* Sin cabecera (2026-12-29): el objetivo y su progreso salen al pasar el ratón por el
          retrato de abajo (tu villano) o por el del botón lateral (el rival). */}

      {/* ── Location grid ────────────────────────────────── */}
      {/* Retrato (vertical): 1 ubicación a la vez, a todo el ancho, con scroll-snap. Horizontal
          (landscape, incluido desktop): sin cambios, las 4 en grid como siempre — el criterio es
          la orientación real, no el ancho, para que un móvil en landscape también quede como antes. */}
      <LocationIndicator state={state} player={player} locations={plugin.locations} scrollerRef={scrollerRef} highlightedLocIds={litLocIds} />
      <div ref={scrollerRef} className="board-content overflow-x-auto landscape:overflow-x-visible snap-x snap-mandatory landscape:snap-none pb-2 scrollbar-hide">
        <div className="loc-grid flex landscape:grid landscape:grid-cols-4 gap-3 md:gap-5 landscape:min-w-160 items-start relative z-20">
          {plugin.locations.map((locDef, locIndex) => {
            const locState      = player.locationStates[locDef.id];
            const covered        = getCoveredSlotIndices(state, player.id, locDef.id);
            const isPawnHere     = player.pawnLocationId === locDef.id;
            const available      = isActive && isPawnHere
              ? getAvailableSlotIndices(state, player.id, locDef.id)
              : [];
            const hissChoices    = isActive && isPawnHere
              ? getHissChoiceSlotIndices(state, player.id, locDef.id)
              : [];
            const isMovable      = movableLocIds?.includes(locDef.id) ?? false;
            const boardImageUrl  = BOARD_IMAGES[player.villainId] ?? null;
            return (
              <div key={locDef.id} data-loc-id={locDef.id} className="w-full shrink-0 snap-center landscape:snap-align-none">
              <LocationTile
                locDef={locDef}
                locState={locState}
                state={state}
                villainColor={plugin.color}
                isCurrentPawn={isPawnHere}
                coveredSlotIndices={covered}
                availableSlotIndices={available}
                // Del jugador en turno (también la IA durante la reproducción: así se ve cada
                // acción que elige); antes solo en tu turno.
                usedSlotIndices={isPawnHere && state.players[state.currentPlayerIndex]?.id === player.id ? state.usedActionSlotIndices : undefined}
                hissChoiceSlotIndices={hissChoices}
                alertKey={alertLocKeys?.[locDef.id]}
                focusKey={focusLocKeys?.[locDef.id]}
                selectedCardId={selectedCardId}
                onCardClick={onCardClick}
                onSlotClick={onActionSlotClick}
                onLocationClick={onLocationClick ? () => onLocationClick(locDef.id) : undefined}
                isMovableTarget={isMovable}
                playHighlight={playHighlights?.[locDef.id]}
                onCardDrop={onCardDrop ? () => onCardDrop(locDef.id) : undefined}
                onVillainCardDragStart={onVillainCardDragStart}
                onVillainCardDragEnd={onVillainCardDragEnd}
                onHeroCardDragStart={onHeroCardDragStart}
                onHeroCardDragEnd={onHeroCardDragEnd}
                onFateLocationClick={onFateLocationClick ? () => onFateLocationClick(locDef.id) : undefined}
                ravenInstId={ravenInstId}
                onRavenDragStart={onRavenDragStart}
                onRavenDragEnd={onRavenDragEnd}
                sherifInstId={sherifInstId}
                onSherifDragStart={onSherifDragStart}
                onSherifDragEnd={onSherifDragEnd}
                boardImageUrl={boardImageUrl}
                locationIndex={locIndex}
                remoteEnlargedCoverage={enlargedByTargetLoc.get(locDef.id)}
              />
              </div>
            );
          })}
        </div>
      </div>
    </article>
  );
}
