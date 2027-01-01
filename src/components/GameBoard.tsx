import { useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { TurnPhase, CardType, ActionType } from '../core/types';
import type { CardInst, GameState, VillainId } from '../core/types';
import { preloadGameImages } from '../lib/preload';
import { CardDefId, EffectId } from '../core/villains/effectIds';
import { getEffectDef, getPlugin } from '../core/villains/registry';
import { PlayerBoard } from './PlayerBoard';
import { ActionPanel } from './ActionPanel';
import { TurnIndicatorModal } from './TurnIndicatorModal';
import { FateModal } from './FateModal';
import { CuervoModal } from './CuervoModal';
import { DemoslesModal } from './DemoslesModal';
import { ConditionModal } from './ConditionModal';
import { HistoryModal } from './HistoryModal';
import { HookDeckModal } from './HookDeckModal';
import { AuroraModal } from './AuroraModal';
import { JaquecaModal } from './JaquecaModal';
import { WicketPickModal } from './WicketPickModal';
import { ShrinkPickModal } from './ShrinkPickModal';
import { EnlargeTargetModal } from './EnlargeTargetModal';
import { ShrinkSlotModal } from './ShrinkSlotModal';
import { ShotRevealModal } from './ShotRevealModal';
import { VanquishModal } from './VanquishModal';
import { FloraRevealModal } from './FloraRevealModal';
import { VictoryModal } from './VictoryModal';
import { ConfirmLeaveModal } from './ConfirmLeaveModal';
import { AttachTargetModal } from './AttachTargetModal';
import { FateMoveDestModal } from './FateMoveDestModal';
import { NavVillainChip } from './NavVillainChip';
import { ObjectiveProgressToast } from './ObjectiveProgressToast';
import { BoardSwitcher } from './BoardSwitcher';
import { VillainAmbient } from './VillainAmbient';
import { FirstTimeTips } from './FirstTimeTips';
import { HowToPlayModal } from './HowToPlayModal';
import { ObjectiveTip } from './ObjectiveTip';
import { scrollToBoard } from '../lib/scrollToBoard';
import { flyCardToBoard, slideCardOnBoard, slidePawn, floatPowerDelta, dealIntoHand, pulseActivatedCard, floatHandDelta } from '../lib/cardFlight';
import { CardComponent } from './CardComponent';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { Image } from './Image';
import { assetUrl } from '../lib/assets';
import { locName } from '../core/villains/registry';
import type { PlayerState } from '../core/types';
import { StarkeyMoveModal } from './StarkeyMoveModal';
import { VillainGuideModal } from './VillainGuideModal';
import type { GuideTab } from './VillainGuideModal';
import { HandFan } from './HandFan';
import { CardFocus, FocusPrimaryButton, FocusSecondaryButton } from './CardFocus';
import { ModalStage } from './shared/ModalStage';
import { TestPage } from './TestPage';
import { useGameStore } from '../state/gameStore';
import { useActionPanelState } from './useActionPanelState';
import { canMovePawn, canPlayCard, canMoveItemAlly, canMoveHero, canPayToDiscardItem, attachedPayToDiscardItem } from '../core/engine/RuleEngine';
import { computeKingdomCostMod } from '../core/engine/stateHelpers';
import { getAvailableSlotIndices, getActionAtSlot } from '../core/engine/slotHelpers';
import { buildPlayCtx, getAttachCandidates } from '../core/ai/contextBuilder';
import { LayoutGrid, RotateCcw, ScrollText, Beaker, BookOpen, HelpCircle, Volume2, VolumeX, Music, Menu, GraduationCap } from 'lucide-react';
import { TRACKS, isMusicOn, setMusicOn, subscribeMusic, resumeMusicIfEnabled } from '../lib/music';
import { playSound, isMuted, setMuted, subscribeMuted } from '../lib/sound';
import type { SoundName } from '../lib/sound';


interface Props { state: GameState }

/** Cuánto se enseñan en el centro las cartas reveladas por un Destino de la IA. */
const FATE_REVEAL_MS = 2600;

export function GameBoard({ state }: Props) {
  // ─── Store methods ───────────────────────────────────────────────────────
  const resetGame       = useGameStore(s => s.resetGame);
  const aiReplayQueue   = useGameStore(s => s.aiReplayQueue);
  const aiReplayBase    = useGameStore(s => s.aiReplayBase);
  // Modal "¿Quién empieza?" abierto: tapa el tablero (el reparto de la mano espera a que se cierre).
  const startRevealOpen = useGameStore(s => s.startReveal !== null);
  const doFateResolve   = useGameStore(s => s.doFateResolve);
  const doActivateRaven  = useGameStore(s => s.doActivateRaven);
  const doActivateSherif = useGameStore(s => s.doActivateSherif);
  const doResolveTrampa = useGameStore(s => s.doResolveTrampa);

  // ─── UI State: Card selection & detail ────────────────────────────────────
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  // Modo Enfoque: carta abierta en grande (clic). `from` decide los botones: Jugar/Volver
  // desde la mano, Cerrar desde el tablero.
  const [focusCard, setFocusCard]           = useState<{ card: CardInst; from: 'hand' | 'board' } | null>(null);
  // Vista lateral por hover prolongado (solo ratón): no bloquea el tablero ni lleva botones.
  const [peek, setPeek]                     = useState<{ id: string; side: 'left' | 'right' } | null>(null);

  // ─── UI State: Drawers & modals ───────────────────────────────────────────
  const [historyOpen, setHistoryOpen]       = useState(false);
  // Guía de Villano / Reglas: jugador cuya guía se muestra y pestaña inicial.
  const [guide, setGuide]                   = useState<{ playerId: string; tab: GuideTab } | null>(null);
  const [floraOpen, setFloraOpen]           = useState(false);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [showTests, setShowTests]           = useState(false);
  const [showHookDeck, setShowHookDeck]     = useState(false);
  const [showTurnIndicator, setShowTurnIndicator] = useState(false);
  const [howToOpen, setHowToOpen]           = useState(false);

  // ─── Drag & Drop State ────────────────────────────────────────────────────
  const [dragCardId, setDragCardId]         = useState<string | null>(null);
  const [fateDragCardId, setFateDragCardId] = useState<string | null>(null);
  const [dragBoardCardId, setDragBoardCardId] = useState<string | null>(null);
  const [dragHeroCardId, setDragHeroCardId]   = useState<string | null>(null);
  const [dragRavenId, setDragRavenId]         = useState<string | null>(null);
  const [dragSherifId, setDragSherifId]       = useState<string | null>(null);
  const [dragAllyForTrampaId, setDragAllyForTrampaId] = useState<string | null>(null);

  // ─── Pending Actions ──────────────────────────────────────────────────────
  const [discardIds, setDiscardIds]         = useState<string[]>([]);
  const [pendingItemDrop, setPendingItemDrop] = useState<{ cardId: string; locId: string; mapaId: string; normalCost: number; forcedTargetCardInstId?: string } | null>(null);
  const [pendingAttachTarget, setPendingAttachTarget] = useState<{
    cardId: string; locId: string; reqTarget: 'ALLY' | 'HERO'; candidates: string[];
  } | null>(null);
  const [pendingStarkeyMove, setPendingStarkeyMove] = useState<{ cardId: string; locId: string } | null>(null);
  // Destino con "elige carta y luego adónde moverla" (Mome Raths): falta elegir la ubicación.
  const [pendingFateMoveDest, setPendingFateMoveDest] = useState<{ cardId: string; targetCardInstId: string } | null>(null);

  // ─── Replay & Turn tracking ───────────────────────────────────────────────
  const prevPlayerIndexRef = useRef(state.currentPlayerIndex);

  // Precarga en memoria las imágenes de los villanos en juego (una vez por partida).
  const villainKey = state.players.map(p => p.villainId).join(',');
  useEffect(() => {
    preloadGameImages(villainKey.split(',') as VillainId[]);
  }, [villainKey]);

  // Botón/gesto "atrás" del navegador (o del móvil, en PWA instalada): sin esto, al no haber
  // ningún router, simplemente abandona la app. Se añade una entrada de historial al entrar en
  // la partida para poder interceptar el "atrás" y mostrar el mismo modal de confirmación que el
  // botón de "Nueva partida" de la barra superior, en vez de perder la partida sin avisar.
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; });
  useEffect(() => {
    window.history.pushState({ villanosGame: true }, '');
    const handlePopState = () => {
      if (stateRef.current.winner) {
        resetGame();
        return;
      }
      // Repone la entrada que el navegador acaba de consumir: el abandono real solo ocurre
      // si el jugador confirma en el modal, no por el simple gesto/clic de "atrás".
      window.history.pushState({ villanosGame: true }, '');
      setShowLeaveConfirm(true);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [resetGame]);

  // Esc cancela la carta elegida para jugar (si no hay un Modo Enfoque abierto, que ya usa Esc).
  useEffect(() => {
    if (!selectedCardId || focusCard) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelectedCardId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedCardId, focusCard]);

  // Hover prolongado (450 ms) sobre cualquier carta marcada con data-inspect-id → vista lateral
  // anclada al lado contrario del puntero. Delegado en document: no hace falta cablear cada carta.
  // Solo reacciona a punteros de RATÓN (pointerType), así que en táctil no hace nada; no se mira
  // si el dispositivo "es táctil" al cargar, que dejaba la vista apagada al pasar del modo móvil
  // de las DevTools a escritorio sin recargar.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let currentId: string | null = null;
    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const id = (e.target as Element | null)?.closest?.('[data-inspect-id]')?.getAttribute('data-inspect-id') ?? null;
      if (id === currentId) return;
      currentId = id;
      clearTimeout(timer);
      if (!id) { setPeek(null); return; }
      const x = e.clientX;
      timer = setTimeout(() => setPeek({ id, side: x > window.innerWidth / 2 ? 'left' : 'right' }), 450);
    };
    // Empezar a arrastrar o hacer clic cancela la vista lateral.
    const onDown = () => { clearTimeout(timer); currentId = null; setPeek(null); };
    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerdown', onDown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerdown', onDown);
    };
  }, []);

  // ── AI replay ────────────────────────────────────────────────────────────
  const [replayIndex, setReplayIndex]       = useState(-1);
  const replayRef = useRef(aiReplayQueue);
  const aiTurnStartRef = useRef(false);
  // Mientras el modal "Turno de..." sigue abierto, el índice ya apunta al primer paso (para
  // que el modal siga mostrando al jugador correcto — `state` ya refleja el turno de la IA
  // COMPLETO en cuanto responde el worker, así que sin esto `displayedState` saltaba directo
  // al estado post-turno y el modal mostraba al rival equivocado). Lo que se retiene es solo
  // el AVANCE automático cada 750ms: no arranca hasta cerrar el modal (ver
  // handleCloseTurnIndicator), para que el turno de la IA visiblemente empiece tras Aceptar.
  const [replayHeld, setReplayHeld]         = useState(false);
  // Nº de animaciones de carta en curso (vuelos, Efecto ardiendo): la reproducción las espera.
  const cardAnimRef = useRef(0);
  // Retiene la reproducción mientras dura una animación. Devuelve la función que la libera: es
  // idempotente y se llama sola a los `maxMs` por si la animación nunca termina (pestaña oculta,
  // capa sustituida por otra antes de acabar…). Bug 2026-12-15: dos cartas ardiendo seguidas
  // (Wendy derrotada y Malicia sobre los Guardias) sustituían la capa de brasas; el contador subía
  // dos veces y bajaba una, y la reproducción de la IA se quedaba parada para siempre.
  const holdReplay = (maxMs = 4000) => {
    let done = false;
    cardAnimRef.current += 1;
    const release = () => {
      if (done) return;
      done = true;
      cardAnimRef.current = Math.max(0, cardAnimRef.current - 1);
    };
    setTimeout(release, maxMs);
    return release;
  };
  const vanishReleaseRef = useRef<(() => void) | null>(null);
  const burnReleaseRef = useRef<(() => void) | null>(null);
  const guideOpen = guide !== null;
  // Sonido de libro al abrir/cerrar la Guía o las Reglas (se abran desde donde se abran).
  const prevGuideOpenRef = useRef(guideOpen);
  useEffect(() => {
    if (prevGuideOpenRef.current === guideOpen) return;
    prevGuideOpenRef.current = guideOpen;
    playSound(guideOpen ? 'bookOpen' : 'bookClose');
  }, [guideOpen]);

  // Reinicia el índice de replay cuando llega una nueva cola de jugadas de la IA. Se ajusta
  // durante el render (en vez de en un useEffect) para evitar un commit intermedio con el
  // índice viejo. Los refs no se tocan aquí — solo está permitido fuera del render (abajo).
  const [prevAiReplayQueue, setPrevAiReplayQueue] = useState(aiReplayQueue);
  if (prevAiReplayQueue !== aiReplayQueue) {
    setPrevAiReplayQueue(aiReplayQueue);
    setReplayHeld(aiReplayQueue.length > 0 && showTurnIndicator);
    setReplayIndex(aiReplayQueue.length === 0 ? -1 : 0);
  }

  useEffect(() => {
    replayRef.current = aiReplayQueue;
    // Nuevo turno de la IA: su primer paso visible lleva la pantalla a su tablero (ver "Seguir el
    // turno de la IA"), aunque estuvieras mirando otro sitio (p. ej. tras jugarle un Destino).
    if (aiReplayQueue.length > 0) aiTurnStartRef.current = true;
  }, [aiReplayQueue]);

  // Auto-abrir cajón y limpiar selección al activar/desactivar modo descarte
  const isReplaying    = replayIndex >= 0 && replayIndex < aiReplayQueue.length;
  // Con el modal "Turno de…" abierto se muestra el tablero tal como estaba ANTES del turno de la
  // IA (2026-12-17: antes ya se veía su primer paso — mover el peón, Poder… — detrás del modal).
  const displayedState = isReplaying
    ? (replayHeld && replayIndex === 0 && aiReplayBase ? aiReplayBase : aiReplayQueue[replayIndex])
    : state;

  useEffect(() => {
    if (replayIndex < 0 || replayIndex >= replayRef.current.length) return;
    if (replayHeld) return; // esperando a que se cierre el modal de turno
    if (guideOpen) return;  // pausado mientras se consulta la Guía/Reglas, para no perderse jugadas
    // Mientras una carta vuela o arde en el centro (Destino de la IA, Efectos), se espera a que
    // termine antes de pasar a la jugada siguiente: si no, se solapaban.
    let id: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (cardAnimRef.current > 0) { id = setTimeout(tick, 150); return; }
      setReplayIndex(i => i + 1);
    };
    id = setTimeout(tick, 750);
    return () => clearTimeout(id);
  }, [replayIndex, replayHeld, guideOpen]);

  // Al terminar de reproducirse el turno de la IA, vuelve solo a tu tablero (si te toca a ti y la
  // partida sigue). El primer paso de la IA ya llevaba la pantalla a su tablero.
  const wasReplayingRef = useRef(false);
  const humanToReturnId = !state.winner && state.players[state.currentPlayerIndex] && !state.players[state.currentPlayerIndex].isAI
    ? state.players[state.currentPlayerIndex].id : null;
  useEffect(() => {
    const was = wasReplayingRef.current;
    wasReplayingRef.current = isReplaying;
    if (!was || isReplaying || !humanToReturnId) return;
    const t = window.setTimeout(() => scrollToBoard(humanToReturnId), 500);
    return () => window.clearTimeout(t);
  }, [isReplaying, humanToReturnId]);

  // Destino: al elegir carta se baja al tablero del rival (FateModal). Al resolverse, se vuelve
  // solo al tablero de quien lo hizo, si es una persona.
  const hadPendingFateRef = useRef(false);
  const currentPlayerState = state.players[state.currentPlayerIndex];
  const humanTurnId = currentPlayerState && !currentPlayerState.isAI ? currentPlayerState.id : null;
  useEffect(() => {
    const had = hadPendingFateRef.current;
    hadPendingFateRef.current = !!state.pendingFate;
    if (!had || state.pendingFate || state.winner || !humanTurnId) return;
    // Tras la carta que vuela/arde en el tablero del rival.
    const t = window.setTimeout(() => scrollToBoard(humanTurnId), 1100);
    return () => window.clearTimeout(t);
  }, [state.pendingFate, state.winner, humanTurnId]);

  // Cierra el modal "Turno de..." y libera el avance automático si estaba retenido.
  const handleCloseTurnIndicator = () => {
    setShowTurnIndicator(false);
    setReplayHeld(false);
  };

  // Muestra el modal de turno cuando cambia el turno actual (solo en modo 2 jugadores).
  // Si la partida ya está ganada al empezar el turno (Maléfica o Juan ganan al EMPEZAR su turno)
  // no se anuncia el turno: va directa la pantalla de victoria. Si la IA gana A MITAD de su turno
  // sí hay jugada que reproducir (cola no vacía) y el aviso se mantiene.
  const wonAtTurnStart = !!state.winner && aiReplayQueue.length === 0;
  useLayoutEffect(() => {
    if (state.currentPlayerIndex !== prevPlayerIndexRef.current && state.players.length === 2 && !isReplaying && !wonAtTurnStart) {
      setShowTurnIndicator(true);
    }
    prevPlayerIndexRef.current = state.currentPlayerIndex;
  }, [state.currentPlayerIndex, state.players.length, isReplaying, wonAtTurnStart]);

  // ── Aviso "contra ti": algo cambió en un Reino durante el turno de OTRO jugador ──
  // (Héroe/Objeto de Destino jugado contra ti, Robar a los Ricos, Agrandar…). Se compara el estado
  // mostrado con el anterior — así funciona igual en vivo (1v1) y paso a paso en la reproducción
  // de la IA. La ubicación tocada pulsa en rojo y una pastilla resume la jugada unos segundos.
  const prevDisplayedRef = useRef(displayedState);
  const [kingdomAlert, setKingdomAlert] = useState<{ key: number; actor: string; victim: string; victimId: string; lines: string[]; locIds: string[] } | null>(null);
  const [alertLocKeys, setAlertLocKeys] = useState<Record<string, number>>({});
  // Cartas vencidas: se desvanecen en brasas EN SU SITIO del tablero (copias fijas sobre su
  // último rectángulo), en lugar de dentro del modal de Vencer.
  // `rejected`: Héroe de Destino que no podía jugarse donde se soltó (Selva sin Fuerza 4+, Fuego
  // Verde): no llegó a estar en el tablero, así que la copia aparece en la ubicación y arde allí.
  const [vanishing, setVanishing] = useState<{ key: number; items: { card: CardInst; rect: DOMRect; rejected?: boolean }[] } | null>(null);
  // Efecto de Destino recién jugado (no se queda en el tablero): se muestra en el centro y arde.
  const [burnCard, setBurnCard] = useState<{ key: number; card: CardInst } | null>(null);
  // Destino de la IA: primero se enseñan en el centro las cartas que salieron (la descartada arde,
  // la elegida brilla); después la elegida vuela a su sitio (o arde, si es un Efecto).
  const [fateReveal, setFateReveal] = useState<{ key: number; title: string; cards: CardInst[]; chosenId: string | null } | null>(null);
  // Paso de la reproducción con revelado de Destino: el Efecto que arde en el centro espera a que
  // termine el revelado (se decide en el efecto de diseño, que corre antes).
  const fateRevealStepRef = useRef<GameState | null>(null);
  // Silencio (persistente, compartido con lib/sound): para el botón de la barra.
  const muted = useSyncExternalStore(subscribeMuted, isMuted, () => false);
  const musicOn = useSyncExternalStore(subscribeMusic, isMusicOn, () => false);
  // Si el jugador dejó la música activada, vuelve a sonar al empezar la partida (el clic en
  // "Comenzar partida" justo antes cuenta como gesto del usuario para el navegador).
  useEffect(() => { resumeMusicIfEnabled(); }, []);
  // Menú de herramientas de la barra en móvil: se cierra al tocar fuera o con Esc.
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: PointerEvent) => { if (!toolsMenuRef.current?.contains(e.target as Node)) setToolsOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setToolsOpen(false); };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, [toolsOpen]);
  // Seguir el turno de la IA: ubicación donde acaba de actuar (pulso dorado) — ver abajo.
  const [focusLocKeys, setFocusLocKeys] = useState<Record<string, number>>({});
  useEffect(() => {
    const prev = prevDisplayedRef.current;
    prevDisplayedRef.current = displayedState;
    if (prev === displayedState) return;
    // Otra partida (jugadores distintos): nada que comparar.
    if (prev.players.length !== displayedState.players.length || prev.players.some((p, i) => p.id !== displayedState.players[i].id)) return;
    const actor = displayedState.players[displayedState.currentPlayerIndex];

    // ── Sonido: UNO por paso (el más importante), deducido de lo que acaba de pasar ──
    {
      const lines = displayedState.log.slice(prev.log.length);
      const has = (re: RegExp) => lines.some(l => re.test(l));
      const conditionNames = [...new Set(Object.values(displayedState.allCards)
        .filter(c => c.cardType === CardType.CONDITION).map(c => c.name))];
      // Carta de Destino colocada (Héroe/Objeto en un Reino, o Efecto jugado), por quien sea.
      const fatePlaced = lines.some(l => / jugad[oa] en el Reino de /.test(l) || / jugad[oa] contra /.test(l));
      const powerUp   = displayedState.players.some(p => p.power > (prev.players.find(q => q.id === p.id)?.power ?? p.power));
      const powerDown = displayedState.players.some(p => p.power < (prev.players.find(q => q.id === p.id)?.power ?? p.power));
      const humanTurnStarts = !actor.isAI && lines.some(l => l === `--- Turno de ${actor.name} ---`);
      const sound: SoundName | null =
          displayedState.winner && !prev.winner
            // Gana la IA → derrota; gana una persona → victoria.
            ? (displayedState.players.find(p => p.id === displayedState.winner)?.isAI ? 'defeat' : 'victory')
        : has(/ derrota a | vence a | no puede jugarse en | derrotad[oa](\/a)?[ .]/) ? 'vanquish'
        : has(/ha sido desbloquead/)                ? 'unlock'
        : lines.some(l => conditionNames.some(n => l.endsWith(` juega ${n}.`))) ? 'condition'
        : fatePlaced                                ? 'fatePlace'
        : has(/^Mazo de Destino barajado\./)        ? 'shuffle'
        : has(/ usa Destino contra /)               ? 'fate'
        : has(/^Menguar aplicado a |^Agrandar: .+ también tapa |^Agrandar revierte |^Furia: \d+ Héroe/) ? 'shrink'
        : has(/ se convierte en Postigo\.| vuelve a ser Soldado Naipe\./) ? 'wicket'
        : has(/ juega .+ en /)                      ? 'play'
        : has(/ activa /)                           ? 'activate'
        : has(/ movid[oa]| vuela a |^El Sheriff se mueve a |^El Cuervo se mueve a |Starkey mueve a /) ? 'move'
        : lines.some(l => l.startsWith(`${actor.name} se mueve a `)) ? 'pawn'
        : humanTurnStarts                           ? 'turn'
        : has(/ descarta \d+ carta/)               ? 'discard'
        : has(/ roba [1-9]\d* carta/)              ? 'draw'
        : powerUp                                   ? 'coin'
        : powerDown                                 ? 'pay'
        : null;
      if (sound) playSound(sound);
    }

    // ── Efecto de Destino jugado, u Objeto sin Héroe al que unirse: al centro y arde ──
    {
      const lines = displayedState.log.slice(prev.log.length);
      for (const p of displayedState.players) {
        const before = new Set(prev.players.find(q => q.id === p.id)?.fateDiscardInstIds ?? []);
        const playedEffect = p.fateDiscardInstIds
          .map(id => displayedState.allCards[id])
          .find(c => c && !before.has(c.instId)
            && (c.cardType === CardType.EFFECT || c.cardType === CardType.ITEM)
            && lines.some(l => l.startsWith(`${c.name} jugado contra `)));
        // Efecto propio de la IA (de su mazo de Villano): no se queda en el tablero y va directo a
        // su descarte, así que sin esto no se veía qué había jugado. Las tuyas ya las ves salir.
        const ownEffect = p.id === actor.id && actor.isAI
          ? p.villainDiscardInstIds
            .map(id => displayedState.allCards[id])
            .find(c => c && !(prev.players.find(q => q.id === p.id)?.villainDiscardInstIds ?? []).includes(c.instId)
              && c.cardType === CardType.EFFECT
              && lines.some(l => l.startsWith(`${p.name} juega ${c.name} en `)))
          : undefined;
        const shown = playedEffect ?? ownEffect;
        if (shown) {
          burnReleaseRef.current?.(); // la capa anterior se sustituye: ya no avisará al acabar
          if (fateRevealStepRef.current === displayedState) {
            // Tras el revelado del Destino de la IA (ver FATE_REVEAL_MS).
            burnReleaseRef.current = holdReplay(FATE_REVEAL_MS + 4000);
            setTimeout(() => setBurnCard(b => ({ key: (b?.key ?? 0) + 1, card: shown })), FATE_REVEAL_MS);
          } else {
            burnReleaseRef.current = holdReplay();
            setBurnCard(b => ({ key: (b?.key ?? 0) + 1, card: shown }));
          }
          break;
        }
      }
    }

    // ── Seguir el turno de la IA ──
    // Cada paso de su turno (reproducción paso a paso) lleva la pantalla a la ubicación donde ha
    // actuado: primero lo que te hace a ti; si no, lo que hace en su propio Reino (mover el peón,
    // jugar o mover cartas…). `block: 'nearest'`: solo desplaza si esa ubicación no está ya a la
    // vista, así que en escritorio casi nunca mueve la pantalla y en móvil la sigue.
    if (actor.isAI) {
      let target: { playerId: string; locId: string } | null = null;
      for (const owner of displayedState.players) {
        if (owner.id === actor.id) continue;
        const before = prev.players.find(p => p.id === owner.id)!;
        const hit = Object.keys(owner.locationStates)
          .find(l => fullLocSignature(prev, before, l) !== fullLocSignature(displayedState, owner, l));
        if (hit) { target = { playerId: owner.id, locId: hit }; break; }
      }
      if (!target) {
        const before = prev.players.find(p => p.id === actor.id)!;
        const own = Object.keys(actor.locationStates)
          .filter(l => fullLocSignature(prev, before, l) !== fullLocSignature(displayedState, actor, l));
        // El peón al moverse cambia DOS ubicaciones: la importante es a la que llega.
        const hit = own.includes(actor.pawnLocationId) ? actor.pawnLocationId : own[0];
        if (hit) {
          target = { playerId: actor.id, locId: hit };
          setFocusLocKeys(keys => ({ [hit]: (keys[hit] ?? 0) + 1 }));
        }
      }
      // Primer paso de su turno: centrar SU tablero (con 'nearest' apenas se movía si asomaba un
      // trozo, y te quedabas mirando el tuyo). Si ese paso no cambió nada, a su peón.
      const turnStart = aiTurnStartRef.current;
      aiTurnStartRef.current = false;
      if (turnStart && !target) target = { playerId: actor.id, locId: actor.pawnLocationId };
      if (target) {
        document.querySelector(`[data-player-board="${target.playerId}"] [data-loc-id="${target.locId}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: turnStart ? 'center' : 'nearest', inline: 'center' });
      }
    }

    const changed: { victim: PlayerState; locIds: string[] }[] = [];
    for (const owner of displayedState.players) {
      if (owner.id === actor.id) continue;
      const before = prev.players.find(p => p.id === owner.id)!;
      const locIds = Object.keys(owner.locationStates)
        .filter(locId => kingdomLocSignature(prev, before, locId) !== kingdomLocSignature(displayedState, owner, locId));
      if (locIds.length > 0) changed.push({ victim: owner, locIds });
    }
    if (changed.length === 0) return;
    const { victim, locIds } = changed[0];
    const lines = displayedState.log.slice(prev.log.length).filter(l => !l.startsWith('---'));
    const humans = displayedState.players.filter(p => !p.isAI).length;
    setKingdomAlert(a => ({
      key: (a?.key ?? 0) + 1,
      actor: getPlugin(actor.villainId).name,
      victim: !victim.isAI && humans === 1 ? 'ti' : victim.name,
      victimId: victim.id,
      lines: lines.length > 0 ? lines.slice(-2) : [`Algo ha cambiado en el Reino de ${victim.name}.`],
      locIds,
    }));
    setAlertLocKeys(keys => Object.fromEntries(locIds.map(id => [id, (keys[id] ?? 0) + 1])));
  }, [displayedState]);
  // Lleva la pantalla a una ubicación concreta de un tablero (vertical y, en móvil, horizontal).
  const scrollToLocation = (playerId: string, locId: string) => {
    document.querySelector(`[data-player-board="${playerId}"] [data-loc-id="${locId}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  };

  // La pastilla se va sola a los 6 s (cada aviso nuevo reinicia la cuenta).
  useEffect(() => {
    if (!kingdomAlert) return;
    const t = setTimeout(() => setKingdomAlert(null), 6000);
    return () => clearTimeout(t);
  }, [kingdomAlert]);

  // Descripción de la acción actual (último entry nuevo del log)
  const replayLabel = isReplaying
    ? aiReplayQueue[replayIndex].log[aiReplayQueue[replayIndex].log.length - 1] ?? ''
    : '';

  const currentPlayer = displayedState.players[displayedState.currentPlayerIndex];

  // Single shared action state — used by both tokens (LocationTile) and ActionPanel
  const ap = useActionPanelState(displayedState, currentPlayer.id);

  // Al entrar o salir del modo Descartar se vacía la selección. Ajustado durante el render
  // (mismo motivo que el replay arriba) en vez de en un useEffect.
  const [prevPendingAction, setPrevPendingAction] = useState(ap.pendingAction);
  if (prevPendingAction !== ap.pendingAction) {
    setPrevPendingAction(ap.pendingAction);
    setDiscardIds([]);
  }

  // La carta elegida para jugar solo tiene sentido dentro de la fase de Acciones del turno en
  // que se eligió. Antes solo se limpiaba al jugarla: si el turno terminaba sin poder colocarla
  // (sin Poder o sin acción Jugar Carta), seguía marcada en los turnos siguientes.
  const selectionScope = `${state.roundNumber}-${state.currentPlayerIndex}-${state.turnPhase}`;
  const [prevSelectionScope, setPrevSelectionScope] = useState(selectionScope);
  if (prevSelectionScope !== selectionScope) {
    setPrevSelectionScope(selectionScope);
    setSelectedCardId(null);
  }

  const phaseLabels: Record<TurnPhase, string> = {
    [TurnPhase.MOVE]:     'MOVER',
    [TurnPhase.ACTIVATE]: 'ACCIONES',
    [TurnPhase.DRAW]:     'ROBAR',
  };

  const phaseOrder: TurnPhase[] = [TurnPhase.MOVE, TurnPhase.ACTIVATE, TurnPhase.DRAW];

  const handCards = currentPlayer.handInstIds
    .map(id => displayedState.allCards[id])
    .filter(Boolean);

  // ── Mano plegable (solo táctil o pantalla de móvil; con ratón en escritorio, siempre desplegada) ──
  // Reactivo (no un valor fijado al cargar): así también responde al girar o redimensionar, y al
  // activar/desactivar el modo dispositivo de las DevTools sin recargar.
  const handCanCollapse = useMediaQuery('(pointer: coarse), (max-width: 639px)');
  // Táctil: sin arrastre desde la mano (un toque abre el Modo Enfoque y "Jugar" selecciona).
  const isCoarsePointer = useMediaQuery('(pointer: coarse)');
  // Mismo criterio de "modo móvil" para el panel de destinos con botones: en escritorio se juega
  // como siempre, eligiendo o arrastrando la carta hasta la ubicación iluminada.
  const isMobileLayout = handCanCollapse;
  // Plegada por defecto en la fase Mover (no se juegan cartas); desplegada en Acciones. El jugador
  // puede alternarla con el asa, y su elección dura hasta el siguiente cambio de fase/turno.
  // Siempre desplegada mientras haya una carta elegida, arrastre o modo Descartar.
  const handScope = `${displayedState.roundNumber}-${displayedState.currentPlayerIndex}-${displayedState.turnPhase}`;
  const [handPref, setHandPref] = useState<{ scope: string; collapsed: boolean } | null>(null);
  const handForcedOpen = !!selectedCardId || !!dragCardId || ap.pendingAction === ActionType.DISCARD;
  const handCollapsed = handCanCollapse && !handForcedOpen && (handPref?.scope === handScope
    ? handPref.collapsed
    : displayedState.turnPhase === TurnPhase.MOVE);
  const toggleHand = () => setHandPref({ scope: handScope, collapsed: !handCollapsed });
  // Escritorio (ratón): la mano descansa baja — solo asoma la franja de arriba, para no tapar la
  // fila de Aliados y Objetos de tu tablero — y sube entera al pasar el ratón (CSS :hover). Entera
  // siempre con una carta elegida/arrastrada, en modo Descartar o con un panel del turno abierto.
  // (2026-12-18, elegido por el usuario entre varias opciones.)
  // Botón pulsado sobre la mano: se queda arriba hasta soltar (si no, entre pulsar y que empiece
  // el arrastre podía perder el :hover, bajar y dejar la carta sin agarrar).
  const [handPressed, setHandPressed] = useState(false);
  useEffect(() => {
    if (!handPressed) return;
    const release = () => setHandPressed(false);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => { window.removeEventListener('pointerup', release); window.removeEventListener('pointercancel', release); };
  }, [handPressed]);
  const handResting = !handCanCollapse && !handForcedOpen && !ap.pendingAction && !handPressed;

  const handRevealed = Object.values(currentPlayer.locationStates).some(ls =>
    ls.heroCardInstIds.some(id => displayedState.allCards[id]?.defId === CardDefId.MAL_FLORA),
  );

  // Flora en el tablero: busca en TODOS los jugadores quién tiene Flora como héroe atacante
  const floraVictim = displayedState.players.find(p =>
    Object.values(p.locationStates).some(ls =>
      ls.heroCardInstIds.some(id => displayedState.allCards[id]?.defId === CardDefId.MAL_FLORA),
    ),
  ) ?? null;

  const isHumanTurn = !displayedState.winner && !currentPlayer.isAI && !isReplaying;

  // ── Animación al jugar una carta elegida: mano → centro de la pantalla → su ubicación ──
  // Tras cada render se apunta dónde está cada carta de la mano. Si una carta que estaba ELEGIDA
  // (tocar/clic, no arrastre: arrastrando ya la lleva el jugador) sale de la mano y aparece en el
  // tablero, una COPIA flotante (fija, sobre todo) hace el viaje: sale de la mano, se acerca al
  // centro en grande, se detiene un instante y vuela a su sitio. La carta real queda oculta hasta
  // que aterriza. Se anima una copia y no la carta real porque esta vive dentro del carrusel de
  // ubicaciones (overflow), que la recortaba durante casi todo el recorrido en móvil.
  const handRectsRef = useRef<Map<string, DOMRect>>(new Map());
  const prevHandRef  = useRef<string[]>([]);
  const prevSelRef   = useRef<string | null>(null);
  // Cartas de Destino (Héroes, Objetos) en los tableros + de dónde podrían salir volando: la
  // miniatura de la pastilla de Destino (`data-fly-source`) cuando las juegas tú.
  const prevBoardRef      = useRef<Map<string, string> | null>(null);   // carta → ubicación
  const boardRectsRef     = useRef<Map<string, DOMRect>>(new Map());     // carta → rectángulo
  const prevLogLenRef     = useRef(0);
  const flySourceRectsRef = useRef<Map<string, DOMRect>>(new Map());
  // Peón y Poder de cada jugador en el render anterior (para animar el cambio).
  const knownHandRef  = useRef<Map<string, Set<string>>>(new Map()); // jugador → su mano la última vez que se vio
  const prevPawnRef   = useRef<Map<string, string>>(new Map());   // jugador → ubicación del peón
  const prevPowerRef  = useRef<Map<string, number>>(new Map());   // jugador → Poder
  useLayoutEffect(() => {
    // ── Qué ha cambiado en los tableros desde el render anterior ──
    //   · Carta de Destino nueva: B) la juegas tú → sale de la miniatura de la pastilla de Destino;
    //     C) la juega la IA → aparece en el centro. En ambos casos pasa por el centro y vuela.
    //   · Turno de la IA: carta de su mano jugada → aparece en el centro y vuela a su sitio;
    //     carta movida (Aliado, Objeto, Héroe) → se desliza de una ubicación a otra.
    //   · Vencer (de quien sea): las cartas que salen del tablero se desvanecen en su sitio.
    const board = new Map<string, string>();
    for (const p of displayedState.players) {
      for (const [locId, ls] of Object.entries(p.locationStates)) {
        for (const id of [...ls.heroCardInstIds, ...ls.villainCardInstIds]) board.set(id, locId);
      }
    }
    const prevBoard = prevBoardRef.current;
    const prevRects = boardRectsRef.current;
    // Historial más corto que antes = otra partida (no la continuación de esta): no animar nada,
    // o los Héroes de la partida anterior "desaparecerían" del tablero y arderían todos a la vez.
    const sameGame = displayedState.log.length >= prevLogLenRef.current;
    if (prevBoard && sameGame) {
      const actor = displayedState.players[displayedState.currentPlayerIndex];
      const startAnim = () => holdReplay();
      const elOf = (id: string) => document.querySelector<HTMLElement>(`[data-player-board] [data-inspect-id="${id}"]`);
      const added = [...board.keys()].filter(id => !prevBoard.has(id));

      // ── Peón: se desliza de la ubicación anterior a la nueva (antes saltaba de golpe) ──
      // ── Poder: "+N"/"−N" flotando sobre la ubicación del peón de ese jugador ──
      // (2026-12-17, petición del usuario: el Poder de la IA solo se veía en el texto de la barra.)
      for (const p of displayedState.players) {
        const wasAt = prevPawnRef.current.get(p.id);
        if (wasAt && wasAt !== p.pawnLocationId) {
          const el = document.querySelector<HTMLElement>(`[data-player-board="${p.id}"] [data-pawn]`);
          const fromTile = document.querySelector<HTMLElement>(`[data-player-board="${p.id}"] [data-loc-id="${wasAt}"]`);
          if (el && fromTile) { const end = startAnim(); if (!slidePawn(el, fromTile, end)) end(); }
        }
        const powerBefore = prevPowerRef.current.get(p.id);
        if (powerBefore !== undefined && powerBefore !== p.power) {
          const tile = document.querySelector<HTMLElement>(`[data-player-board="${p.id}"] [data-loc-id="${p.pawnLocationId}"]`);
          if (tile) floatPowerDelta(tile, p.power - powerBefore);
        }
      }

      // ── La IA activa una carta en juego / roba o descarta (su mano no se ve) ──
      {
        const actor = displayedState.players[displayedState.currentPlayerIndex];
        const lines = displayedState.log.slice(prevLogLenRef.current);
        if (actor.isAI) {
          for (const line of lines) {
            if (!line.startsWith(`${actor.name} activa `)) continue;
            const name = line.slice(`${actor.name} activa `.length).replace(/\.$/, '');
            const id = Object.values(actor.locationStates).flatMap(ls => ls.villainCardInstIds)
              .find(cid => displayedState.allCards[cid]?.name === name);
            const el = id && document.querySelector<HTMLElement>(`[data-player-board="${actor.id}"] [data-inspect-id="${id}"]`);
            if (el) { const end = startAnim(); if (!pulseActivatedCard(el, end)) end(); }
          }
        }
        // Por nombre de cada jugador de la IA (no del jugador en turno): al robar, el turno ya ha
        // pasado al siguiente en ese mismo paso.
        for (const p of displayedState.players) {
          if (!p.isAI) continue;
          const tile = document.querySelector<HTMLElement>(`[data-player-board="${p.id}"] [data-loc-id="${p.pawnLocationId}"]`);
          for (const line of lines) {
            if (!tile || !line.startsWith(`${p.name} `)) continue;
            const rest = line.slice(p.name.length + 1);
            let m = /^roba (\d+) carta/.exec(rest);
            if (m && +m[1] > 0) floatHandDelta(tile, `+${m[1]} carta${m[1] === '1' ? '' : 's'}`, 'draw');
            m = /^descarta (\d+) carta/.exec(rest);
            if (m && +m[1] > 0) floatHandDelta(tile, `−${m[1]} descartada${m[1] === '1' ? '' : 's'}`, 'discard');
          }
        }
        // Barajar (de cualquiera): el mazo de Villano al quedarse vacío, o el de Destino al no
        // quedar cartas para revelar — este, sobre el tablero de quien recibe el Destino.
        for (const p of displayedState.players) {
          const tile = document.querySelector<HTMLElement>(`[data-player-board="${p.id}"] [data-loc-id="${p.pawnLocationId}"]`);
          if (!tile) continue;
          if (lines.includes(`${p.name} baraja su pila de descartes.`)) floatHandDelta(tile, 'Mazo barajado', 'shuffle');
          if (lines.includes('Mazo de Destino barajado.')
              && lines.some(l => / usa Destino contra /.test(l) && l.endsWith(` contra ${p.name}.`))) {
            floatHandDelta(tile, 'Destino barajado', 'shuffle');
          }
        }
      }

      const newFate = added.find(id => displayedState.allCards[id]?.deck === 'FATE');
      const newVillain = actor.isAI ? added.find(id => displayedState.allCards[id]?.deck !== 'FATE') : undefined;
      const arriving = newFate ?? newVillain;

      // ── Destino de la IA: antes de nada, las cartas que salieron ──
      // Reveladas = las que acaban de entrar en el descarte de Destino del rival + la elegida (la
      // nueva en su tablero, o el Efecto "jugado contra"). Se ven juntas en el centro; la
      // descartada arde y la elegida brilla; luego sigue lo de siempre (vuela / arde).
      let revealDelay = 0;
      const stepLines = displayedState.log.slice(prevLogLenRef.current);
      const fateLine = actor.isAI ? stepLines.find(l => l.startsWith(`${actor.name} usa Destino contra `)) : undefined;
      const victim = fateLine ? displayedState.players.find(p => fateLine === `${actor.name} usa Destino contra ${p.name}.`) : undefined;
      const victimBefore = victim && prevDisplayedRef.current.players.find(p => p.id === victim.id);
      if (victim && victimBefore) {
        const newDiscards = victim.fateDiscardInstIds.filter(id => !victimBefore.fateDiscardInstIds.includes(id));
        const chosenId = (newFate && displayedState.allCards[newFate]?.ownerId === victim.id ? newFate : undefined)
          ?? newDiscards.find(id => stepLines.some(l => l.startsWith(`${displayedState.allCards[id]?.name} jugado contra `)))
          ?? null;
        const cards = [...(chosenId ? [chosenId] : []), ...newDiscards.filter(id => id !== chosenId)]
          .map(id => displayedState.allCards[id]).filter(Boolean);
        if (cards.length > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          revealDelay = FATE_REVEAL_MS;
          fateRevealStepRef.current = displayedState;
          const end = startAnim();
          setTimeout(end, FATE_REVEAL_MS);
          const humans = displayedState.players.filter(p => !p.isAI).length;
          const title = `Destino de ${getPlugin(actor.villainId).name} contra ${!victim.isAI && humans === 1 ? 'ti' : victim.name}`;
          requestAnimationFrame(() => setFateReveal(f => ({ key: (f?.key ?? 0) + 1, title, cards, chosenId })));
        }
      }

      if (arriving) {
        const from = flySourceRectsRef.current.get(arriving) ?? null;
        if (from || actor.isAI) {
          const el = elOf(arriving);
          if (el && revealDelay > 0) {
            // Oculta en su sitio hasta que acabe el revelado; luego aparece en el centro y vuela.
            el.style.visibility = 'hidden';
            const end = startAnim();
            setTimeout(() => { el.style.visibility = ''; if (!flyCardToBoard(el, null, end)) end(); }, revealDelay);
          } else if (el) { const end = startAnim(); if (!flyCardToBoard(el, from, end)) end(); }
        }
      }

      if (actor.isAI) {
        for (const [id, loc] of board) {
          const before = prevBoard.get(id);
          const from = prevRects.get(id);
          if (!before || before === loc || !from) continue;
          const el = elOf(id);
          if (el) { const end = startAnim(); if (!slideCardOnBoard(el, from, end)) end(); }
        }
      }

      const newLines = displayedState.log.slice(prevLogLenRef.current);
      const items: { card: CardInst; rect: DOMRect; rejected?: boolean }[] = [];
      // Toda carta que sale del tablero arde en su sitio. Una carta solo sale del tablero al ser
      // derrotada o descartada (al moverse sigue en él): Vencer, Héroes eliminados por efecto
      // (Malicia, ¡Que le corten la cabeza!, Intimidación…), Maldiciones y Aliados que quitan los
      // Héroes de Destino (Fauna, Príncipe Felipe, Una vez en sueños), la Selva al jugarse un Héroe
      // allí, el Fuego Verde al llegar Maléfica… Antes muchas de estas solo desaparecían.
      items.push(...[...prevBoard.keys()]
        .filter(id => !board.has(id) && prevRects.has(id) && displayedState.allCards[id])
        .map(id => ({ card: displayedState.allCards[id], rect: prevRects.get(id)! })));
      // Héroe de Destino soltado donde no podía jugarse ("X no puede jugarse en <ubicación>: …"):
      // el motor lo descarta sin llegar a ponerlo. Sin esto la carta simplemente desaparecía y
      // parecía un fallo; ahora se ve llegar a esa ubicación y arder, con el motivo en el registro.
      for (const line of newLines) {
        const m = /^(.+) no puede jugarse en (.+?): /.exec(line);
        if (!m) continue;
        for (const owner of displayedState.players) {
          // La última carta con ese nombre en su descarte de Destino es la que se acaba de descartar.
          const hero = [...owner.fateDiscardInstIds].reverse().map(id => displayedState.allCards[id])
            .find(c => c?.cardType === CardType.HERO && c.name === m[1]);
          const loc = getPlugin(owner.villainId).locations.find(l => locName(l.id) === m[2]);
          const tile = loc && document.querySelector<HTMLElement>(`[data-player-board="${owner.id}"] [data-loc-id="${loc.id}"]`);
          if (!hero || !tile) continue;
          // Donde se ven los Héroes en la ubicación: arriba y centrada, del tamaño de una carta
          // del tablero (más o menos la mitad del alto de la ubicación).
          const t = tile.getBoundingClientRect();
          const h = t.height * 0.46;
          const w = h * (2 / 3);
          items.push({ card: hero, rect: new DOMRect(t.left + (t.width - w) / 2, t.top + t.height * 0.04, w, h), rejected: true });
        }
      }
      if (items.length > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        vanishReleaseRef.current?.(); // la capa anterior se sustituye: ya no avisará al acabar
        vanishReleaseRef.current = holdReplay();
        // Al siguiente fotograma (no dentro del propio efecto de diseño): las posiciones ya
        // están guardadas en `items`.
        requestAnimationFrame(() => setVanishing(v => ({ key: (v?.key ?? 0) + 1, items })));
      }
    }
    prevBoardRef.current = board;
    prevLogLenRef.current = displayedState.log.length;
    const boardRects = new Map<string, DOMRect>();
    document.querySelectorAll<HTMLElement>('[data-player-board] [data-inspect-id]').forEach(e => {
      boardRects.set(e.dataset.inspectId!, e.getBoundingClientRect());
    });
    boardRectsRef.current = boardRects;
    prevPawnRef.current = new Map(displayedState.players.map(p => [p.id, p.pawnLocationId]));
    prevPowerRef.current = new Map(displayedState.players.map(p => [p.id, p.power]));
    const sources = new Map<string, DOMRect>();
    document.querySelectorAll<HTMLElement>('[data-fly-source]').forEach(e => {
      sources.set(e.dataset.flySource!, e.getBoundingClientRect());
    });
    flySourceRectsRef.current = sources;

    const flyId = prevSelRef.current;
    const from  = flyId ? handRectsRef.current.get(flyId) : undefined;
    if (flyId && from && prevHandRef.current.includes(flyId)
        && !currentPlayer.handInstIds.includes(flyId)
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const el = document.querySelector<HTMLElement>(`[data-player-board] [data-inspect-id="${flyId}"]`);
      if (el) flyCardToBoard(el, from);
    }
    // Apuntes para la próxima vez
    prevSelRef.current  = isHumanTurn ? selectedCardId : null;
    prevHandRef.current = isHumanTurn ? [...currentPlayer.handInstIds] : [];
    const rects = new Map<string, DOMRect>();
    if (isHumanTurn) {
      for (const id of currentPlayer.handInstIds) {
        const h = document.querySelector(`.hand-fan [data-inspect-id="${id}"]`);
        if (h) rects.set(id, h.getBoundingClientRect());
      }
    }
    handRectsRef.current = rects;

    // ── Robar: las cartas nuevas de la mano entran desde el mazo (abajo a la izquierda) ──
    // La mano solo se ve en tu turno y robas al terminarlo, así que se compara con la mano que
    // tenías la última vez que se vio: lo robado (y lo que te devuelvan a la mano) entra de una en
    // una. La primera vez que se ve la mano, se reparte entera. Con un modal encima (quién empieza,
    // "Turno de…") no cuenta como vista: se reparte al cerrarlo.
    if (isHumanTurn && !startRevealOpen && !showTurnIndicator) {
      const known = knownHandRef.current.get(currentPlayer.id);
      const fresh = currentPlayer.handInstIds.filter(id => !known?.has(id));
      knownHandRef.current.set(currentPlayer.id, new Set(currentPlayer.handInstIds));
      fresh.forEach((id, i) => {
        const slot = document.querySelector<HTMLElement>(`.hand-fan [data-inspect-id="${id}"]`)?.closest<HTMLElement>('.hand-fan-slot');
        if (slot) dealIntoHand(slot, i * 140);
      });
    }
  });


  // Parte VISIBLE del abanico de la mano (las cartas asoman desde fuera de la pantalla) para
  // que el final del tablero nunca quede tapado: el padding inferior de <main> la sigue.
  const handFanRef = useRef<HTMLDivElement | null>(null);
  const [bottomUiHeight, setBottomUiHeight] = useState(0);
  useEffect(() => {
    const el = handFanRef.current;
    if (!el) { setBottomUiHeight(0); return; }
    const measure = () => setBottomUiHeight(Math.max(0, window.innerHeight - el.getBoundingClientRect().top));
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [isHumanTurn]);


  // ── Cartas de la mano que se pueden jugar ahora en alguna ubicación (brillo "jugable") ─
  const playableIds = ((): Set<string> => {
    const ids = new Set<string>();
    if (!isHumanTurn || displayedState.turnPhase !== TurnPhase.ACTIVATE) return ids;
    const playSlotIdx = getAvailableSlotIndices(displayedState, currentPlayer.id, currentPlayer.pawnLocationId)
      .find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
    if (playSlotIdx === undefined) return ids;
    for (const id of currentPlayer.handInstIds) {
      if (ap.plugin.locations.some(l => canPlayCard(displayedState, currentPlayer.id, id, playSlotIdx, l.id).valid)) ids.add(id);
    }
    return ids;
  })();

  // Cartas de la mano que no podrías pagar con tu Poder actual en ninguna ubicación (contando
  // rebajas/encarecimientos de tu Reino). Se oscurecen un poco en tu turno, en cualquier fase.
  const unaffordableIds = ((): Set<string> => {
    const ids = new Set<string>();
    if (!isHumanTurn) return ids;
    for (const id of currentPlayer.handInstIds) {
      const card = displayedState.allCards[id];
      if (!card) continue;
      const cheapest = Math.min(...ap.plugin.locations.map(l =>
        Math.max(0, card.baseCost + card.costModifier + computeKingdomCostMod(displayedState, currentPlayer.id, card, l.id))));
      if (cheapest > currentPlayer.power) ids.add(id);
    }
    return ids;
  })();

  // ── Play highlights: resalta ubicaciones al seleccionar o arrastrar carta ─
  type PlayState = 'valid' | 'cant-afford' | 'blocked';
  const activeHighlightId = dragCardId ?? selectedCardId;
  const playHighlights = ((): Record<string, { playState: PlayState; cost: number }> | undefined => {
    if (!isHumanTurn || displayedState.turnPhase !== TurnPhase.ACTIVATE) return undefined;
    if (!activeHighlightId || !currentPlayer.handInstIds.includes(activeHighlightId)) return undefined;
    const card = displayedState.allCards[activeHighlightId];
    if (!card) return undefined;
    if (!card) return undefined;

    // Busca un slot PLAY_CARD disponible en la ubicación del peón
    const pawnLoc = currentPlayer.pawnLocationId;
    const available = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const playSlotIdx = available.find(idx => getActionAtSlot(displayedState, currentPlayer.id, idx)?.type === ActionType.PLAY_CARD);

    const result: Record<string, { playState: PlayState; cost: number }> = {};
    for (const loc of ap.plugin.locations) {
      if (currentPlayer.locationStates[loc.id]?.isLocked) continue;
      const costMod = computeKingdomCostMod(displayedState, currentPlayer.id, card, loc.id);
      const cost    = Math.max(0, card.baseCost + card.costModifier + costMod);

      if (playSlotIdx === undefined) {
        result[loc.id] = { playState: 'blocked', cost };
      } else {
        const check = canPlayCard(displayedState, currentPlayer.id, activeHighlightId, playSlotIdx, loc.id);
        if (check.valid) {
          result[loc.id] = { playState: 'valid', cost };
        } else if (currentPlayer.power < cost) {
          result[loc.id] = { playState: 'cant-afford', cost };
        } else {
          result[loc.id] = { playState: 'blocked', cost };
        }
      }
    }
    return result;
  })();

  const activeFateCardId = state.pendingFate ? fateDragCardId : null;

  // ── Fate highlights: resalta ubicaciones del rival al arrastrar/seleccionar carta Destino ─
  const fateHighlights = ((): Record<string, { playState: PlayState; cost: number }> | undefined => {
    if (!state.pendingFate || !activeFateCardId) return undefined;
    const card = state.allCards[activeFateCardId];
    if (!card) return undefined;
    const targetPlayer = state.players[state.pendingFate.targetPlayerIndex];
    const { locations }  = getPlugin(targetPlayer.villainId);

    // Las cartas EFFECT pueden resolverse en cualquier ubicación desbloqueada.
    if (card.cardType === CardType.EFFECT) {
      const result: Record<string, { playState: PlayState; cost: number }> = {};
      for (const loc of locations) {
        result[loc.id] = targetPlayer.locationStates[loc.id]?.isLocked
          ? { playState: 'blocked', cost: 0 }
          : { playState: 'valid',   cost: 0 };
      }
      return result;
    }

    const result: Record<string, { playState: PlayState; cost: number }> = {};
    for (const loc of locations) {
      if (targetPlayer.locationStates[loc.id]?.isLocked) { result[loc.id] = { playState: 'blocked', cost: 0 }; continue; }
      const heroBlocked = targetPlayer.locationStates[loc.id]?.villainCardInstIds.some(id =>
        state.allCards[id]?.effectIds.some(eid => getEffectDef(eid)?.blocksHeroPlay),
      );
      if (heroBlocked && card.cardType !== CardType.ITEM) {
        result[loc.id] = { playState: 'blocked', cost: 0 };
        continue;
      }
      const minStr = targetPlayer.locationStates[loc.id]?.villainCardInstIds.reduce((max, cId) => {
        for (const eid of (state.allCards[cId]?.effectIds ?? [])) {
          const eff = getEffectDef(eid);
          if (eff?.heroMinStrengthRequired) return Math.max(max, eff.heroMinStrengthRequired);
        }
        return max;
      }, 0) ?? 0;
      if (card.cardType === CardType.HERO && minStr > 0 && (card.baseStrength ?? 0) < minStr) {
        result[loc.id] = { playState: 'blocked', cost: 0 };
      } else {
        result[loc.id] = { playState: 'valid', cost: 0 };
      }
    }
    return result;
  })();

  // ── Move board card highlights (MOVE_ITEM_ALLY drag) ─────────────────────────
  const moveBoardHighlights = ((): Record<string, { playState: PlayState; cost: number }> | undefined => {
    if (!dragBoardCardId || !isHumanTurn) return undefined;
    if (displayedState.turnPhase !== TurnPhase.ACTIVATE) return undefined;
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.MOVE_ITEM_ALLY);
    if (slotIdx === undefined) return undefined;
    const result: Record<string, { playState: PlayState; cost: number }> = {};
    for (const loc of ap.plugin.locations) {
      if (canMoveItemAlly(displayedState, currentPlayer.id, dragBoardCardId, loc.id, slotIdx).valid) {
        result[loc.id] = { playState: 'valid', cost: 0 };
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  })();

  // ── Move hero highlights (MOVE_HERO drag) ─────────────────────────────────────
  const moveHeroHighlights = ((): Record<string, { playState: PlayState; cost: number }> | undefined => {
    if (!dragHeroCardId || !isHumanTurn) return undefined;
    if (displayedState.turnPhase !== TurnPhase.ACTIVATE) return undefined;
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.MOVE_HERO);
    if (slotIdx === undefined) return undefined;
    const result: Record<string, { playState: PlayState; cost: number }> = {};
    for (const loc of ap.plugin.locations) {
      if (canMoveHero(displayedState, currentPlayer.id, dragHeroCardId, loc.id, slotIdx).valid) {
        result[loc.id] = { playState: 'valid', cost: 0 };
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  })();

  // ── Raven drag (MOVE phase) ────────────────────────────────────────────────
  const ravenInstId = ((): string | null => {
    if (!isHumanTurn || displayedState.turnPhase !== TurnPhase.MOVE) return null;
    const p = displayedState.players[displayedState.currentPlayerIndex];
    if (p.ravenUsedThisTurn) return null;
    return Object.values(displayedState.allCards).find(
      c => c.ownerId === p.id && c.effectIds.includes(EffectId.RAVEN_ACTIVATE) && c.locationId,
    )?.instId ?? null;
  })();

  const ravenDropHighlights = ((): Record<string, { playState: PlayState; cost: number }> | undefined => {
    if (!dragRavenId || !isHumanTurn) return undefined;
    const p = displayedState.players[displayedState.currentPlayerIndex];
    // El Cuervo tiene que moverse a OTRA ubicación para actuar (igual que el Sheriff, abajo).
    const ravenLocId = displayedState.allCards[dragRavenId]?.locationId;
    const result: Record<string, { playState: PlayState; cost: number }> = {};
    for (const loc of ap.plugin.locations) {
      if (loc.id !== ravenLocId && !p.locationStates[loc.id]?.isLocked) {
        result[loc.id] = { playState: 'valid', cost: 0 };
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  })();

  function handleRavenDrop(locId: string) {
    if (!dragRavenId) return;
    doActivateRaven(dragRavenId, locId);
    setDragRavenId(null);
  }

  // ── Sheriff drag (MOVE phase, solo Príncipe Juan) ──────────────────────────
  const sherifInstId = ((): string | null => {
    if (!isHumanTurn || displayedState.turnPhase !== TurnPhase.MOVE) return null;
    const p = displayedState.players[displayedState.currentPlayerIndex];
    if (p.sherifUsedThisTurn) return null;
    return Object.values(displayedState.allCards).find(
      c => c.ownerId === p.id && c.effectIds.includes(EffectId.JHON_SHERIF) && c.locationId,
    )?.instId ?? null;
  })();

  const sherifDropHighlights = ((): Record<string, { playState: PlayState; cost: number }> | undefined => {
    if (!dragSherifId || !isHumanTurn) return undefined;
    const p = displayedState.players[displayedState.currentPlayerIndex];
    // La carta permite mover al Sheriff a CUALQUIER ubicación (no solo adyacentes).
    const sherifLocId = displayedState.allCards[dragSherifId]?.locationId;
    const result: Record<string, { playState: PlayState; cost: number }> = {};
    for (const loc of ap.plugin.locations) {
      if (loc.id !== sherifLocId && !p.locationStates[loc.id]?.isLocked) {
        result[loc.id] = { playState: 'valid', cost: 0 };
      }
    }
    return Object.keys(result).length > 0 ? result : undefined;
  })();

  function handleSherifDrop(locId: string) {
    if (!dragSherifId) return;
    doActivateSherif(dragSherifId, locId);
    setDragSherifId(null);
  }

  function handleHeroCardDrop(locId: string) {
    if (!dragHeroCardId || !isHumanTurn) return;
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.MOVE_HERO);
    if (slotIdx === undefined) return;
    if (!canMoveHero(displayedState, currentPlayer.id, dragHeroCardId, locId, slotIdx).valid) { playSound('denied'); return; }
    ap.store.doMoveHero(dragHeroCardId, locId, slotIdx);
    setDragHeroCardId(null);
  }

  function handleBoardCardDrop(locId: string) {
    if (!dragBoardCardId || !isHumanTurn) return;
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.MOVE_ITEM_ALLY);
    if (slotIdx === undefined) return;
    if (!canMoveItemAlly(displayedState, currentPlayer.id, dragBoardCardId, locId, slotIdx).valid) { playSound('denied'); return; }
    ap.store.doMoveItemAlly(dragBoardCardId, locId, slotIdx);
    setDragBoardCardId(null);
  }

  function handleTrampaDrop(locId: string) {
    if (!dragAllyForTrampaId || !isHumanTurn || !state.trampaActive) return;
    doResolveTrampa(dragAllyForTrampaId, locId);
    setDragAllyForTrampaId(null);
  }

  function handleCardDrop(locId: string) {
    const cardId = dragCardId ?? selectedCardId;
    if (!cardId || !isHumanTurn) return;
    if (!currentPlayer.handInstIds.includes(cardId)) return;
    const pawnLoc  = currentPlayer.pawnLocationId;
    const avail    = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx  = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
    if (slotIdx === undefined) return;
    if (!canPlayCard(displayedState, currentPlayer.id, cardId, slotIdx, locId).valid) { playSound('denied'); return; }

    // Sr. Starkey: "puedes mover un Héroe" — dejar elegir cuál y a dónde (o ignorar del todo)
    // en vez de autoseleccionar (la IA sigue autoseleccionando vía buildPlayCtx/pickStarkeyHeroTarget).
    const needsHeroTarget = displayedState.allCards[cardId]?.effectIds.some(
      id => getEffectDef(id)?.requiresTargetHeroAnywhere,
    );
    if (needsHeroTarget) {
      setPendingStarkeyMove({ cardId, locId });
      setDragCardId(null);
      return;
    }

    // Si la carta debe adjuntarse a un Aliado/Héroe y hay más de un candidato, dejar elegir
    // en vez de autoseleccionar (la IA sigue autoseleccionando vía buildPlayCtx).
    const attachInfo = getAttachCandidates(displayedState, currentPlayer.id, cardId);
    if (attachInfo && attachInfo.candidates.length > 1) {
      setPendingAttachTarget({ cardId, locId, reqTarget: attachInfo.reqTarget, candidates: attachInfo.candidates });
      setDragCardId(null);
      return;
    }

    continuePlayCard(cardId, locId);
  }

  /** Continúa el flujo de jugar una carta tras resolver (si hacía falta) el target de adjunto. */
  function continuePlayCard(cardId: string, locId: string, forcedTargetCardInstId?: string) {
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
    if (slotIdx === undefined) return;

    const card = displayedState.allCards[cardId];
    const normalCost = Math.max(0, (card?.baseCost ?? 0) + (card?.costModifier ?? 0));
    const mapaId = card?.cardType === CardType.ITEM
      ? Object.values(displayedState.allCards).find(
          c => c.defId.startsWith('hook_v_mapa') && c.ownerId === currentPlayer.id && !!c.locationId,
        )?.instId
      : undefined;

    // If Mapa available AND player can afford normally → ask
    if (mapaId && currentPlayer.power >= normalCost) {
      setPendingItemDrop({ cardId, locId, mapaId, normalCost, forcedTargetCardInstId });
      setDragCardId(null);
      return;
    }

    const ctx = buildPlayCtx(displayedState, currentPlayer.id, cardId, locId);
    if (forcedTargetCardInstId) ctx.targetCardInstId = forcedTargetCardInstId;
    ap.store.doPlayCard(cardId, slotIdx, locId, ctx);
    setDragCardId(null);
    setSelectedCardId(null);
  }

  function resolvePendingAttachTarget(targetCardInstId: string) {
    if (!pendingAttachTarget) return;
    const { cardId, locId } = pendingAttachTarget;
    setPendingAttachTarget(null);

    // Detectar si es carta de Destino o carta de mano
    const card = displayedState.allCards[cardId];
    if (card?.deck === 'FATE' && state.pendingFate) {
      // Mome Raths: elegido el Aliado, falta preguntar adónde se mueve (no se resuelve aún).
      if (card.effectIds.some(id => getEffectDef(id)?.targetCardThenDestination)) {
        setPendingFateMoveDest({ cardId, targetCardInstId });
        setFateDragCardId(null);
        return;
      }
      // Es carta de Destino → usar handleFateDrop con target
      const ctx: { targetCardInstId?: string } = { targetCardInstId };
      doFateResolve(cardId, locId, ctx);
      setFateDragCardId(null);
    } else {
      // Es carta de mano → usar continuePlayCard
      continuePlayCard(cardId, locId, targetCardInstId);
    }
  }

  function cancelPendingAttachTarget() {
    setPendingAttachTarget(null);
    setSelectedCardId(null);
  }

  function resolvePendingStarkeyMove(heroId: string, destLocId: string) {
    if (!pendingStarkeyMove) return;
    const { cardId, locId } = pendingStarkeyMove;
    setPendingStarkeyMove(null);
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
    if (slotIdx === undefined) return;
    const ctx = buildPlayCtx(displayedState, currentPlayer.id, cardId, locId);
    ctx.targetCardInstId = heroId;
    ctx.targetLocationId = destLocId;
    ap.store.doPlayCard(cardId, slotIdx, locId, ctx);
    setSelectedCardId(null);
  }

  function skipPendingStarkeyMove() {
    if (!pendingStarkeyMove) return;
    const { cardId, locId } = pendingStarkeyMove;
    setPendingStarkeyMove(null);
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
    if (slotIdx === undefined) return;
    const ctx = buildPlayCtx(displayedState, currentPlayer.id, cardId, locId);
    ctx.skipTargetHero = true;
    ap.store.doPlayCard(cardId, slotIdx, locId, ctx);
    setSelectedCardId(null);
  }

  function cancelPendingStarkeyMove() {
    setPendingStarkeyMove(null);
    setSelectedCardId(null);
  }

  function resolvePendingItemDrop(useMapa: boolean) {
    if (!pendingItemDrop) return;
    const { cardId, locId, mapaId, forcedTargetCardInstId } = pendingItemDrop;
    const pawnLoc = currentPlayer.pawnLocationId;
    const avail   = getAvailableSlotIndices(displayedState, currentPlayer.id, pawnLoc);
    const slotIdx = avail.find(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
    if (slotIdx === undefined) { setPendingItemDrop(null); return; }
    const ctx = buildPlayCtx(displayedState, currentPlayer.id, cardId, locId);
    if (useMapa) ctx.mapaInstId = mapaId;
    if (forcedTargetCardInstId) ctx.targetCardInstId = forcedTargetCardInstId;
    ap.store.doPlayCard(cardId, slotIdx, locId, ctx);
    setPendingItemDrop(null);
    setSelectedCardId(null);
  }

  function handleFateDrop(locId: string) {
    if (!fateDragCardId || !state.pendingFate) return;
    const card = state.allCards[fateDragCardId];
    if (!card) return;
    const targetPlayer = state.players[state.pendingFate.targetPlayerIndex];
    const ctx: { targetCardInstId?: string } = {};

    const reqTarget = card.effectIds.map(id => getEffectDef(id)?.requiresTargetCard).find(Boolean);
    const thenDestination = card.effectIds.some(id => getEffectDef(id)?.targetCardThenDestination);
    if (reqTarget === 'HERO' || reqTarget === 'ALLY') {
      // Los OBJETOS (Espada, Burla, Polvo…) se adjuntan físicamente al Héroe/Aliado de la
      // ubicación donde se colocan — su objetivo está limitado a esa ubicación. Las cartas
      // EFFECT (p. ej. Robar a los Ricos) no se quedan en el tablero: su objetivo puede ser
      // cualquier Héroe/Aliado del reino, no solo el de la ubicación donde se "juega" la carta
      // (antes esto se ignoraba por completo y siempre se autoseleccionaba el primero que veía).
      const scopeLocations = card.cardType === CardType.ITEM
        ? [targetPlayer.locationStates[locId]].filter(Boolean)
        : Object.values(targetPlayer.locationStates);
      const candidates = scopeLocations.flatMap(ls =>
        reqTarget === 'HERO'
          ? ls!.heroCardInstIds
          : ls!.villainCardInstIds.filter(id => state.allCards[id]?.cardType === CardType.ALLY),
      );
      // Si hay múltiples candidatos, dejar elegir (igual que cartas de mano)
      if (candidates.length > 1) {
        setPendingAttachTarget({ cardId: fateDragCardId, locId, reqTarget, candidates });
        setFateDragCardId(null);
        return;
      }
      // Si hay un único candidato, seleccionarlo automáticamente
      if (candidates.length === 1) {
        ctx.targetCardInstId = candidates[0];
        // Mome Raths: con la carta ya elegida, falta preguntar adónde se mueve.
        if (thenDestination) {
          setPendingFateMoveDest({ cardId: fateDragCardId, targetCardInstId: candidates[0] });
          setFateDragCardId(null);
          return;
        }
      }
    }

    // EFFECT con requiresTargetCard CURSE: buscar maldición válida (en ubicación con héroe)
    const needsCurse = card.effectIds.some(id => getEffectDef(id)?.requiresTargetCard === 'CURSE');
    if (needsCurse) {
      const validCurse = Object.values(state.allCards).find(c =>
        c.ownerId === targetPlayer.id &&
        c.cardType === CardType.CURSE &&
        c.locationId &&
        (targetPlayer.locationStates[c.locationId]?.heroCardInstIds.length ?? 0) > 0
      );
      // Sin Maldición válida la carta se juega igual, sin efecto, y se descarta con la otra: el
      // Destino no se guarda para otro turno (antes no se consumía y quedaba abierto, 2026-12-18).
      if (validCurse) ctx.targetCardInstId = validCurse.instId;
    }

    doFateResolve(fateDragCardId, locId, ctx);
    setFateDragCardId(null);
  }

  // Mostrar página de pruebas si está activa
  // Botones de la barra superior (ver el bloque "Herramientas" del render).
  const toolItems: { key: string; label: string; menuLabel?: string; icon: ReactNode; onClick: () => void;
    pressed?: boolean; active?: boolean; dim?: boolean; keepOpen?: boolean }[] = [
    ...(TRACKS.length > 0 ? [{
      key: 'music', label: musicOn ? 'Quitar la música' : 'Poner música de ambiente',
      menuLabel: musicOn ? 'Música: sí' : 'Música: no',
      icon: <Music className="w-4 h-4" />, onClick: () => setMusicOn(!musicOn),
      pressed: musicOn, active: musicOn, dim: !musicOn, keepOpen: true,
    }] : []),
    {
      key: 'sound', label: muted ? 'Activar sonido' : 'Silenciar', menuLabel: muted ? 'Sonido: no' : 'Sonido: sí',
      icon: muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />,
      onClick: () => setMuted(!muted), pressed: muted, keepOpen: true,
    },
    {
      key: 'rules', label: 'Reglas del juego', icon: <HelpCircle className="w-4 h-4" />,
      onClick: () => setGuide({ playerId: (state.players.find(p => !p.isAI) ?? state.players[0]).id, tab: 'rules' }),
    },
    { key: 'howto', label: 'Cómo jugar', icon: <GraduationCap className="w-4 h-4" />, onClick: () => setHowToOpen(true) },
    { key: 'history', label: 'Ver histórico', icon: <ScrollText className="w-4 h-4" />, onClick: () => setHistoryOpen(true) },
    // Depuración: solo en desarrollo (import.meta.env.DEV es false en producción y Vite lo elimina).
    ...(import.meta.env.DEV ? [
      { key: 'hookdeck', label: 'Cartas de Garfio', icon: <BookOpen className="w-4 h-4" />, onClick: () => setShowHookDeck(true) },
      { key: 'tests', label: 'Pruebas de modales', icon: <Beaker className="w-4 h-4" />, onClick: () => setShowTests(true) },
    ] : []),
    {
      key: 'new', label: 'Nueva partida', icon: <RotateCcw className="w-4 h-4" />,
      onClick: () => (state.winner ? resetGame() : setShowLeaveConfirm(true)),
    },
  ];

  if (showTests) {
    return (
      <div className="flex flex-col min-h-screen bg-background">
        <nav className="fixed top-0 inset-x-0 z-100 h-12 bg-surface-container-low/95 backdrop-blur-md border-b border-outline-variant/30 flex items-center justify-between px-4 md:px-6 shadow-md">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowTests(false)}
              className="text-on-surface-variant hover:text-primary transition-colors text-xl"
              title="Volver al juego"
            >
              ←
            </button>
            <span className="font-serif italic text-base text-on-surface leading-none">Villainous</span>
          </div>
        </nav>
        <div className="pt-12">
          <TestPage />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-screen" key={isReplaying ? 'replay' : 'live'}>

      {/* ── Banda cinematográfica ───────────────────────────── */}
      <nav className="cine-band fixed top-0 inset-x-0 z-100 h-12 flex items-center justify-between gap-2 px-3 sm:px-4 md:px-6">
        <div className="flex items-center gap-3 md:gap-5 min-w-0 shrink-0">
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-4 h-4 text-gold/80" />
            <span className="hidden sm:inline font-serif font-bold text-sm md:text-base leading-none tracking-[0.18em] uppercase text-gold-bright"
              style={{ textShadow: '0 0 14px rgba(230,196,106,0.35)' }}>
              Villainous
            </span>
          </div>
        </div>

        {/* Centro: ronda · villano activo · fases del turno */}
        <div className="min-w-0 flex items-center gap-2 md:gap-3 md:absolute md:left-1/2 md:-translate-x-1/2">
          <span className="hidden md:inline font-serif text-[11px] font-semibold tracking-[0.2em] uppercase text-[#e8dcc4]/70">
            Ronda <span className="font-stats text-gold-bright">{displayedState.roundNumber}</span>
          </span>
          <span className="hidden md:block w-1 h-1 rotate-45 bg-gold/70" />
          <span className="hidden sm:inline max-w-40 truncate font-narrative italic text-sm text-[#f3e2b3]">
            {currentPlayer.name}
          </span>
          {/* Ronda y fase siguen la reproducción de la IA (displayedState), como el nombre: antes
              salían del estado final y en el turno de la IA ponía ya la ronda siguiente y "Mover". */}
          {!displayedState.winner && (
            <div className="flex items-center gap-0.5 p-0.5 rounded-full bg-black/40 border border-gold/25 shadow-[inset_0_1px_3px_rgba(0,0,0,0.6)]">
              {phaseOrder.map(ph => (
                <span key={ph}
                  className={`phase-step px-1.5 sm:px-2 md:px-2.5 py-0.5 rounded-full font-stats text-[8px] sm:text-[9px] md:text-[10px] font-semibold uppercase tracking-[0.08em] sm:tracking-[0.14em] ${
                    displayedState.turnPhase === ph ? 'is-current' : 'text-on-surface-variant/45'
                  }`}>
                  {phaseLabels[ph]}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          {floraVictim && (
            <button
              onClick={() => setFloraOpen(true)}
              title={`Ver cartas de ${floraVictim.name}`}
              className="flex items-center gap-1.5 px-2 py-0.5 rounded border border-error/50 bg-error/10 text-error text-[9px] uppercase tracking-wider hover:bg-error/20 transition-all animate-pulse"
            >
              ✦ Cartas de {floraVictim.name}
            </button>
          )}
          <span className="hidden sm:inline md:hidden font-stats text-xs text-gold/80">R{displayedState.roundNumber}</span>
          <NavVillainChip state={displayedState} onOpenGuide={(playerId, tab) => setGuide({ playerId, tab })} />
          {/* Herramientas: en escritorio, iconos en fila; en móvil (<768 px) no caben junto a las fases
              y se superponían, así que van en un solo botón que despliega un menú hacia abajo. */}
          <div className="hidden md:flex items-center gap-3">
            {toolItems.map(t => (
              <button key={t.key} onClick={t.onClick} title={t.label} aria-label={t.label}
                aria-pressed={t.pressed}
                className={`transition-colors duration-200 hover:text-gold-bright ${t.active ? 'text-gold-bright' : t.dim ? 'text-on-surface-variant/50' : 'text-on-surface-variant/80'}`}>
                {t.icon}
              </button>
            ))}
          </div>
          <div ref={toolsMenuRef} className="relative md:hidden">
            <button onClick={() => setToolsOpen(o => !o)}
              title="Más opciones" aria-label="Más opciones" aria-expanded={toolsOpen} aria-haspopup="menu"
              className={`nav-tools-trigger ${toolsOpen ? 'is-open' : ''}`}>
              <Menu className="w-4 h-4" />
            </button>
            {toolsOpen && (
              <div role="menu" className="nav-tools-menu">
                {toolItems.map(t => (
                  <button key={t.key} role="menuitem"
                    onClick={() => { t.onClick(); if (!t.keepOpen) setToolsOpen(false); }}
                    className={`nav-tools-item ${t.active ? 'is-active' : ''}`}>
                    <span className="nav-tools-icon">{t.icon}</span>
                    <span className="truncate">{t.menuLabel ?? t.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </nav>

      {/* ── AI replay banner ────────────────────────────────── */}
      {isReplaying && (
        <div className="fixed top-12 inset-x-0 z-90 flex items-center justify-center gap-3 px-6 py-2.5 bg-[#120e1a]/80 backdrop-blur-xl border-b border-gold/25 shadow-[0_10px_30px_-10px_rgba(0,0,0,0.8)]">
          <span className="flex gap-1">
            {[0,1,2].map(i => (
              <span key={i} className="w-1.5 h-1.5 rounded-full bg-tertiary animate-bounce"
                style={{ animationDelay: `${i * 150}ms` }} />
            ))}
          </span>
          <span className="font-stats text-[11px] uppercase tracking-widest text-tertiary">
            {currentPlayer.name}
          </span>
          <span className="text-on-surface-variant/60 text-[11px] font-sans truncate max-w-xs">
            {replayLabel}
          </span>
        </div>
      )}

      {/* ── Cartas vencidas: se desvanecen en brasas en su sitio del tablero ── */}
      {vanishing && (
        // Claves con prefijo: estas capas son hermanas y sus contadores empiezan todos en 1. Con la
        // misma clave (p. ej. brasas y aviso "contra ti" a la vez) React confundía cuál quitar y la
        // capa de brasas se quedaba puesta.
        <div key={`vanish-${vanishing.key}`} className="vanish-layer" aria-hidden="true">
          {vanishing.items.map(({ card, rect, rejected }, i) => (
            <div key={card.instId} className={`vanish-card${rejected ? ' is-rejected' : ''}`}
              style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
              onAnimationEnd={i === vanishing.items.length - 1 ? (e => {
                if (e.animationName !== 'vanish-burn') return;
                vanishReleaseRef.current?.();
                vanishReleaseRef.current = null;
                setVanishing(null);
              }) : undefined}>
              <CardComponent card={card} state={displayedState} sizeClassName="card-size-fill" />
              {Array.from({ length: 8 }, (_, k) => (
                <span key={k} className="vanish-ember" style={{ left: `${10 + ((k * 37) % 80)}%`, top: `${20 + ((k * 53) % 60)}%`, animationDelay: `${(rejected ? 0.6 : 0) + (k % 4) * 0.08}s` }} />
              ))}
            </div>
          ))}
        </div>
      )}

      {/* ── Destino de la IA: las cartas que salieron, juntas en el centro ─────── */}
      {fateReveal && (
        <div key={`fr-${fateReveal.key}`} className="fate-reveal-stage" aria-live="polite"
          onAnimationEnd={e => { if (e.target === e.currentTarget) setFateReveal(null); }}>
          <span className="fate-reveal-title">{fateReveal.title}</span>
          <div className="fate-reveal-row">
            {fateReveal.cards.map(c => (
              <div key={c.instId} className={c.instId === fateReveal.chosenId ? 'fate-reveal-chosen' : 'fate-reveal-discard'}>
                <CardComponent card={c} state={displayedState} sizeClassName="card-size-stage" />
                <span className="fate-reveal-tag">{c.instId === fateReveal.chosenId ? 'Elegida' : 'Descartada'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Efecto de Destino: aparece en el centro y arde ─────── */}
      {burnCard && (
        <div key={`burn-${burnCard.key}`} className="effect-burn-stage" aria-live="polite">
          <div className="effect-burn-card"
            onAnimationEnd={e => {
              if (e.animationName !== 'effect-burn') return;
              burnReleaseRef.current?.();
              burnReleaseRef.current = null;
              setBurnCard(null);
            }}>
            <CardComponent card={burnCard.card} state={displayedState} sizeClassName="card-size-stage" />
          </div>
        </div>
      )}

      {/* ── Aviso "contra ti" ───────────────────────────────── */}
      {kingdomAlert && (
        <div key={`alert-${kingdomAlert.key}`} className={`kingdom-alert ${isReplaying ? 'top-[94px]' : 'top-14'}`} role="status">
          {/* Toda la pastilla lleva a la (primera) ubicación afectada; cada etiqueta, a la suya. */}
          <button type="button" className="kingdom-alert-body" title="Ir a la ubicación"
            onClick={() => scrollToLocation(kingdomAlert.victimId, kingdomAlert.locIds[0])}>
            <span className="kingdom-alert-eyebrow">{kingdomAlert.actor} contra {kingdomAlert.victim}</span>
            <span className="kingdom-alert-text">{kingdomAlert.lines.join(' ')}</span>
          </button>
          <span className="flex items-center gap-1">
            {kingdomAlert.locIds.map(id => (
              <button key={id} type="button" className="kingdom-alert-loc" title="Ir a la ubicación"
                onClick={() => scrollToLocation(kingdomAlert.victimId, id)}>
                {locName(id)} ›
              </button>
            ))}
          </span>
          <button onClick={() => setKingdomAlert(null)} className="kingdom-alert-close" aria-label="Cerrar aviso">×</button>
        </div>
      )}

      {/* ── Consejos de la primera vez y "Cómo jugar" ───────────── */}
      <FirstTimeTips
        state={displayedState}
        playerId={isHumanTurn ? currentPlayer.id : null}
        blocked={startRevealOpen || showTurnIndicator || !!focusCard || !!guide || historyOpen || howToOpen
          || !!state.pendingFate || ap.pendingAction !== null || !!dragCardId || showLeaveConfirm}
      />
      {howToOpen && <HowToPlayModal onClose={() => setHowToOpen(false)} />}

      {/* ── Ambiente del villano que se está viendo (fondo, escritorio) ── */}
      <VillainAmbient state={displayedState} />

      {/* ── Ir al otro tablero (botón lateral, escritorio) ───────── */}
      <BoardSwitcher state={displayedState} />

      {/* ── Avance hacia el objetivo (aviso flotante) ───────────── */}
      <ObjectiveProgressToast state={displayedState} />

      {/* ── Winner banner ───────────────────────────────────── */}
      {/* Durante el replay de la IA no se muestra: primero se ve su turno ganador
          paso a paso; el modal (con el resumen de la jugada final) llega al terminar.
          Si "Efectúa el tiro" acaba de ganar, primero se ve ShotRevealModal con las 5 cartas. */}
      {displayedState.winner && !isReplaying && !displayedState.pendingShotReveal && (
        <VictoryModal state={displayedState} onPlayAgain={resetGame} />
      )}

      {/* ── Confirmación de abandonar partida ──────────────────── */}
      {showLeaveConfirm && (
        <ConfirmLeaveModal
          onConfirm={() => { setShowLeaveConfirm(false); resetGame(); }}
          onCancel={() => setShowLeaveConfirm(false)}
        />
      )}

      {/* ── Turn indicator modal (2 players only) ────────────── */}
      <TurnIndicatorModal
        player={displayedState.players[displayedState.currentPlayerIndex]}
        isOpen={showTurnIndicator && !displayedState.winner}
        onClose={handleCloseTurnIndicator}
      />

      {/* ── Main scrollable content ─────────────────────────── */}
      {/* --board-top: dónde empieza cada tablero bajo la barra (y el aviso de la IA o de victoria);
          en escritorio cada tablero ocupa la pantalla desde ahí (ver .player-board en board.css). */}
      <main style={{ paddingBottom: Math.max(bottomUiHeight + 24, 96), '--board-top': `${isReplaying ? 96 : displayedState.winner ? 112 : 64}px` } as CSSProperties}
        className={`w-full px-4 md:px-8 flex flex-col gap-12 md:gap-8 max-w-375 mx-auto ${isReplaying ? 'pt-24' : displayedState.winner ? 'pt-28' : 'pt-16'}`}>
        {displayedState.players.map((player, idx) => {
          const isActive  = isHumanTurn && displayedState.currentPlayerIndex === idx;
          const isFateTgt = state.pendingFate?.targetPlayerIndex === idx;
          const isMoving   = isActive && state.turnPhase === TurnPhase.MOVE;
          const isActing  = isActive && state.turnPhase === TurnPhase.ACTIVATE;
          const movableLocIds = isMoving && !player.skipNextMove
            ? ap.plugin.locations
                .filter(l => canMovePawn(displayedState, player.id, l.id).valid)
                .map(l => l.id)
            : undefined;
          return (
            <PlayerBoard
              key={player.id}
              state={displayedState}
              player={player}
              isActive={isActive}
              alertLocKeys={alertLocKeys}
              focusLocKeys={focusLocKeys}
              onCardClick={(id) => {
                const card = displayedState.allCards[id];
                if (card) setFocusCard({ card, from: 'board' });
              }}
              playHighlights={
                dragRavenId       ? (isActive  ? ravenDropHighlights  : undefined) :
                dragSherifId      ? (isActive  ? sherifDropHighlights : undefined) :
                activeFateCardId  ? (isFateTgt ? fateHighlights       : undefined) :
                dragBoardCardId   ? (isHumanTurn ? moveBoardHighlights  : undefined) :
                dragHeroCardId    ? (isHumanTurn ? moveHeroHighlights   : undefined) :
                                    (isActive  ? playHighlights       : undefined)
              }
              onCardDrop={
                dragRavenId                    ? (isActive  ? handleRavenDrop     : undefined) :
                dragSherifId                   ? (isActive  ? handleSherifDrop    : undefined) :
                dragAllyForTrampaId            ? (isHumanTurn ? handleTrampaDrop : undefined) :
                dragBoardCardId                ? (isHumanTurn ? handleBoardCardDrop : undefined) :
                dragHeroCardId                 ? (isHumanTurn ? handleHeroCardDrop  : undefined) :
                (state.pendingFate && isFateTgt) ? handleFateDrop                             :
                (isActive && state.turnPhase === TurnPhase.ACTIVATE) ? handleCardDrop : undefined
              }
              onVillainCardDragStart={
                (isHumanTurn && state.trampaActive && state.turnPhase === TurnPhase.ACTIVATE)
                  ? (cardId) => setDragAllyForTrampaId(cardId)
                  : (isHumanTurn && state.turnPhase === TurnPhase.ACTIVATE)
                  ? (cardId) => setDragBoardCardId(cardId)
                  : undefined
              }
              onVillainCardDragEnd={() => {
                setDragBoardCardId(null);
                setDragAllyForTrampaId(null);
              }}
              onHeroCardDragStart={
                isHumanTurn && state.turnPhase === TurnPhase.ACTIVATE
                  ? (cardId) => setDragHeroCardId(cardId)
                  : undefined
              }
              onHeroCardDragEnd={() => setDragHeroCardId(null)}
              ravenInstId={isActive && state.turnPhase === TurnPhase.MOVE ? ravenInstId ?? undefined : undefined}
              onRavenDragStart={isActive && state.turnPhase === TurnPhase.MOVE && !!ravenInstId ? (cardId) => setDragRavenId(cardId) : undefined}
              onRavenDragEnd={() => setDragRavenId(null)}
              sherifInstId={isActive && state.turnPhase === TurnPhase.MOVE ? sherifInstId ?? undefined : undefined}
              onSherifDragStart={isActive && state.turnPhase === TurnPhase.MOVE && !!sherifInstId ? (cardId) => setDragSherifId(cardId) : undefined}
              onSherifDragEnd={() => setDragSherifId(null)}
              selectedCardId={selectedCardId}
              onActionSlotClick={isActing  ? ap.handleSlotClick  : undefined}
              onLocationClick={
                isMoving ? (locId) => { if (movableLocIds?.includes(locId)) ap.store.doMovePawn(locId); } :
                (state.trampaActive && isHumanTurn && dragAllyForTrampaId) ? (locId) => handleTrampaDrop(locId) :
                (state.pendingFate && isFateTgt) ? (locId) => handleFateDrop(locId) :
                (isActive && state.turnPhase === TurnPhase.ACTIVATE && selectedCardId)
                  ? (locId) => handleCardDrop(locId)
                  : undefined
              }
              movableLocIds={movableLocIds}
            />
          );
        })}
      </main>

      {/* ── Mano en abanico + controles del turno flotantes (sin barra inferior) ── */}
      {isHumanTurn && (
        <>
          <div className={`hand-fan-anchor ${handCollapsed ? 'is-collapsed' : ''} ${handResting ? 'is-resting' : ''}`}
            onPointerDownCapture={() => setHandPressed(true)}>
            {/* Mide lo que tapa la mano EN REPOSO (no mientras sube por el ratón): el padding
                inferior de <main> lo sigue, y así la página no salta al subir/bajar la mano. */}
            <div ref={handFanRef} className="hand-fan-probe" aria-hidden="true" />
            {/* Asa para plegar/desplegar la mano (oculta mientras hay una carta elegida o un panel
                del turno abierto: entonces la mano tiene que verse entera). */}
            {handCanCollapse && !handForcedOpen && !ap.pendingAction && (
              <button type="button" className="hand-fan-handle" onClick={toggleHand}
                aria-expanded={!handCollapsed} aria-label={handCollapsed ? 'Mostrar la mano' : 'Recoger la mano'}>
                {handCollapsed ? `▲ Mano · ${handCards.length}` : '▼ Recoger'}
              </button>
            )}
            <HandFan
              state={displayedState}
              cards={handCards}
              selectedCardId={selectedCardId}
              dragCardId={dragCardId}
              playableIds={playableIds}
              unaffordableIds={unaffordableIds}
              revealed={handRevealed}
              onInspect={card => setFocusCard({ card, from: 'hand' })}
              dragEnabled={!isCoarsePointer}
              onDragStart={cardId => { setDragCardId(cardId); setSelectedCardId(cardId); setPeek(null); }}
              onDragEnd={() => setDragCardId(null)}
              discardMode={ap.pendingAction === ActionType.DISCARD}
              discardIds={discardIds}
              onToggleDiscard={cardId => setDiscardIds(prev =>
                prev.includes(cardId) ? prev.filter(id => id !== cardId) : [...prev, cardId])}
            />
            {/* Escritorio: avatar del villano activo, fijo a la izquierda de la mano (no sigue al
                abanico cuando sube en modo Descartar ni cuando cambia el número de cartas); abre
                su Guía. En móvil el acceso es el desplegable de la barra superior. */}
            <div className="hand-avatar-dock objective-tip-anchor">
              <button
                type="button"
                onClick={() => setGuide({ playerId: currentPlayer.id, tab: 'guide' })}
                aria-label={`Abrir la Guía de Villano de ${ap.plugin.name}`}
                className="villain-avatar-ring villain-avatar-button hand-avatar"
              >
                <span className="block w-full h-full rounded-full overflow-hidden bg-black"
                  style={{ boxShadow: `inset 0 0 0 1px rgba(0,0,0,0.8), inset 0 0 22px ${ap.plugin.color}55` }}>
                  <Image src={assetUrl(`villains/${currentPlayer.villainId}.webp`)} alt={ap.plugin.name} className="w-full h-full object-cover scale-150" />
                </span>
                <span className="villain-avatar-badge" aria-hidden="true"><BookOpen className="w-3 h-3" /></span>
              </button>
              {/* Al pasar el ratón: objetivo y cómo vas (sustituye a la cabecera del tablero). */}
              <ObjectiveTip state={displayedState} player={currentPlayer} side="top" />
            </div>
          </div>
          <ActionPanel
            ap={ap}
            state={displayedState}
            playerId={currentPlayer.id}
            selectedCardId={selectedCardId}
            onCancelSelection={() => setSelectedCardId(null)}
            discard={{
              count: discardIds.length,
              canConfirm: discardIds.length > 0 && ap.pendingSlot !== null,
              onCancel: () => { ap.clearPending(); setDiscardIds([]); },
              onConfirm: () => {
                if (ap.pendingSlot === null || discardIds.length === 0) return;
                ap.store.doDiscardFromHand(discardIds, ap.pendingSlot);
                ap.clearPending();
                setDiscardIds([]);
              },
            }}
          />

          {/* ── Destinos de la carta elegida, como botones (solo móvil) ──────────────
              En móvil solo se ve una ubicación y había que deslizar buscando la iluminada.
              Convive con pulsar la ubicación iluminada en el tablero. */}
          {isMobileLayout && selectedCardId && !dragCardId && !ap.pendingAction && playHighlights
            && currentPlayer.handInstIds.includes(selectedCardId) && (() => {
            const opts = ap.plugin.locations
              .map(l => ({ loc: l, h: playHighlights[l.id] }))
              .filter(o => o.h && o.h.playState !== 'blocked');
            const anyValid = opts.some(o => o.h!.playState === 'valid');
            return (
              <div className="turn-flow is-dest" role="group" aria-label="Elegir ubicación">
                <p className="text-xs text-on-surface-variant text-center mb-2">
                  Jugar <b className="text-gold-bright">{displayedState.allCards[selectedCardId]?.name}</b> en:
                </p>
                {opts.length === 0 || !anyValid ? (
                  <p className="text-xs text-[#f0b483] text-center">
                    {opts.length === 0 ? 'No se puede jugar en ninguna ubicación ahora mismo.' : 'No tienes Poder suficiente.'}
                  </p>
                ) : null}
                <div className="flex flex-wrap justify-center gap-1.5">
                  {opts.map(({ loc, h }) => (
                    <button key={loc.id} type="button"
                      className={`chip ${h!.playState === 'valid' ? '' : 'opacity-40'}`}
                      disabled={h!.playState !== 'valid'}
                      title={h!.playState === 'valid' ? undefined : 'Poder insuficiente'}
                      onClick={() => handleCardDrop(loc.id)}>
                      {loc.name} <span className="text-gold-bright/90">· {h!.cost} ⚡</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
        </>
      )}

      {/* ── AI indicator ────────────────────────────────────── */}
      {!state.winner && currentPlayer.isAI && (
        <div className="fixed bottom-0 inset-x-0 z-40 flex justify-center">
          <div className="mb-3 rounded-full bg-[#120e1a]/85 backdrop-blur-xl border border-gold/35 px-6 py-2 text-gold-bright font-narrative italic text-sm tracking-wide shadow-[0_0_24px_rgba(230,196,106,0.15),0_10px_30px_rgba(0,0,0,0.7)]">
            {currentPlayer.name} trama su jugada…
          </div>
        </div>
      )}

      {/* ── Modo Enfoque: vista lateral por hover prolongado ─── */}
      {peek && !focusCard && !dragCardId && (() => {
        const pc = displayedState.allCards[peek.id];
        if (!pc) return null;
        return <CardFocus card={pc} state={displayedState} mode="peek" side={peek.side} />;
      })()}

      {/* ── Modo Enfoque: carta abierta (clic en mano o tablero) ── */}
      {focusCard && (() => {
        // Siempre la versión actual de la carta (puede haber cambiado desde que se abrió).
        const fc = displayedState.allCards[focusCard.card.instId] ?? focusCard.card;
        const close = () => setFocusCard(null);
        const inHand = focusCard.from === 'hand' && currentPlayer.handInstIds.includes(fc.instId);

        if (inHand) {
          // "Jugar" reutiliza el flujo de siempre: deja la carta seleccionada, el tablero ilumina
          // las ubicaciones válidas y un clic/toque en una de ellas la juega.
          const hasPlaySlot = getAvailableSlotIndices(displayedState, currentPlayer.id, currentPlayer.pawnLocationId)
            .some(i => getActionAtSlot(displayedState, currentPlayer.id, i)?.type === ActionType.PLAY_CARD);
          const playBlocked =
            !isHumanTurn ? 'No es tu turno'
            : displayedState.turnPhase !== TurnPhase.ACTIVATE ? 'Solo puedes jugar cartas en la fase de Acciones'
            : !hasPlaySlot ? 'No hay ninguna acción Jugar Carta disponible en tu ubicación'
            : undefined;
          return (
            <CardFocus
              card={fc} state={displayedState} mode="modal" onClose={close}
              actions={<>
                <FocusSecondaryButton onClick={close}>Volver</FocusSecondaryButton>
                <FocusPrimaryButton
                  disabled={!!playBlocked}
                  title={playBlocked}
                  onClick={() => { setSelectedCardId(fc.instId); close(); }}
                >
                  Jugar
                </FocusPrimaryButton>
              </>}
            />
          );
        }

        // Objetos "pay to discard" (p. ej. Buen Disfraz): el dueño puede pagar su coste para
        // descartarlo en cualquier momento de su propio turno, sin gastar casilla de acción.
        // Si se abre el Héroe que lleva el Objeto (lo habitual: el Disfraz queda medio oculto tras
        // él), se ofrece el mismo pago sobre ese Objeto.
        const ownCost  = fc.effectIds.map(id => getEffectDef(id)?.payToDiscardCost).find(Boolean);
        const attached = ownCost ? null : attachedPayToDiscardItem(state, fc.instId);
        const payItemId = ownCost ? fc.instId : attached?.itemId;
        const payCost   = ownCost ?? attached?.cost;
        const payName   = payItemId ? state.allCards[payItemId]?.name : '';
        const canPay  = payItemId ? canPayToDiscardItem(state, state.allCards[payItemId].ownerId, payItemId) : null;
        return (
          <CardFocus
            card={fc} state={displayedState} mode="modal" onClose={close}
            actions={<>
              {payCost !== undefined && (
                <FocusSecondaryButton
                  disabled={!canPay?.valid}
                  title={canPay?.valid ? undefined : canPay?.reason}
                  onClick={() => { ap.store.doPayToDiscardItem(payItemId!); close(); }}
                >
                  Pagar {payCost} Poder y {attached ? `quitar ${payName}` : 'descartar'}
                </FocusSecondaryButton>
              )}
              <FocusPrimaryButton onClick={close}>Cerrar</FocusPrimaryButton>
            </>}
          />
        );
      })()}

      {/* ── Modals ──────────────────────────────────────────────────────────── */}
      {/* ── Elegir a qué Aliado/Héroe se adjunta un Objeto (cuando hay 2+ candidatos) ── */}
      {pendingAttachTarget && (
        <AttachTargetModal
          state={displayedState}
          cardName={displayedState.allCards[pendingAttachTarget.cardId]?.name ?? ''}
          reqTarget={pendingAttachTarget.reqTarget}
          candidates={pendingAttachTarget.candidates}
          onSelect={resolvePendingAttachTarget}
          onCancel={cancelPendingAttachTarget}
          subtitle={displayedState.allCards[pendingAttachTarget.cardId]?.effectIds.some(id => getEffectDef(id)?.targetCardThenDestination)
            ? `Elige ${pendingAttachTarget.reqTarget === 'ALLY' ? 'el Aliado' : 'el Héroe'} que vas a mover; después elegirás adónde.`
            : undefined}
        />
      )}

      {/* ── Mome Raths: adónde se mueve la carta elegida ─────────── */}
      {pendingFateMoveDest && state.pendingFate && (
        <FateMoveDestModal
          state={displayedState}
          fateCardId={pendingFateMoveDest.cardId}
          targetCardInstId={pendingFateMoveDest.targetCardInstId}
          owner={displayedState.players[state.pendingFate.targetPlayerIndex]}
          onCancel={() => setPendingFateMoveDest(null)}
          onSelect={locId => {
            const { cardId, targetCardInstId } = pendingFateMoveDest;
            setPendingFateMoveDest(null);
            doFateResolve(cardId, locId, { targetCardInstId });
          }}
        />
      )}

      {pendingStarkeyMove && (
        <StarkeyMoveModal
          state={displayedState}
          playerId={currentPlayer.id}
          cardName={displayedState.allCards[pendingStarkeyMove.cardId]?.name ?? ''}
          onConfirm={resolvePendingStarkeyMove}
          onSkip={skipPendingStarkeyMove}
          onCancel={cancelPendingStarkeyMove}
        />
      )}

      {/* ── Mapa de Nunca Jamás choice ─────────────────────────── */}
      {pendingItemDrop && (
        <ModalStage
          passThrough
          zClass="z-110"
          eyebrow="Mapa de Nunca Jamás"
          title="¿Usar el Mapa?"
          subtitle="Tienes el Mapa en tu Reino: puedes descartarlo para jugar este Objeto gratis."
          widthClass="max-w-lg"
          actions={<>
            <button onClick={() => resolvePendingItemDrop(false)} className="btn btn--secondary">
              Pagar {pendingItemDrop.normalCost} ⚡
            </button>
            <button onClick={() => resolvePendingItemDrop(true)} className="btn btn--primary">
              Usar Mapa · gratis
            </button>
          </>}
        />
      )}

      {isHumanTurn && <VanquishModal ap={ap} state={displayedState} playerId={currentPlayer.id} />}
      {/* Trampa (fase 2): Vencer gratuito tras mover el Aliado */}
      {isHumanTurn && state.trampaVanquish === currentPlayer.id && (
        <VanquishModal ap={ap} state={displayedState} playerId={currentPlayer.id} free />
      )}
      {/* Las elecciones pendientes (Condición, Cuervo, Destino...) se muestran cuando termina la
          repetición de las jugadas de la IA: el estado real ya va por delante y, si no, la ventana
          salía mientras el tablero seguía enseñando lo que la IA hizo antes de provocarlas. */}
      {!isReplaying && state.pendingAuroraHero && <AuroraModal state={state} />}
      {!isReplaying && state.pendingJaqueca    && <JaquecaModal state={state} />}
      {!isReplaying && state.pendingCondition  && <ConditionModal state={state} />}
      {/* Mientras un subpaso de la carta de Destino está abierto (elegir objetivo, o adónde
          moverlo con Mome Raths) el FateModal no se muestra: su pastilla de "elige ubicación"
          quedaba en la misma posición que la de "Ver cartas" del subpaso y la tapaba. Al cancelar
          el subpaso vuelve a montarse desde el principio (elegir carta). */}
      {!isReplaying && state.pendingFate && !pendingFateMoveDest
        && !(pendingAttachTarget && displayedState.allCards[pendingAttachTarget.cardId]?.deck === 'FATE') && (
        <FateModal
          state={state}
          onFateDragStart={setFateDragCardId}
          onFateDragEnd={() => setFateDragCardId(null)}
          onFateSelect={setFateDragCardId}
        />
      )}
      {!isReplaying && state.pendingCuervo    && <CuervoModal state={state} />}
      {!isReplaying && state.pendingDemosles  && <DemoslesModal state={state} />}
      {!isReplaying && state.pendingWicketPick && <WicketPickModal state={state} />}
      {!isReplaying && state.pendingShrinkPick && <ShrinkPickModal state={state} />}
      {!isReplaying && state.pendingEnlargeTarget && <EnlargeTargetModal state={state} />}
      {!isReplaying && state.pendingShrinkSlotChoice && <ShrinkSlotModal state={state} />}
      {!isReplaying && state.pendingShotReveal && <ShotRevealModal state={state} />}
      {historyOpen && <HistoryModal state={displayedState} onClose={() => setHistoryOpen(false)} />}
      {guide && (
        <VillainGuideModal
          state={displayedState}
          playerId={guide.playerId}
          initialTab={guide.tab}
          onClose={() => setGuide(null)}
        />
      )}
      {showHookDeck && <HookDeckModal state={displayedState} onClose={() => setShowHookDeck(false)} />}
      {floraOpen && floraVictim && (
        <FloraRevealModal state={displayedState} victim={floraVictim} onClose={() => setFloraOpen(false)} />
      )}
    </div>
  );
}

/**
 * Huella de lo que un RIVAL puede cambiar en una ubicación ajena: Héroes presentes (con sus
 * Objetos unidos, Poder robado y Menguar/Agrandar), Objetos de Destino sueltos y el bloqueo.
 * Si cambia durante el turno de otro jugador, es que te han hecho algo ahí (ver kingdomAlert).
 */
function kingdomLocSignature(state: GameState, player: PlayerState, locId: string): string {
  const ls = player.locationStates[locId];
  if (!ls) return '';
  const heroes = ls.heroCardInstIds.map(id => {
    const c = state.allCards[id];
    return `${id}:${(c?.attachedItemInstIds ?? []).join(',')}:${c?.storedPower ?? 0}:${c?.isShrunk ? 's' : ''}${c?.isEnlarged ? 'e' : ''}`;
  });
  const fateItems = ls.villainCardInstIds.filter(id => state.allCards[id]?.deck === 'FATE');
  return `${ls.isLocked ? 'L' : ''}|${heroes.join(';')}|${fateItems.join(',')}`;
}

/**
 * Huella COMPLETA de una ubicación (todo lo que puede cambiar en ella): cartas de Villano y de
 * Destino, Héroes (con Objetos unidos y estados), bloqueo y si el peón está ahí. Sirve para saber
 * dónde ha actuado la IA en cada paso de su turno (ver "Seguir el turno de la IA").
 */
function fullLocSignature(state: GameState, player: PlayerState, locId: string): string {
  const ls = player.locationStates[locId];
  if (!ls) return '';
  const card = (id: string) => {
    const c = state.allCards[id];
    return `${id}:${(c?.attachedItemInstIds ?? []).join(',')}:${c?.storedPower ?? 0}:${c?.isWicket ? 'w' : ''}${c?.isShrunk ? 's' : ''}${c?.isEnlarged ? 'e' : ''}`;
  };
  return `${player.pawnLocationId === locId ? 'P' : ''}|${ls.isLocked ? 'L' : ''}|${ls.villainCardInstIds.map(card).join(';')}|${ls.heroCardInstIds.map(card).join(';')}`;
}
