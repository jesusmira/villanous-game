// ─── Tipos del motor de IA basado en intenciones ─────────────────────────────────
// Arquitectura: Contexto (foto estructurada del estado) → Intenciones (universales +
// por villano, cada una con nombre y evaluate(ctx)) → Planificador (elige la intención
// del turno y busca la secuencia de acciones que mejor la sirve) → Auditor (registra
// qué se decidió y por qué).
import type { ActionType, CardInst, CardInstId, GameState, LocationId, PlayerId, PlayerState, VillainPlugin } from '../../types';
import type { OpponentProfile } from '../opponentModel';

// ─── Contexto ─────────────────────────────────────────────────────────────────────

export interface LocationSnapshot {
  id: LocationId;
  isLocked: boolean;
  /** Casillas de acción libres AHORA MISMO para el dueño de este reino, solo tiene sentido
   *  cuando el peón del dueño está en esta ubicación (fuera de ahí, ninguna casilla es usable
   *  este turno aunque exista en la definición). */
  availableSlotIndices: number[];
  heroCardInstIds: CardInstId[];
  villainCardInstIds: CardInstId[];
  heroStrength: number;
  allyStrength: number;
  /** false en ubicaciones con heroesNeverCoverSlots (p. ej. La Prisión de Jhon) — un héroe ahí
   *  no tapa ninguna ranura, así que colocarlo o quitarlo de ahí no cambia nada estructural. */
  blocksSlots: boolean;
}

export interface AIContext {
  state: GameState;
  playerId: PlayerId;
  player: PlayerState;
  plugin: VillainPlugin;
  opponent: PlayerState | null;
  oppPlugin: VillainPlugin | null;
  profile?: OpponentProfile;
  /** 0-100: progreso propio hacia la condición de victoria del villano. */
  ownProgress: number;
  /** 0-100: progreso del rival hacia SU condición de victoria. */
  oppProgress: number;
  locations: LocationSnapshot[];
  oppLocations: LocationSnapshot[];
  /** Cartas en mano que ya no aportan nada (ver VillainPlugin.deadCards + duplicados de Condición). */
  deadHandCardIds: CardInstId[];
  /** Memoria de partida — derivada de GameState (motor puro, sin estado mutable). */
  memory: MemorySummary;
  /** Lectura avanzada del rival: urgencia estimada y recursos disponibles. */
  oppThreat: OppThreatSummary;
  /** Planificación a 2-3 turnos (heurística de huecos restantes, no búsqueda exhaustiva) —
   *  turnos estimados para completar el objetivo de victoria propio. */
  turnsToGoalEstimate: number;
}

/** Memoria de partida — ver core/ai/intent/memory.ts para cómo se deriva de GameState. */
export interface MemorySummary {
  heroesEliminatedByMe: number;
  heroesEliminatedByOpp: number;
  cardsPlayedByMe: number;
  cardsPlayedByOpp: number;
}

/** Lectura avanzada del rival — heurística de huecos restantes, no búsqueda exhaustiva. */
export interface OppThreatSummary {
  /** null si no hay rival (no debería pasar en 1v1, pero el tipo lo contempla). */
  turnsToWinEstimate: number | null;
  alliesAvailableStrength: number;
  keyCardsInPlay: string[];
}

// ─── Intenciones ────────────────────────────────────────────────────────────────

export interface IntentionDef {
  id: string;
  name: string;
  /** Urgencia/prioridad de perseguir esta intención AHORA MISMO (mayor = más prioritaria) — se
   *  usa para elegir la intención del turno. Dos estilos posibles, distinguidos por `polarity`:
   *  "urgencia" (sube cuando hay un problema sin resolver, baja a 0 al resolverlo) o "logro"
   *  (sube cuando se avanza hacia el objetivo). Ambos son válidos para SELECCIONAR intención;
   *  la diferencia importa al puntuar acciones (ver `polarity`). */
  evaluate: (ctx: AIContext) => number;
  /**
   * +1 si evaluate() sube cuando el estado mejora ("logro" — p. ej. progreso de victoria: más
   * es mejor). −1 si evaluate() sube cuando hay una necesidad urgente sin resolver y BAJA al
   * resolverla ("urgencia" — p. ej. héroes bloqueando: menos es mejor). El puntuador de acciones
   * usa esto para que RESOLVER un problema urgente sume (no reste) puntos de alineación:
   * alineación = (evaluate(después) − evaluate(antes)) × polarity. Sin esto, vencer a un héroe
   * bloqueante que hacía urgente una intención "de urgencia" restaba puntos de golpe (la urgencia
   * cae a 0 al resolverse) — justo la trampa de gradiente que este campo evita.
   */
  polarity: 1 | -1;
  /** Categoría para el perfil de pesos dinámicos por villano (ver VillainWeightProfile más abajo
   *  y core/ai/intent/villainWeights.ts) — `chooseIntention()` multiplica `evaluate(ctx)` por
   *  `profile[categoria + 'Weight']` antes de comparar intenciones entre sí. */
  category: WeightCategory;
}

// ─── Perfil de pesos dinámicos por villano ─────────────────────────────────────────
// Capa multiplicativa por encima del motor de intenciones/puntuación ya existente (no sustituye
// ninguna lógica): cada intención y cada término de ActionScoreBreakdown que encaja con una de
// estas 7 categorías se multiplica por el peso correspondiente del VillainPlugin.aiWeights antes
// de sumarse — así un villano puede, sin código nuevo, priorizar más/menos una categoría entera
// (p. ej. Garfio con más peso en `fate`, ya que su búsqueda de Peter Pan depende de cavar su
// propio mazo de Destino). Pesos en 1.0 = comportamiento idéntico al de antes de esta capa
// (no-op, provable con el simulador).
export type WeightCategory =
  | 'objective' | 'heroRemoval' | 'fate' | 'power' | 'combo' | 'pressure' | 'locationValue';

export interface VillainWeightProfile {
  objectiveWeight: number;
  heroRemovalWeight: number;
  fateWeight: number;
  powerWeight: number;
  comboWeight: number;
  pressureWeight: number;
  /** OJO: `computeLocationValue()` (locationValue.ts) no está conectado a NINGUNA decisión hoy —
   *  dos intentos anteriores de usarla (preordenado de destino, desempate) empeoraron el
   *  simulador y se revirtieron (ver memoria project_locationvalue_calibration_failed). Este peso
   *  existe para completar el perfil de 7 categorías pedido, pero no tiene ningún efecto
   *  observable en el juego mientras esa señal siga sin conectarse a una decisión real. */
  locationValueWeight: number;
}

export interface ScoredIntention extends IntentionDef {
  score: number;
}

// ─── Amenazas estructurales ─────────────────────────────────────────────────────────
// Generaliza un patrón que aparecía reinventado por villano (héroe único que bloquea el
// camino a la victoria de Maléfica/Garfio/Jhon, cada uno con su propia penalización a mano) en
// un mecanismo declarativo: cada VillainPlugin lista sus amenazas, y el motor común
// (structuralThreats.ts) se encarga de puntuarlas — tanto la penalización de "sigue viva" (para
// usar dentro de la intención propia del villano) como el bono estructural de vencerla/acercarse
// (independiente de la intención elegida ese turno, en actionScoring.ts).
export interface StructuralThreatDef {
  id: string;
  /** True si el héroe `heroId` cuenta como esta amenaza. */
  isThreatHero: (state: GameState, heroId: CardInstId) => boolean;
  /** Filtro opcional de ubicaciones donde la amenaza sigue siendo relevante (p. ej. Maléfica:
   *  una ubicación ya maldita deja de contar aunque el héroe siga ahí). Por defecto, todas. */
  locationStillRelevant?: (ctx: AIContext, locId: LocationId) => boolean;
  /** Amenaza "de hueco de fuerza" — se vence acumulando Aliados >= Fuerza del héroe (Primavera de
   *  Maléfica, Burla/Tic Tac de Garfio). Habilita tanto la penalización por ubicación bloqueada
   *  como el bono estructural de vencer/acercarse. Omitir para amenazas binarias o por recurso
   *  (ver `fixedPenaltyWhileAlive`/`scaledPenalty`). */
  strengthGap?: {
    basePenalty: number;
    perRemaining: number;
    vanquishBonus: number;
    approachBonusPerUnit: number;
  };
  /** Penalización fija mientras exista al menos un héroe de esta amenaza en el reino — amenaza
   *  binaria, no se "invierte" contra ella con Aliados (Robin Hood/Rey Ricardo de Jhon). */
  fixedPenaltyWhileAlive?: number;
  /** Bono estructural por VENCER (VANQUISH) a un héroe de esta amenaza — equivalente al
   *  `vanquishBonus` de `strengthGap`, pero para amenazas binarias/por recurso. Sin esto,
   *  `computeStructuralThreatBonus` no premiaba nunca acumular Fuerza contra una amenaza
   *  `fixedPenaltyWhileAlive` (p. ej. Alicia de la Reina de Corazones): la penalización subía la
   *  urgencia de la intención propia mientras vivía, pero ningún término independiente empujaba a
   *  gastar una acción real en derrotarla. */
  fixedVanquishBonus?: number;
  /** Penalización escalada por una cantidad propia del héroe, sumada sobre todos los héroes de
   *  esta amenaza presentes (Poder retenido por Little John). */
  scaledPenalty?: (state: GameState, heroId: CardInstId) => number;
}

/** Versión serializable de ScoredIntention (sin la función `evaluate`) — TurnAudit cruza el
 *  límite del Web Worker vía postMessage, que no puede clonar funciones (DataCloneError). */
export interface IntentionSummary {
  id: string;
  name: string;
  score: number;
  polarity: 1 | -1;
}

// ─── Acciones candidatas ──────────────────────────────────────────────────────────

export type ActionKind = ActionType | 'PAY_TO_DISCARD';

/**
 * Regla del manual de juego de un villano (ver playbook.ts): una jugada que se hace SIEMPRE que
 * sea posible, sin pasar por la suma de pesos. Si varias reglas aplican, gana la de mayor
 * `priority`; entre varias jugadas de la misma regla, la mejor puntuada.
 */
/**
 * Plan de cierre del villano (2026-12-09): cómo se remata la partida. Trazas IA-vs-IA de 30-50
 * rondas mostraron a la Reina con el Reino cubierto en la ronda 6 pero 0 de Poder para "Efectúa
 * el tiro" (cuesta 4) durante 8 turnos, hasta descartarlo; y a Juan gastando de 9 a 0 de Poder
 * en Aliados y Condiciones con 20 como objetivo. En fase de cierre el manual común manda ganar
 * Poder, prohíbe gastarlo por debajo del objetivo y nunca descarta la carta de cierre.
 */
export interface ClosingPlan {
  /** Poder que hay que reunir para cerrar, o null si aún no se está en fase de cierre. */
  powerTarget: (state: GameState, me: PlayerId) => number | null;
  /** La carta que remata: nunca se descarta (esté o no en fase de cierre). */
  isClosingCard?: (card: CardInst) => boolean;
  /** Gastos que se permiten aunque dejen el Poder por debajo del objetivo (p. ej. reforzar). */
  allowSpend?: (before: GameState, cand: ScoredAction, me: PlayerId) => boolean;
}

/** ¿Le estorba de verdad este Héroe (de su propio mazo de Destino) al villano `me`? Los que no,
 *  solo tapan casillas: se ignoran salvo que tapen una que se necesita (ver playbook.ts). */
export type HeroMatters = (state: GameState, hero: CardInst, me: PlayerId) => boolean;

export interface PlaybookRule {
  id: string;
  /** Texto legible para el registro de depuración ("Carta clave: Mapa de Nunca Jamás"). */
  name: string;
  /** Mayor primero. ≥ PLAYBOOK_STEERS_MOVE (playbook.ts) también decide a dónde moverse. */
  priority: number;
  /** ¿Es esta jugada candidata la que pide la regla? `before` = estado antes de hacerla; la
   *  candidata trae su estado resultante (`cand.resultState`) y su puntuación (`cand.breakdown`). */
  matches: (before: GameState, cand: ScoredAction, me: PlayerId) => boolean;
}

/**
 * Arquetipo de juego de un villano (lenguaje de juegos de cartas, propuesta del usuario
 * 2026-12-05). Decide cómo se comportan unas reglas comunes del manual (ver playbook.ts):
 * - aggro / combo: cicla la mano (descarta todo lo que no sea una carta clave), solo pelea contra
 *   Héroes que de verdad estorban y guarda el Destino para cuando el rival se acerca a ganar.
 * - control: Destino siempre que pueda tapar una casilla de Destino del rival.
 * - midrange: sin reglas extra (decide la puntuación).
 */
export type Archetype = 'aggro' | 'combo' | 'control' | 'midrange';

export interface ActionCandidate {
  kind: ActionKind;
  slotIdx?: number;
  label: string;
  resultState: GameState;
  /** Acción de mera reubicación (mover objeto/aliado/héroe) — candidata a la penalización
   *  "mover sin abrir opciones nuevas". */
  isRepositioning: boolean;
  /** Carta jugada, solo para candidatas PLAY_CARD — permite identificar qué carta concreta es
   *  sin tener que inferirlo del `label` o diferenciar la mano antes/después. */
  cardInstId?: CardInstId;
}

export interface ActionScoreBreakdown {
  progress: number;
  enemyImpact: number;
  economy: number;
  handSynergy: number;
  victoryPrep: number;
  intentionAlignment: number;
  /** Presión acumulada: valor de colocar un héroe rival (vía Destino) donde más estorbe —
   *  bloqueo de ranuras + sinergia con otros héroes ya colocados + debilidad estructural del
   *  rival ante héroes + coste de quitarlo. 0 para acciones que no colocan un héroe rival. */
  pressureScore: number;
  /** Colocación inteligente de Aliados: cuánto mejora el encaje Aliado↔héroe presente
   *  (independiente de la intención elegida — un Aliado bien puesto vale por sí solo). */
  allyPlacement: number;
  /** Bono estructural fijo por jugar una carta de búsqueda hacia el objetivo mientras aún no se
   *  ha encontrado (p. ej. Rival Digno/Démosles un susto de Garfio buscando a Peter Pan) — fijo
   *  porque el `resultState` de estas cartas puede depender de una tirada aleatoria interna
   *  (corte de mazo), y puntuar solo por ese muestreo puntual las infravalora la mitad de las
   *  veces por pura mala suerte. 0 para cualquier otra candidata. */
  searchBonus: number;
  /** Desglose de `searchBonus` por ajuste concreto de carta/sinergia (solo los distintos de 0),
   *  para el registro de depuración. No se suma aparte: ya está incluido en `searchBonus`. */
  cardAdjustments?: Record<string, number>;
  uselessPenalty: number;
  total: number;
}

export interface ScoredAction extends ActionCandidate {
  breakdown: ActionScoreBreakdown;
}

// ─── Auditoría ─────────────────────────────────────────────────────────────────────

export interface AuditedAction {
  label: string;
  total: number;
  /** true si esta acción se eligió principalmente por la CONTINUACIÓN que habilita (su propio
   *  delta era mediocre/negativo, pero abre una secuencia de más valor) — combo detectado por el
   *  propio rollout recursivo, no una lista de combos hardcodeada. */
  isCombo?: boolean;
  /** Regla del manual de juego que decidió esta acción (si la hubo, ver playbook.ts). */
  rule?: string;
}

/** Una colocación de héroe rival vía Destino con presión acumulada > 0 (ver `pressureScore` en
 *  ActionScoreBreakdown) — resumen de auditoría, no un cálculo nuevo. */
export interface PressurePlacement {
  label: string;
  pressureScore: number;
}

/** Resumen riesgo-beneficio del turno: suma de los términos POSITIVOS (beneficio) y NEGATIVOS
 *  (riesgo, en valor absoluto) de `ActionScoreBreakdown` a lo largo de todas las acciones
 *  tomadas — no es una escala nueva, solo agrupa lo que `scoreAction()` ya calculaba término a
 *  término. */
export interface RiskBenefitSummary {
  benefit: number;
  risk: number;
}

export interface TurnAudit {
  playerId: PlayerId;
  villainId: string;
  roundNumber: number;
  intentionScores: IntentionSummary[];
  chosenIntention: IntentionSummary;
  actionsTaken: AuditedAction[];
  ignoredAlternatives: AuditedAction[];
  ruleErrors: string[];
  turnScoreAchieved: number;
  turnScoreOptimal: number;
  /** Planificación a 2-3 turnos (ver AIContext.turnsToGoalEstimate), fotografiada al elegir la
   *  intención del turno — informativo, no influye en la decisión. */
  turnsToGoalEstimate: number;
  /** Héroes rivales colocados este turno vía Destino con presión acumulada > 0. */
  pressureSummary: PressurePlacement[];
  riskBenefit: RiskBenefitSummary;
  /** Protocolo pre-turno en texto (regla de la guía, filtro de mano, evaluación de la partida,
   *  a dónde se movió y qué hizo). Solo informativo, para leer las partidas exportadas. */
  pensamiento?: {
    regla: string;
    mano: string;
    evaluacion: string;
    muevoA: string;
    acciones: string[];
  };
}
