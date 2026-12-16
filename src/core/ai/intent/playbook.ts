// ─── Manual de juego (reglas básicas por villano) ─────────────────────────────────
//
// Capa por DELANTE de la puntuación por pesos: cada villano declara en su plugin
// (`VillainPlugin.playbook`) unas pocas jugadas que se hacen siempre que sean posibles — su carta
// clave, sus combos, vencer a los héroes que de verdad le frenan. Si ninguna regla aplica, la IA
// decide como siempre (puntuación + simulación).
//
// Por qué: con solo pesos, cada ajuste movía todo lo demás y obligaba a medir todos los
// emparejamientos; además, jugadas obvias se perdían (Garfio dejaba pasar el Mapa el 85 % de los
// turnos en que podía pagarlo). Una regla es legible, se prueba con una situación concreta y no
// toca a las demás. Añadir un villano = escribir su manual.
//
// Las reglas comparan el estado antes/después de cada jugada candidata (ya simulada por el
// motor), así que no dependen de cómo se genera la jugada: jugar, activar, mover o Vencer.

import { ActionType, CardType } from '../../types';
import type { CardInst, GameState, PlayerId, PlayerState, VillainId } from '../../types';
import { getPlugin } from '../../villains/registry';
import { getEffectiveStrength, getPlayer } from '../../engine/stateHelpers';
import { getCoveredSlotIndices } from '../../engine/slotHelpers';
import { raceStatus } from './race';
import { getDeadHandCards } from './context';
import type { Archetype, PlaybookRule, ScoredAction } from './types';

/** Reglas de al menos esta prioridad también deciden a qué ubicación moverse (para poder
 *  hacerlas); las de menos solo se aplican si se llega a una ubicación donde se puedan hacer. */
export const PLAYBOOK_STEERS_MOVE = 80;

/** true = todos los villanos usan su manual; false = ninguno; lista = solo esos (la prueba
 *  rápida mide un villano con manual contra un rival de referencia sin él). */
let enabled: boolean | VillainId[] = true;
export function setPlaybookEnabled(v: boolean | VillainId[]): void { enabled = v; }
export function isPlaybookEnabled(villainId: VillainId): boolean {
  return enabled === true || (Array.isArray(enabled) && enabled.includes(villainId));
}

/** Progreso del rival (0-100) desde el que la regla "frenar al rival" manda hacer Destino. Es
 *  independiente de la alerta de carrera (race.ts, 70 %), que además simula si gana ya. */
export const playbookOptions: {
  stopRivalFrom: number;
  /** Arquetipo forzado por villano (la prueba rápida lo usa para medir con/sin): `null` lo apaga,
   *  ausente usa el del plugin (VillainPlugin.archetype). */
  archetypeOverride: Partial<Record<VillainId, Archetype | null>>;
} = { stopRivalFrom: 70, archetypeOverride: {} };

/** Arquetipo vigente del villano (ver Archetype). */
export function archetypeOf(villainId: VillainId): Archetype | undefined {
  const o = playbookOptions.archetypeOverride;
  if (villainId in o) return o[villainId] ?? undefined;
  return getPlugin(villainId).archetype;
}

const isFast = (a: Archetype | undefined) => a === 'aggro' || a === 'combo';

// ─── Reglas comunes a todos los villanos ───────────────────────────────────────────

const UNIVERSAL_RULES: PlaybookRule[] = [
  {
    // Ninguna regla puede impedir una jugada que gana la partida ya.
    id: 'ganar-ya',
    name: 'Ganar la partida ahora',
    priority: 1000,
    matches: (_before, cand, me) => cand.resultState.winner === me,
  },
  {
    // Si el rival está cerca de ganar (≥ RACE_ALERT_PROGRESS de su objetivo; Juan con 14+
    // Monedas), hacer Destino: la mejor resolución puntuada (le quita Poder, pone el Héroe que más
    // le estorba…). Prioridad 92: por encima de avanzar el objetivo propio (Maldición, Postigo,
    // 90), por debajo de las cartas que ganan o abren la victoria (100). ≥ 80: también lleva el
    // peón a una ubicación con Destino. (Pedido por el usuario, 2026-12-03.)
    id: 'frenar-rival',
    name: 'Frenar al rival: Destino cuando está cerca de ganar',
    priority: 92,
    matches: (before, cand, me) => cand.kind === ActionType.FATE && raceStatus(before, me).opp >= playbookOptions.stopRivalFrom,
  },
  {
    // Destino que pone un Héroe tapando una casilla de Destino del rival: tendrá menos ocasiones
    // de hacerte Destino a ti (táctica del usuario, 2026-12-04). Prioridad baja (60): solo cuando
    // no hay nada de más prioridad; < 80, no decide a dónde mover el peón.
    id: 'tapar-destino',
    name: 'Destino que tapa una casilla de Destino del rival',
    priority: 60,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.FATE) return false;
      const rival = before.players.find(p => p.id !== me);
      return !!rival && openFateSlots(cand.resultState, rival.id) < openFateSlots(before, rival.id);
    },
  },
];

// ─── Reglas por arquetipo ──────────────────────────────────────────────────────────
//
// Lo que hacía el jugador humano en sus partidas ganadas con Maléfica (2026-12-04/05) y lo que
// dice la guía de arquetipos que pasó el usuario: ciclar la mano sin miedo y no gastar Aliados ni
// acciones en Héroes que no tapan nada que se vaya a usar.

/** Cartas de la mano de `me` que el arquetipo considera clave (no se descartan al ciclar). */
function keepers(s: GameState, me: PlayerId): Set<string> {
  const p = getPlayer(s, me);
  const keep = getPlugin(p.villainId).archetypeKeep;
  const dead = new Set(getDeadHandCards(s, me));
  return new Set(p.handInstIds.filter(id => {
    const c = s.allCards[id];
    if (!c) return false;
    return keep ? keep(s, c, me) : !dead.has(id);
  }));
}

/** ¿Descarta esta candidata exactamente todas las cartas no clave de la mano (y son ≥ minToss)? */
function cyclesHand(before: GameState, cand: ScoredAction, me: PlayerId, minToss: number): boolean {
  if (cand.kind !== ActionType.DISCARD) return false;
  const hand = getPlayer(before, me).handInstIds;
  const after = new Set(getPlayer(cand.resultState, me).handInstIds);
  const discarded = hand.filter(id => !after.has(id));
  const keep = keepers(before, me);
  const toss = hand.filter(id => !keep.has(id));
  return toss.length >= minToss && discarded.length === toss.length && discarded.every(id => !keep.has(id));
}

const ARCHETYPE_CYCLE: PlaybookRule = {
  // Ciclar: descartar de una vez TODAS las cartas que no son clave (ni más ni menos). Por
  // debajo de las reglas del villano y de jugar su objetivo; < 80, no decide el movimiento.
  id: 'arq-ciclar',
  name: 'Arquetipo: ciclar la mano (descartar todo lo que no es clave)',
  priority: 70,
  matches: (before, cand, me) => cyclesHand(before, cand, me, 1),
};

/** Tipos de casilla que a un villano rápido le compensa destapar venciendo a un Héroe. */
const FAST_VALUED_SLOTS: string[] = [ActionType.GAIN_POWER, ActionType.PLAY_CARD, ActionType.DISCARD];

const ARCHETYPE_NO_IDLE_FIGHT: PlaybookRule = {
  // Pelear solo si compensa: Vencer está prohibido salvo que (a) una regla del villano lo pida
  // (Primavera), (b) el Héroe sea una amenaza estructural, (c) dé Poder (Rueca) o (d) destape una
  // casilla de Ganar Poder, Jugar o Descartar.
  id: 'arq-no-pelear-por-pelear',
  name: 'Arquetipo: no vencer Héroes que no tapan nada útil',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.VANQUISH) return false;
    const plugin = getPlugin(getPlayer(before, me).villainId);
    if ((plugin.playbook ?? []).some(r => r.matches(before, cand, me))) return false;
    const gone = removedHeroes(before, cand, me);
    if (gone.some(h => (plugin.structuralThreats ?? []).some(t => t.isThreatHero(before, h.instId)))) return false;
    if (getPlayer(cand.resultState, me).power > getPlayer(before, me).power) return false;
    for (const h of gone) {
      const loc = h.locationId;
      if (!loc) continue;
      const locDef = plugin.locations.find(l => l.id === loc);
      const after = new Set(getCoveredSlotIndices(cand.resultState, me, loc));
      const freed = getCoveredSlotIndices(before, me, loc).filter(i => !after.has(i));
      if (freed.some(i => FAST_VALUED_SLOTS.includes(locDef?.actions[i]?.type ?? ''))) return false;
    }
    return true;
  },
};

/** Casillas que compensa destapar venciendo a un Héroe irrelevante. */
const USEFUL_SLOTS: string[] = [
  ActionType.GAIN_POWER, ActionType.PLAY_CARD, ActionType.ACTIVATE_CARD, ActionType.DISCARD,
  // Vencer: Garfio necesita la del Jolly Roger para derrotar a Peter Pan.
  ActionType.VANQUISH,
];

const NO_IRRELEVANT_FIGHT: PlaybookRule = {
  // Héroes irrelevantes (VillainPlugin.heroMatters, 2026-12-10): partida real del usuario con la
  // Reina, ganada en la ronda 9 sin derrotar a ninguno de los 5 Héroes que tenía en el Reino.
  // Gastar Aliados en vencerlos solo retrasa el objetivo. Se permite si alguno de los vencidos
  // estorba de verdad, si lo pide una regla del villano, si da Poder o si destapa una casilla útil.
  id: 'no-pelear-irrelevantes',
  name: 'No vencer Héroes que no estorban',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.VANQUISH || cand.resultState.winner === me) return false;
    const plugin = getPlugin(getPlayer(before, me).villainId);
    const matters = plugin.heroMatters;
    if (!matters) return false;
    const gone = removedHeroes(before, cand, me);
    if (gone.length === 0 || gone.some(h => matters(before, h, me))) return false;
    if (villainRuleWants(before, cand, me)) return false;
    if (getPlayer(cand.resultState, me).power > getPlayer(before, me).power) return false;
    for (const h of gone) {
      const loc = h.locationId;
      if (!loc) continue;
      const locDef = plugin.locations.find(l => l.id === loc);
      const after = new Set(getCoveredSlotIndices(cand.resultState, me, loc));
      const freed = getCoveredSlotIndices(before, me, loc).filter(i => !after.has(i));
      if (freed.some(i => USEFUL_SLOTS.includes(locDef?.actions[i]?.type ?? ''))) return false;
    }
    return true;
  },
};

const NEVER_DISCARD_KEY: PlaybookRule = {
  // Nunca descartar una carta clave del villano (VillainPlugin.archetypeKeep), salvo que esté
  // muerta (deadCards: p. ej. Maldiciones de sobra). Va para todos los villanos que declaren sus
  // cartas clave, con o sin arquetipo. Partida real (2026-12-09): Maléfica descartó El Cuervo en
  // la ronda 1 y un Fuego Verde con 2 ubicaciones sin maldecir — la generación de descartes
  // prueba todos los subconjuntos de la mano y a veces mete una carta clave en el lote.
  id: 'no-descartar-clave',
  name: 'No descartar cartas clave',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.DISCARD) return false;
    const p = getPlayer(before, me);
    const keep = getPlugin(p.villainId).archetypeKeep;
    if (!keep) return false;
    const after = new Set(getPlayer(cand.resultState, me).handInstIds);
    const dead = new Set(getDeadHandCards(before, me));
    return p.handInstIds.some(id => !after.has(id) && !dead.has(id) && before.allCards[id] && keep(before, before.allCards[id], me));
  },
};

// ─── Sentido común (texto de "oponente experto" del usuario, 2026-12-09) ─────────────
//
// "Las acciones son opcionales", "no compres Aliados basura", "gestiona el Poder". En la partida
// real del 2026-12-09 Maléfica jugó ~7 Aliados que nunca lucharon, los movía entre ubicaciones
// sin Héroes y nunca juntaba 3 de Poder para Forma de Dragón o Fuego Verde.

/** ¿Alguna regla propia del villano pide esta jugada? Entonces el sentido común no la veta. */
const villainRuleWants = (before: GameState, cand: ScoredAction, me: PlayerId) =>
  (getPlugin(getPlayer(before, me).villainId).playbook ?? []).some(r => r.matches(before, cand, me));

/** Fuerza total de los Aliados de `me` en una ubicación. */
function allyStrengthAt(s: GameState, me: PlayerId, loc: string): number {
  const ls = getPlayer(s, me).locationStates[loc];
  if (!ls) return 0;
  return ls.villainCardInstIds
    .filter(id => s.allCards[id]?.cardType === CardType.ALLY)
    .reduce((n, id) => n + getEffectiveStrength(s, id), 0);
}

/** Héroes del Reino de `me` que sus Aliados de esa ubicación todavía no pueden vencer. */
function unbeatenHeroes(s: GameState, me: PlayerId): number {
  let n = 0;
  for (const [loc, ls] of Object.entries(getPlayer(s, me).locationStates)) {
    const have = allyStrengthAt(s, me, loc);
    n += ls.heroCardInstIds.filter(h => getEffectiveStrength(s, h) > have).length;
  }
  return n;
}

const NO_JUNK_ALLY: PlaybookRule = {
  // No jugar un Aliado sin plan: si no hay Héroes en el Reino, o los Aliados que ya hay bastan
  // para vencerlos a todos, el Aliado es Poder tirado.
  id: 'no-aliado-sin-plan',
  name: 'Sentido común: no jugar Aliados sin Héroe al que vencer',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.PLAY_CARD || playedCard(before, cand)?.cardType !== CardType.ALLY) return false;
    if (villainRuleWants(before, cand, me)) return false;
    return unbeatenHeroes(before, me) === 0;
  },
};

const NO_IDLE_MOVE: PlaybookRule = {
  // Mover un Aliado a una ubicación sin Héroes no hace nada (las acciones son opcionales).
  id: 'no-mover-por-mover',
  name: 'Sentido común: no mover Aliados a donde no hay Héroes',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.MOVE_ITEM_ALLY) return false;
    if (villainRuleWants(before, cand, me)) return false;
    const where = (s: GameState) => {
      const m = new Map<string, string>();
      for (const [loc, ls] of Object.entries(getPlayer(s, me).locationStates))
        for (const id of ls.villainCardInstIds) m.set(id, loc);
      return m;
    };
    const was = where(before);
    for (const [id, loc] of where(cand.resultState)) {
      if (was.get(id) === loc || before.allCards[id]?.cardType !== CardType.ALLY) continue;
      if ((getPlayer(cand.resultState, me).locationStates[loc]?.heroCardInstIds.length ?? 0) === 0) return true;
    }
    return false;
  },
};

const SAVE_FOR_KEY: PlaybookRule = {
  // Ahorrar para la carta clave: si en la mano hay una carta clave que aún no se puede pagar, no
  // gastar Poder en cartas que no son clave (las clave y las gratis, sí).
  id: 'ahorrar-para-clave',
  name: 'Sentido común: ahorrar Poder para una carta clave',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.PLAY_CARD) return false;
    const p = getPlayer(before, me);
    if (!getPlugin(p.villainId).archetypeKeep) return false;
    const card = playedCard(before, cand);
    if (!card || p.power - getPlayer(cand.resultState, me).power <= 0) return false;
    const keep = keepers(before, me);
    if (keep.has(card.instId) || villainRuleWants(before, cand, me)) return false;
    return [...keep].some(id => id !== card.instId && (before.allCards[id]?.baseCost ?? 0) > p.power);
  },
};

// ─── Plan de cierre (VillainPlugin.closing, 2026-12-09) ─────────────────────────────

/** Poder objetivo de la fase de cierre de `me`, o null si no está cerrando. */
function closingTarget(s: GameState, me: PlayerId): number | null {
  return getPlugin(getPlayer(s, me).villainId).closing?.powerTarget(s, me) ?? null;
}

const CLOSE_GAIN: PlaybookRule = {
  // Cerrando y sin el Poder necesario: Ganar Poder. Prioridad 88 (≥ 80): también lleva el peón
  // a una ubicación con Ganar Poder. Por debajo del objetivo propio (90) y de frenar al rival (92).
  id: 'cierre-ganar',
  name: 'Cierre: ganar el Poder que falta para rematar',
  priority: 88,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.GAIN_POWER) return false;
    const target = closingTarget(before, me);
    return target !== null && getPlayer(before, me).power < target;
  },
};

const CLOSE_NO_SPEND: PlaybookRule = {
  // Cerrando: no gastar Poder si queda por debajo del objetivo, salvo la carta de cierre, un
  // gasto que el villano permita (reforzar) o una regla propia del villano.
  id: 'cierre-no-gastar',
  name: 'Cierre: no gastar el Poder que hace falta para rematar',
  priority: 0,
  matches: (before, cand, me) => {
    const target = closingTarget(before, me);
    if (target === null || cand.resultState.winner === me) return false;
    const pow = getPlayer(before, me).power;
    const after = getPlayer(cand.resultState, me).power;
    if (after >= pow || after >= target) return false;
    const closing = getPlugin(getPlayer(before, me).villainId).closing!;
    const card = playedCard(before, cand);
    if (card && closing.isClosingCard?.(card)) return false;
    if (closing.allowSpend?.(before, cand, me)) return false;
    return !villainRuleWants(before, cand, me);
  },
};

const CLOSE_KEEP_CARD: PlaybookRule = {
  // La carta de cierre no se descarta nunca.
  id: 'cierre-no-descartar',
  name: 'Cierre: no descartar la carta que remata',
  priority: 0,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.DISCARD) return false;
    const isClosing = getPlugin(getPlayer(before, me).villainId).closing?.isClosingCard;
    if (!isClosing) return false;
    const after = new Set(getPlayer(cand.resultState, me).handInstIds);
    const dead = new Set(getDeadHandCards(before, me));
    return getPlayer(before, me).handInstIds
      .some(id => !after.has(id) && !dead.has(id) && before.allCards[id] && isClosing(before.allCards[id]));
  },
};

const GAIN_RESERVE: PlaybookRule = {
  // Ganar Poder de 2+ mientras no se llega a la reserva del villano (VillainPlugin.powerReserve).
  // Sale de dos partidas (2026-12-10/11): la Reina humana ganó en la ronda 9 haciendo Ganar Poder
  // 7 de 9 turnos; Maléfica IA pasó 16 turnos con 0-1 de Poder yendo a ubicaciones de Ganar 1.
  // Prioridad 81 (≥ 80): también lleva el peón a una ubicación donde se pueda; entre varias, el
  // planificador elige la de más valor (la que más Poder da). Por debajo de objetivo y cierre.
  id: 'ganar-reserva',
  name: 'Plan: Ganar Poder (2+) hasta la reserva del villano',
  priority: 81,
  matches: (before, cand, me) => {
    if (cand.kind !== ActionType.GAIN_POWER) return false;
    const reserve = getPlugin(getPlayer(before, me).villainId).powerReserve;
    const pow = getPlayer(before, me).power;
    return !!reserve && pow < reserve(before, me) && getPlayer(cand.resultState, me).power - pow >= 2;
  },
};

function archetypeRules(villainId: VillainId): PlaybookRule[] {
  return [
    ...(getPlugin(villainId).closing ? [CLOSE_GAIN] : []),
    ...(getPlugin(villainId).powerReserve ? [GAIN_RESERVE] : []),
    // 'arq-ciclar-mover' (ir a descartar como destino del turno) quitada 2026-12-15: el usuario
    // pidió no ir a descartar siempre, sino usar las cartas que sirven. Con ella, en la ronda 1
    // Maléfica iba al Bosque y descartaba El Cuervo antes de Ganar Poder, no tapaba el Destino
    // del rival y no salía de un callejón sin Poder (3 situaciones de prueba rotas).
    ...(isFast(archetypeOf(villainId)) ? [ARCHETYPE_CYCLE] : []),
  ];
}

function archetypeAvoid(villainId: VillainId): PlaybookRule[] {
  const closing = getPlugin(villainId).closing ? [CLOSE_NO_SPEND, CLOSE_KEEP_CARD] : [];
  return [
    NEVER_DISCARD_KEY,
    NO_IRRELEVANT_FIGHT,
    // Ahorrar para la carta clave: para todo villano que declare sus cartas clave (la regla se
    // desactiva sola sin archetypeKeep). Traza 2026-12-11: Maléfica gastaba en Aliados con
    // Maldiciones impagables en la mano.
    SAVE_FOR_KEY,
    ...closing,
    ...(isFast(archetypeOf(villainId)) ? [ARCHETYPE_NO_IDLE_FIGHT, NO_JUNK_ALLY, NO_IDLE_MOVE] : []),
  ];
}

// ─── Protocolo de "pensamiento" (auditoría legible del turno) ──────────────────────

export interface TurnThought {
  regla: string;
  mano: string;
  evaluacion: string;
}

/** Los tres pasos del protocolo pre-turno, en texto: qué manda la guía, qué cartas son clave y
 *  cuáles basura, y cómo va la partida. Solo informativo (TurnAudit.pensamiento). */
export function describeThought(
  before: GameState, me: PlayerId, rulesUsed: string[], intention: string,
): TurnThought {
  const p = getPlayer(before, me);
  const plugin = getPlugin(p.villainId);
  const keep = keepers(before, me);
  const name = (id: string) => before.allCards[id]?.name ?? id;
  const kept = p.handInstIds.filter(id => keep.has(id)).map(name);
  const junk = p.handInstIds.filter(id => !keep.has(id)).map(name);
  const race = raceStatus(before, me);
  const heroes = Object.values(p.locationStates).reduce((n, ls) => n + ls.heroCardInstIds.length, 0);
  const arch = archetypeOf(p.villainId);
  return {
    regla: rulesUsed.length
      ? `Manual: ${[...new Set(rulesUsed)].join('; ')}`
      : `Ninguna regla del manual aplica; decide la puntuación (intención: ${intention})`,
    mano: `Clave: ${kept.join(', ') || '—'} · Basura: ${junk.join(', ') || '—'} · Poder ${p.power}`,
    evaluacion: `Objetivo: ${plugin.getWinProgress(before, p)} · mi progreso ${Math.round(race.own)} % · rival ${Math.round(race.opp)} %`
      + ` · ${heroes} Héroe(s) en mi Reino (${unbeatenHeroes(before, me)} sin Aliados que los venzan)`
      + `${arch ? ` · arquetipo ${arch}` : ''}`,
  };
}

/** Casillas de Destino del jugador que no están tapadas por Héroes. */
export function openFateSlots(s: GameState, playerId: PlayerId): number {
  const p = getPlayer(s, playerId);
  return getPlugin(p.villainId).locations.reduce((n, loc) => {
    const covered = getCoveredSlotIndices(s, playerId, loc.id);
    return n + loc.actions.filter((a, i) => a.type === ActionType.FATE && !covered.includes(i)).length;
  }, 0);
}

/** Quita las candidatas que el manual del villano prohíbe (`playbookAvoid`). */
export function filterAvoided(state: GameState, me: PlayerId, candidates: ScoredAction[]): ScoredAction[] {
  const villainId = getPlayer(state, me).villainId;
  if (!isPlaybookEnabled(villainId)) return candidates;
  const avoid = [...(getPlugin(villainId).playbookAvoid ?? []), ...archetypeAvoid(villainId)];
  if (avoid.length === 0) return candidates;
  return candidates.filter(c => !avoid.some(r => r.matches(state, c, me)));
}

/** ¿Prohíbe el manual llegar de `state` a `after`? Para jugadas que no pasan por la lista de
 *  candidatas, como la acción del Cuervo antes de mover. */
export function violatesAvoid(state: GameState, after: GameState, me: PlayerId, kind: ScoredAction['kind']): boolean {
  const villainId = getPlayer(state, me).villainId;
  if (!isPlaybookEnabled(villainId)) return false;
  const avoid = [...(getPlugin(villainId).playbookAvoid ?? []), ...archetypeAvoid(villainId)];
  if (avoid.length === 0) return false;
  const pseudo: ScoredAction = {
    kind, label: '', resultState: after, isRepositioning: false,
    breakdown: {
      progress: 0, enemyImpact: 0, economy: 0, handSynergy: 0, victoryPrep: 0, intentionAlignment: 0,
      pressureScore: 0, allyPlacement: 0, searchBonus: 0, uselessPenalty: 0, total: 0,
    },
  };
  return avoid.some(r => r.matches(state, pseudo, me));
}

/** La regla de mayor prioridad que aplica a alguna candidata, y su mejor candidata. */
export function pickByPlaybook(
  state: GameState, me: PlayerId, candidates: ScoredAction[],
): { cand: ScoredAction; rule: PlaybookRule } | null {
  const villainId = getPlayer(state, me).villainId;
  if (!isPlaybookEnabled(villainId)) return null;
  const rules = [...UNIVERSAL_RULES, ...archetypeRules(villainId), ...(getPlugin(villainId).playbook ?? [])]
    // Aggro / combo: el Destino se guarda para cuando el rival se acerca (regla frenar-rival).
    .filter(r => !(r.id === 'tapar-destino' && isFast(archetypeOf(villainId))));
  let best: { cand: ScoredAction; rule: PlaybookRule } | null = null;
  for (const rule of rules) {
    if (best && rule.priority <= best.rule.priority) continue;
    let pick: ScoredAction | null = null;
    for (const c of candidates) {
      if (!rule.matches(state, c, me)) continue;
      if (!pick || c.breakdown.total > pick.breakdown.total) pick = c;
    }
    if (pick) best = { cand: pick, rule };
  }
  return best;
}

// ─── Ayudas para escribir reglas ───────────────────────────────────────────────────

/** Carta jugada por una candidata PLAY_CARD (o undefined). */
export function playedCard(before: GameState, cand: ScoredAction): CardInst | undefined {
  return cand.cardInstId ? before.allCards[cand.cardInstId] : undefined;
}

/** ¿La candidata juega una carta cuyo defId empieza por `prefix`? */
export function playsCard(before: GameState, cand: ScoredAction, prefix: string): boolean {
  return playedCard(before, cand)?.defId.startsWith(prefix) ?? false;
}

/** Héroes del Reino de `me` que estaban antes y ya no están (derrotados o descartados). */
export function removedHeroes(before: GameState, cand: ScoredAction, me: PlayerId): CardInst[] {
  const heroIds = (p: PlayerState) => Object.values(p.locationStates).flatMap(ls => ls.heroCardInstIds);
  const after = new Set(heroIds(getPlayer(cand.resultState, me)));
  return heroIds(getPlayer(before, me)).filter(id => !after.has(id)).map(id => before.allCards[id]).filter(Boolean);
}

/** Nº de ubicaciones de `me` que cumplen `test` en el estado dado. */
export function countLocations(
  state: GameState, me: PlayerId, test: (cards: CardInst[]) => boolean,
): number {
  return Object.values(getPlayer(state, me).locationStates)
    .filter(ls => test(ls.villainCardInstIds.map(id => state.allCards[id]).filter(Boolean))).length;
}

/** ¿Hay alguna Maldición entre estas cartas? */
export const hasCurse = (cards: CardInst[]): boolean => cards.some(c => c.cardType === CardType.CURSE);
