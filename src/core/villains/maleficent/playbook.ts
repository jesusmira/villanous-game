// Manual de juego de Maléfica (ver core/ai/intent/playbook.ts).
import { ActionType, CardType, TurnPhase } from '../../types';
import type { CardInst, GameState, LocationId, PlayerId } from '../../types';
import type { ClosingPlan, PlaybookRule, ScoredAction } from '../../ai/intent/types';
import { countLocations, hasCurse, openFateSlots, playedCard, playsCard, removedHeroes } from '../../ai/intent/playbook';
import { getEffectiveStrength, getPlayer } from '../../engine/stateHelpers';
import { getAvailableSlotIndices, getActionAtSlot, getCoveredSlotIndices } from '../../engine/slotHelpers';
import { getPlugin } from '../registry';
import { raceStatus } from '../../ai/intent/race';
import { locations } from './cards';

const uncursed = (s: GameState, me: PlayerId) =>
  Object.keys(getPlayer(s, me).locationStates).length - countLocations(s, me, hasCurse);
const cursesInHand = (s: GameState, me: PlayerId) =>
  getPlayer(s, me).handInstIds.filter(id => s.allCards[id]?.cardType === CardType.CURSE).length;
const ravenInPlay = (s: GameState, me: PlayerId) => Object.values(getPlayer(s, me).locationStates)
  .some(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.defId.startsWith('mal_v_cuervo')));
const primaveraInPlay = (s: GameState, me: PlayerId) => Object.values(getPlayer(s, me).locationStates)
  .some(ls => ls.heroCardInstIds.some(id => s.allCards[id]?.defId.startsWith('mal_f_primavera')));

/** Opciones experimentales (se activan desde la prueba rápida para medirlas). */
export const maleficentPlaybookOptions = {
  /** Con el Cuervo en mesa y sin Primavera, no gastar la ÚLTIMA Maldición de la mano: esperar a
   *  tener 2 para el combo (el Cuervo pone una y Maléfica otra, o dos en el Bosque). */
  holdForRavenCombo: false,
  /** "Golpe final" (estrategia de la versión clásica): no exponer Maldiciones una a una — el rival
   *  se las rompe en su turno (medido 2026-12-04 vs Juan: 30 de 32 rotas, sobre todo "Una vez en
   *  sueños", que necesita un Héroe en la ubicación). Mientras no pueda cerrar las 4 ubicaciones
   *  este turno: solo Fuego Verde en ubicaciones sin Héroes (se protege solo) y apilar otras
   *  Maldiciones distintas encima de un Fuego Verde; el resto, en la mano. El turno en que puede
   *  cerrar, las despliega todas (Cuervo + 2 Jugar en el Bosque + Mover). */
  finalBlow: false,
  /** Estrategia del usuario (2026-12-04): guardar los Fuego Verde (la Maldición bloqueante) para
   *  cerrar las últimas ubicaciones; Selva y Sueño sin Sueños se juegan con normalidad aunque el
   *  rival las rompa. Solo Primavera hay que vencerla sí o sí. */
  // Activado 2026-12-15 y apagado el mismo día: A/B (10 partidas vs Juan) 52,8 rondas con él vs
  // 36,0 sin él, y en una partida real vs la Reina guardó 2 Fuego Verde con 7 de Poder durante
  // 6 turnos sin avanzar (y el Cuervo se quedó quieto porque su única jugada útil era ese Fuego).
  // Fuego Verde sigue sin ir a El Bosque / La Cabaña por el plan base.
  fuegoAlFinal: false,
  /** Plan del jugador humano (2 partidas ganadas, 2026-12-04): Maléfica vive en una ubicación
   *  base (El Bosque: 3 de Poder y 2 casillas de Jugar) y pone Fuego Verde pronto en las
   *  ubicaciones a las que no va, sobre todo sin Héroes (ahí "Una vez en sueños" no tiene
   *  objetivo). En la base van Selva / Sueño, repuestas cuando se las quitan. Nunca deja Fuego
   *  en todas las ubicaciones a las que podría moverse, salvo que con eso complete las 4. */
  planBase: true,
  /** EXPERIMENTO (2026-12-15, combo perfecto del usuario): no completar las 4 ubicaciones si el
   *  rival podrá hacer Destino en su próximo turno (casi siempre rompía una: 6 cierres, 0
   *  victorias en 10 partidas vs Juan). Se sigue acumulando y se cierra cuando no pueda, o ya si
   *  el rival está a punto de ganar. Ver 'mal-esperar-sin-destino'. */
  comboSinDestino: false,
  /** Ciclo del Cuervo (ver ravenCycle). 1ª versión (2026-12-16, con 3 de Poder) medida peor: 0/10
   *  y 57,9 rondas vs 2/10 y 48,6 sin él (mismos repartos). Afinada y APAGADA hasta medirla. */
  ravenCycle: false,
};

/** Ubicación base del plan del jugador: la de más Poder y dos casillas de Jugar. */
export const MAL_BASE: LocationId = 'bosque';
/** Ruta del plan base: El Bosque (Ganar 3, dos Jugar) ↔ Montañas (Jugar, Ganar 1, Destino).
 *  Partida real del usuario ganada vs Juan (2026-12-15, ronda 18): alterna esas dos, hace Destino
 *  casi cada vez que pisa Montañas (8 en 17 turnos) y el Cuervo saca el Poder (+3 Bosque, +2 La
 *  Cabaña) o cicla la mano en La Cabaña. Los Fuego Verde van a La Cabaña / El Castillo.
 *  (Antes Bosque ↔ Cabaña: sin casilla de Destino en la ruta, la IA casi no hacía Destino.) */
export const MAL_ROUTE: LocationId[] = ['bosque', 'montanas'];

// ─── Golpe final ───────────────────────────────────────────────────────────────────

const isFuego = (c: CardInst | undefined) => !!c?.defId.startsWith('mal_v_fuego');
const curseCost = (c: CardInst) => Math.max(0, c.baseCost + c.costModifier);

/** Fuego Verde colocado en esta jugada (de la mano o vía Cuervo): ubicación nueva con Fuego. */
function newFuegoLocation(before: GameState, after: GameState, me: PlayerId): LocationId | undefined {
  const hasFuego = (s: GameState, id: LocationId) =>
    getPlayer(s, me).locationStates[id].villainCardInstIds.some(c => isFuego(s.allCards[c]));
  return Object.keys(getPlayer(before, me).locationStates).find(id => !hasFuego(before, id) && hasFuego(after, id));
}

/** ¿Le queda a Maléfica, en `s`, alguna ubicación a la que moverse sin romper un Fuego Verde?
 *  (Mover es obligatorio a otra ubicación no bloqueada.) Desaparecer en mano la libra. */
export function hasSteppableDestination(s: GameState, me: PlayerId): boolean {
  const p = getPlayer(s, me);
  if (p.handInstIds.some(id => s.allCards[id]?.defId.startsWith('mal_v_desaparecer'))) return true;
  return Object.entries(p.locationStates).some(([id, ls]) =>
    id !== p.pawnLocationId && !ls.isLocked && !ls.villainCardInstIds.some(c => isFuego(s.allCards[c])));
}

/** Ubicaciones de `me` con un Fuego Verde y sin Héroes: ahí no se pueden jugar Héroes, así que
 *  "Una vez en sueños" no tiene objetivo — caja fuerte para apilar Maldiciones. */
function vaults(s: GameState, me: PlayerId): LocationId[] {
  return Object.entries(getPlayer(s, me).locationStates)
    .filter(([, ls]) => ls.heroCardInstIds.length === 0 && ls.villainCardInstIds.some(id => isFuego(s.allCards[id])))
    .map(([id]) => id);
}

/**
 * Estimación: ¿puede Maléfica dejar las 4 ubicaciones malditas en lo que queda de este turno?
 * Recursos: Maldiciones de la mano que puede pagar (de la más barata) + Maldiciones sobrantes
 * apiladas junto a una ubicación sin maldecir (se reparten con Mover). Capacidad: en la fase de
 * mover, el Cuervo (si no se ha usado) + 2 (las 2 casillas de Jugar del Bosque); ya en la fase
 * de acciones, las casillas de Jugar/Mover que le quedan libres donde está.
 */
export function canFinishThisTurn(s: GameState, me: PlayerId): boolean {
  const p = getPlayer(s, me);
  const needed = uncursed(s, me);
  if (needed === 0) return true;
  let power = p.power;
  let fromHand = 0;
  for (const c of p.handInstIds.map(id => s.allCards[id]).filter(c => c?.cardType === CardType.CURSE).sort((a, b) => curseCost(a) - curseCost(b))) {
    if (curseCost(c) > power) break;
    power -= curseCost(c);
    fromHand++;
  }
  let spare = 0;
  for (const [locId, ls] of Object.entries(p.locationStates)) {
    const n = ls.villainCardInstIds.filter(id => s.allCards[id]?.cardType === CardType.CURSE).length;
    const adj = locations.find(l => l.id === locId)?.adjacentIds ?? [];
    if (n >= 2 && adj.some(a => !hasCurse(p.locationStates[a].villainCardInstIds.map(id => s.allCards[id]).filter(Boolean)))) spare += n - 1;
  }
  let capacity: number;
  if (s.turnPhase === TurnPhase.ACTIVATE) {
    capacity = getAvailableSlotIndices(s, me, p.pawnLocationId)
      .filter(i => !s.usedActionSlotIndices.includes(i))
      .map(i => getActionAtSlot(s, me, i)?.type)
      .filter(t => t === ActionType.PLAY_CARD || t === ActionType.MOVE_ITEM_ALLY).length;
  } else {
    capacity = (ravenInPlay(s, me) && !p.ravenUsedThisTurn ? 1 : 0) + 2;
  }
  return Math.min(fromHand + spare, capacity) >= needed;
}

/** ¿Queda alguna ubicación fuera de la ruta (El Bosque, La Cabaña) sin maldecir y donde se puedan
 *  jugar Maldiciones (sin Primavera)? Si no, Fuego Verde puede ir a la ruta. */
function hasFuegoSpotOffRoute(s: GameState, me: PlayerId): boolean {
  return Object.entries(getPlayer(s, me).locationStates).some(([id, ls]) =>
    !MAL_ROUTE.includes(id) && !ls.isLocked
    && !hasCurse(ls.villainCardInstIds.map(c => s.allCards[c]).filter(Boolean))
    && !ls.heroCardInstIds.some(h => s.allCards[h]?.defId.startsWith('mal_f_primavera')));
}

/** Ubicación que pasa a tener Maldición con esta jugada (si alguna). */
function newlyCursed(before: GameState, after: GameState, me: PlayerId): LocationId | undefined {
  const cursedIn = (s: GameState, id: LocationId) =>
    getPlayer(s, me).locationStates[id].villainCardInstIds.some(c => s.allCards[c]?.cardType === CardType.CURSE);
  return Object.keys(getPlayer(before, me).locationStates).find(id => !cursedIn(before, id) && cursedIn(after, id));
}

/** ¿Expone esta jugada una Maldición nueva antes de poder cerrar? (Ver finalBlow.) Un Fuego Verde
 *  en una ubicación sin Héroes no cuenta: se protege solo. */
export function exposesCurseTooEarly(before: GameState, after: GameState, me: PlayerId): boolean {
  if (!maleficentPlaybookOptions.finalBlow) return false;
  const loc = newlyCursed(before, after, me);
  if (!loc) return false;
  if (uncursed(after, me) === 0 || canFinishThisTurn(before, me)) return false;
  const ls = getPlayer(after, me).locationStates[loc];
  const onlyFuego = ls.villainCardInstIds.filter(id => after.allCards[id]?.cardType === CardType.CURSE).every(id => isFuego(after.allCards[id]));
  return !(onlyFuego && ls.heroCardInstIds.length === 0);
}

/** Cartas que Maléfica guarda (no las descarta al ciclar, no las tira y ahorra para ellas):
 *  · las Maldiciones — la única carta imprescindible para ganar (usuario, 2026-12-11);
 *  · El Cuervo y el Cetro: cartas motor que sirven "hasta que tengas más Poder" (usuario,
 *    2026-12-15, ronda 1 de una partida real: con 1 de Poder, guardarlas y jugarlas después).
 *  Forma de Dragón y el resto quedan a criterio de la IA (guardar o descartar). */
export function archetypeKeep(s: GameState, card: CardInst, me: PlayerId): boolean {
  if (card.cardType === CardType.CURSE) return true;
  if (card.defId.startsWith('mal_v_cuervo') || card.defId.startsWith('mal_v_cetro')) return true;
  // Rueca, Malicia y Forma de Dragón ya no se guardan (usuario, 2026-12-15, tras su partida ganada
  // vs Juan: las descartó con el Cuervo en La Cabaña para buscar Maldiciones). Antes se guardaban
  // por "protege tus Maldiciones: guarda cartas defensivas".
  void s; void me;
  return false;
}

/** Ciclo del Cuervo (partida real del usuario ganada vs Juan, 2026-12-15): desde la ronda 10,
 *  un turno sí y otro no, El Cuervo va a La Cabaña y DESCARTA todo menos las Maldiciones (3-4
 *  cartas: Aliados, Malicia, Rueca, Desaparecer, Tiranía, Forma de Dragón) y el peón va a El Bosque
 *  a ganar 3; al acabar el turno roba mano nueva con Poder para pagarla. Se hace cuando:
 *  · quedan ubicaciones por maldecir;
 *  · ya tiene el Poder de una Maldición (si no, El Cuervo gana Poder);
 *  · hay 2+ cartas que no son clave en la mano.
 *  (Si El Cuervo puede jugar una Maldición o Vencer, eso va antes: ver maybeUseRaven.) */
export function ravenCycle(s: GameState, me: PlayerId): boolean {
  if (!maleficentPlaybookOptions.ravenCycle) return false;
  if (uncursed(s, me) === 0) return false;
  // Afinado (2026-12-16): la 1ª versión ciclaba con 3 de Poder y le quitaba a Maléfica el Poder
  // y las Maldiciones que necesitaba (0/10 vs 2/10). El usuario ciclaba desde la ronda 10, con
  // 11-15 de Poder de sobra, y con la mano sin Maldiciones (o quedándose solo la Maldición).
  if (getPlayer(s, me).power < RAVEN_CYCLE_MIN_POWER) return false;
  if (cursesInHand(s, me) > 0) return false;
  const hand = getPlayer(s, me).handInstIds.map(id => s.allCards[id]).filter(Boolean);
  return hand.filter(c => !archetypeKeep(s, c, me)).length >= 2;
}

/** Poder mínimo para el ciclo del Cuervo (ver ravenCycle). */
const RAVEN_CYCLE_MIN_POWER = 8;

/** Poder por debajo del cual Maléfica va a por Ganar Poder de 2+ (lo que cuesta una Maldición). */
const MAL_POWER_RESERVE = 3;

/** Reserva de Poder (VillainPlugin.powerReserve). Traza 2026-12-11: 16 turnos con 0-1 de Poder
 *  yendo a Montañas/Castillo (Ganar 1) en vez de El Bosque (3).
 *  · Normal: lo de una Maldición (3).
 *  · Con 2+ Maldiciones en la mano: lo de las dos más baratas (hasta 6), para jugarlas juntas en
 *    El Bosque, que sin Héroes tiene dos casillas de Jugar (idea del usuario, 2026-12-11: el
 *    rival rompe ~1 Maldición por turno, así que hay que poner más de una por turno). */
export function powerReserve(s: GameState, me: PlayerId): number {
  const costs = getPlayer(s, me).handInstIds.map(id => s.allCards[id])
    .filter(c => c?.cardType === CardType.CURSE).map(c => c.baseCost).sort((a, b) => a - b);
  // (2026-12-15: se probó un margen de al menos 5 de Poder con 2+ ubicaciones malditas, por la
  // clave "golpe final con margen"; frenaba el ritmo — combos de cierre 6 → 2 en 10 partidas vs
  // Juan — y el usuario pidió quitarlo.)
  return costs.length >= 2 ? Math.min(6, costs[0] + costs[1]) : MAL_POWER_RESERVE;
}

/** Héroes que solo actúan al salir y luego no hacen nada: una Maldición puede ir a su ubicación
 *  (indicación del usuario, 2026-12-11: "si tienes a Fauna en la ubicación no pasa nada"). OJO:
 *  "Una vez en sueños" sigue pudiendo descartar una Maldición de una ubicación con cualquier Héroe. */
const HARMLESS_HEROES = ['mal_f_fauna', 'mal_f_felipe', 'mal_f_estefano', 'mal_f_huberto', 'mal_f_aurora'];

export const playbook: PlaybookRule[] = [
  {
    // Prioridades del usuario (2026-12-15): "lo que más importa son las Maldiciones y tener Poder
    // para utilizarlas". Con una Maldición en la mano que no puede pagar, Ganar Poder de 2+ va por
    // delante del Cuervo (86), de tapar Destino (84) y de pelear con Héroes; por debajo de jugar
    // Maldiciones (90+) y de derrotar a Primavera (88). ≥ 80: lleva el peón a El Bosque/La Cabaña.
    // Subida a 88 (usuario, 2026-12-15): "tiene que ganar Poder para las Maldiciones; con una
    // importancia tan baja no gana Poder". Se cumple siempre que esté por debajo de su reserva.
    id: 'mal-poder-maldicion',
    name: 'Poder para las Maldiciones: Ganar Poder (2+) por debajo de la reserva',
    priority: 88,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.GAIN_POWER) return false;
      const p = getPlayer(before, me);
      if (getPlayer(cand.resultState, me).power - p.power < 2) return false;
      return p.power < powerReserve(before, me);
    },
  },
  {
    // Limpiar El Bosque (2026-12-11): con Héroes allí pierde Descartar (1 Héroe), una casilla de
    // Jugar (2) y el Ganar 3 (3); sin él libre no hay jugada doble ni combo perfecto. Medido en 5
    // partidas vs Juan: El Bosque tenía Héroes el 88 % de sus turnos. Prioridad 85 (≥ 80): lleva
    // el peón al Castillo (única casilla de Vencer). Por debajo de jugar Maldiciones (90).
    id: 'mal-limpiar-bosque',
    name: 'Limpiar El Bosque: derrotar a un Héroe que está allí',
    // 85 → 82 (2026-12-15): el usuario prioriza Maldiciones > Poder > Cuervo > tapar Destino >
    // quitar solo los Héroes que molestan mucho (Primavera, 88).
    priority: 82,
    // Solo si estorba (usuario, 2026-12-15: "comprobar si estorba ese Héroe, si no ¿para qué?"):
    // con 1 Héroe en El Bosque solo se tapa Descartar; con 2+ se tapa una casilla de Jugar (y con
    // 3, el Ganar 3).
    matches: (before, cand, me) =>
      cand.kind === ActionType.VANQUISH && bosqueBlocked(before, me)
      && removedHeroes(before, cand, me).some(h => h.locationId === 'bosque'),
  },
  {
    // Preparar la limpieza: un Aliado en El Bosque que, con los que ya hay, alcanza para derrotar
    // a algún Héroe de allí. < 80: no decide el movimiento; solo se hace donde se pueda jugar.
    // (No donde esté Sueño Sin Sueños: lo descartaría — ver 'mal-no-aliado-sobre-sueno'.)
    id: 'mal-aliado-para-bosque',
    name: 'Aliado en El Bosque para poder derrotar a sus Héroes',
    priority: 75,
    matches: (before, cand, me) => {
      if (playedCard(before, cand)?.cardType !== CardType.ALLY || playedAt(cand, me) !== 'bosque') return false;
      if (!bosqueBlocked(before, me)) return false;
      const ls = getPlayer(cand.resultState, me).locationStates.bosque;
      if (!ls || ls.heroCardInstIds.length === 0) return false;
      const strength = ls.villainCardInstIds.filter(id => cand.resultState.allCards[id]?.cardType === CardType.ALLY)
        .reduce((n, id) => n + getEffectiveStrength(cand.resultState, id), 0);
      return ls.heroCardInstIds.some(h => getEffectiveStrength(cand.resultState, h) <= strength);
    },
  },
  {
    // Maléfica gana al EMPEZAR su turno, así que 'ganar-ya' (1000) no ve la jugada que deja las 4
    // ubicaciones malditas. Sin esta regla, al apagar fuegoAlFinal, 'mal-fuego-seguro' (91) se
    // llevaba el peón al Castillo a poner un Fuego suelto en vez de cerrar desde El Bosque.
    id: 'mal-cerrar-cuatro',
    name: 'Cerrar: dejar las 4 ubicaciones malditas',
    priority: 95,
    matches: (before, cand, me) => uncursed(before, me) > 0 && uncursed(cand.resultState, me) === 0,
  },
  {
    // Dos Maldiciones en un turno en El Bosque (idea del usuario, 2026-12-11): sin Héroes allí hay
    // dos casillas de Jugar. El rival rompe ~1 Maldición por turno (diagnóstico fate-block.ts: Juan
    // hace Destino el 72 % de sus turnos aun con Nottingham tapada el 45 %), así que poner una por
    // turno no avanza. Prioridad 91: por encima de "una Maldición" (90) para que, entre poner una
    // en otra ubicación (+ Destino) y dos aquí, gane esto; por debajo de frenar al rival (92).
    // 2026-12-15 (usuario): las dos Maldiciones van a ubicaciones seguras (sin Héroes), no tienen
    // por qué ir en El Bosque; y nunca Fuego Verde en El Bosque (taparía su Ganar 3 — lo prohíbe el
    // plan base). El peón sí tiene que estar en El Bosque: es la única con dos casillas de Jugar.
    id: 'mal-doble-bosque',
    name: 'Dos Maldiciones en un turno, en ubicaciones seguras (desde las dos casillas de Jugar del Bosque)',
    priority: 91,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.PLAY_CARD || playedCard(before, cand)?.cardType !== CardType.CURSE) return false;
      const target = playedAt(cand, me);
      if (!target || (getPlayer(before, me).locationStates[target]?.heroCardInstIds.length ?? 0) > 0) return false;
      const p = getPlayer(before, me);
      if (p.pawnLocationId !== 'bosque') return false;
      const freePlays = getAvailableSlotIndices(before, me, 'bosque')
        .filter(i => getActionAtSlot(before, me, i)?.type === ActionType.PLAY_CARD).length;
      if (freePlays < 2) return false;
      const costs = p.handInstIds.map(id => before.allCards[id])
        .filter(c => c?.cardType === CardType.CURSE).map(c => c.baseCost).sort((a, b) => a - b);
      return costs.length >= 2 && p.power >= costs[0] + costs[1];
    },
  },
  {
    // Tapar el Destino del rival (indicación del usuario, 2026-12-11): un Héroe sobre una casilla de
    // Destino del rival le quita Destinos — p. ej. Juan con Nottingham tapada solo puede hacer
    // Destino una ronda de cada dos, y es su Destino ("Una vez en sueños", Héroes sobre la Selva…)
    // lo que rompe las Maldiciones. Prioridad 84 (≥ 80): lleva el peón a Montañas o al Castillo.
    id: 'mal-tapar-destino',
    name: 'Destino que tapa una casilla de Destino del rival (menos Destinos contra mis Maldiciones)',
    // 84 → 89 (usuario, 2026-12-15): tapando una casilla, el rival solo puede hacer Destino uno de
    // cada dos turnos (al mover tiene dos ubicaciones para elegir). Justo por debajo de Maldición (90).
    priority: 89,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.FATE) return false;
      const rival = before.players.find(p => p.id !== me);
      return !!rival && openFateSlots(cand.resultState, rival.id) < openFateSlots(before, rival.id);
    },
  },
  {
    // Ruta del usuario (2026-12-15): en Montañas, además de la Maldición y el Ganar 1, Destino
    // contra el rival cada vez (8 Destinos en 17 turnos en su partida ganada). Llenar el Reino del
    // rival de Héroes frena a Juan. ≥ 80: atrae el peón a Montañas cuando no hace falta Poder (88)
    // ni hay Maldición que jugar (90); por debajo del Cuervo (86).
    id: 'mal-destino-ruta',
    name: 'Ruta: Destino contra el rival (Montañas)',
    priority: 84,
    matches: (_before, cand) => cand.kind === ActionType.FATE,
  },
  {
    // Mover una Maldición de una ubicación con Héroes a una vacía: la protege de "Una vez en
    // sueños" sin gastar Aliados (indicación del usuario, 2026-12-11). Por encima de vencer al
    // Héroe (82), que sí gasta Aliados.
    id: 'mal-maldicion-a-salvo',
    name: 'Proteger Maldiciones: moverla a una ubicación sin Héroes',
    priority: 83,
    matches: (before, cand, me) => curseMovedToSafety(before, cand, me),
  },
  {
    // Primavera es el único Héroe que impide jugar Maldiciones en su ubicación: sin vencerla esa
    // ubicación solo se puede maldecir moviendo una Maldición allí. El resto de Héroes, si no
    // estorban mucho, se pueden dejar (criterio del usuario, 2026-12-04).
    id: 'mal-vencer-primavera',
    name: 'Héroe clave: derrotar a Primavera (impide jugar Maldiciones)',
    // Por debajo de poner Maldición (90): "primero Maldiciones, luego quitar Héroes" (usuario).
    priority: 88,
    matches: (before, cand, me) => removedHeroes(before, cand, me).some(h => h.defId.startsWith('mal_f_primavera')),
  },
  {
    // El Cuervo da una acción extra cada turno sin mover a Maléfica (y sin romper Fuego Verde):
    // con él pone 2-3 Maldiciones por turno. Mientras falten 2+ ubicaciones, va por delante de
    // poner una Maldición suelta.
    id: 'mal-cuervo-pronto',
    name: 'Carta motor: jugar El Cuervo pronto (faltan 2+ ubicaciones por maldecir)',
    // Por debajo de poner Maldición (90): el usuario gana con Maléfica usando poco el Cuervo.
    priority: 86,
    matches: (before, cand, me) => playsCard(before, cand, 'mal_v_cuervo') && uncursed(before, me) >= 2,
  },
  {
    // Golpe final: mientras no pueda cerrar, guardar Maldiciones distintas encima de un Fuego
    // Verde sin Héroes (libera hueco en la mano para robar más y luego se reparten con Mover).
    // No dos iguales juntas.
    id: 'mal-apilar',
    name: 'Golpe final: apilar una Maldición sobre un Fuego Verde (caja fuerte)',
    priority: 89,
    matches: (before, cand, me) => {
      if (!maleficentPlaybookOptions.finalBlow || canFinishThisTurn(before, me)) return false;
      const card = cand.cardInstId ? before.allCards[cand.cardInstId] : undefined;
      if (cand.kind !== ActionType.PLAY_CARD || card?.cardType !== CardType.CURSE || isFuego(card)) return false;
      const dest = card && cand.resultState.allCards[card.instId]?.locationId;
      if (!dest || !vaults(before, me).includes(dest)) return false;
      const there = getPlayer(before, me).locationStates[dest].villainCardInstIds.map(id => before.allCards[id]);
      return !there.some(c => c?.defId.split('_').slice(0, 3).join('_') === card.defId.split('_').slice(0, 3).join('_'));
    },
  },
  {
    // Plan base: Fuego Verde en una ubicación SIN Héroes que no es la base. Se protege solo (no se
    // pueden jugar Héroes allí y "Una vez en sueños" necesita un Héroe). Por encima de una
    // Maldición cualquiera (90): es la Maldición que el rival no puede quitar.
    id: 'mal-fuego-seguro',
    name: 'Plan base: Fuego Verde en una ubicación sin Héroes fuera de la base',
    priority: 91,
    matches: (before, cand, me) => {
      if (!maleficentPlaybookOptions.planBase || maleficentPlaybookOptions.fuegoAlFinal || canFinishThisTurn(before, me)) return false;
      const loc = newFuegoLocation(before, cand.resultState, me);
      if (!loc || MAL_ROUTE.includes(loc)) return false;
      const ls = getPlayer(before, me).locationStates[loc];
      if (ls.heroCardInstIds.length > 0) return false;
      if (ls.villainCardInstIds.some(id => before.allCards[id]?.cardType === CardType.CURSE)) return false;
      // Con Primavera viva, respetar la casilla de Vencer/Mover que sellaría (ver intentions.ts).
      return !(primaveraInPlay(before, me) && cand.breakdown.cardAdjustments?.sellarFuegoVerde);
    },
  },
  {
    // Medido (2026-12-03): con una Maldición en mano, Poder para pagarla y ubicaciones sin
    // maldecir, a menudo no la jugaba. Excepción: un Fuego Verde que sellaría para siempre su
    // casilla de Vencer o de Mover (ver fuegoVerdeWouldSealCritical) no cuenta.
    id: 'mal-maldicion',
    name: 'Objetivo: Maldición en una ubicación sin maldecir',
    priority: 90,
    matches: (before, cand, me) =>
      countLocations(cand.resultState, me, hasCurse) > countLocations(before, me, hasCurse)
      && !(cand.breakdown.cardAdjustments?.sellarFuegoVerde),
  },
  {
    // Rueca: al derrotar un Héroe en su ubicación da su Fuerza − 1 de Poder. Se pone donde hay
    // Héroes (táctica del usuario, 2026-12-04).
    id: 'mal-rueca',
    name: 'Rueca en una ubicación con Héroes (Poder al derrotarlos)',
    priority: 60,
    matches: (before, cand, me) => {
      if (!playsCard(before, cand, 'mal_v_rueca') || !cand.cardInstId) return false;
      const loc = cand.resultState.allCards[cand.cardInstId]?.locationId;
      return !!loc && getPlayer(before, me).locationStates[loc].heroCardInstIds.length > 0;
    },
  },
  {
    id: 'mal-cuervo',
    name: 'Carta motor: jugar El Cuervo (acción extra cada turno)',
    priority: 80,
    matches: (before, cand) => playsCard(before, cand, 'mal_v_cuervo'),
  },
];

/** Ubicación de `me` donde quedó la carta jugada por la candidata (o undefined). */
function playedAt(cand: ScoredAction, me: PlayerId): string | undefined {
  if (!cand.cardInstId) return undefined;
  return Object.entries(getPlayer(cand.resultState, me).locationStates)
    .find(([, ls]) => ls.villainCardInstIds.includes(cand.cardInstId!))?.[0];
}

/** ¿Mueve la candidata una Maldición desde una ubicación con Héroes a una sin Héroes ni Maldición?
 *  Así "Una vez en sueños" (necesita un Héroe en la ubicación) ya no la alcanza, sin perder
 *  progreso. Indicación del usuario (2026-12-11): mover la Maldición es otra forma de protegerla. */
function curseMovedToSafety(before: GameState, cand: ScoredAction, me: PlayerId): boolean {
  if (cand.kind !== ActionType.MOVE_ITEM_ALLY) return false;
  const where = (st: GameState) => {
    const m = new Map<string, string>();
    for (const [loc, ls] of Object.entries(getPlayer(st, me).locationStates))
      for (const id of ls.villainCardInstIds) if (st.allCards[id]?.cardType === CardType.CURSE) m.set(id, loc);
    return m;
  };
  const was = where(before);
  const states = getPlayer(before, me).locationStates;
  for (const [id, to] of where(cand.resultState)) {
    const from = was.get(id);
    if (!from || from === to) continue;
    const fromHasHero = (states[from]?.heroCardInstIds.length ?? 0) > 0;
    const toSafe = (states[to]?.heroCardInstIds ?? [])
        .every(h => HARMLESS_HEROES.some(p => before.allCards[h]?.defId.startsWith(p)))
      && !(states[to]?.villainCardInstIds ?? []).some(c => before.allCards[c]?.cardType === CardType.CURSE);
    if (fromHasHero && toSafe) return true;
  }
  return false;
}

/** ¿Tendrá el rival alguna casilla de Destino libre en su próximo turno? Tiene que mover el
 *  peón, así que solo cuentan las de otras ubicaciones (desbloqueadas). */
export function rivalCanFateNextTurn(s: GameState, me: PlayerId): boolean {
  const rival = s.players.find(p => p.id !== me);
  if (!rival) return false;
  return getPlugin(rival.villainId).locations.some(loc => {
    if (loc.id === rival.pawnLocationId || rival.locationStates[loc.id]?.isLocked) return false;
    const covered = getCoveredSlotIndices(s, rival.id, loc.id);
    return loc.actions.some((a, i) => a.type === ActionType.FATE && !covered.includes(i));
  });
}

/** ¿Tiene El Bosque Héroes suficientes para tapar una casilla de Jugar (2+)? */
function bosqueBlocked(s: GameState, me: PlayerId): boolean {
  return (getPlayer(s, me).locationStates.bosque?.heroCardInstIds.length ?? 0) >= 2;
}

export const playbookAvoid: PlaybookRule[] = [
  {
    // Combo sin Destino (experimento, maleficentPlaybookOptions.comboSinDestino): no maldecir la
    // última ubicación si el rival podrá hacer Destino antes de que Maléfica empiece su turno
    // (que es cuando gana). Salvo que el rival vaya ya por el 70 %+ de su objetivo.
    id: 'mal-esperar-sin-destino',
    name: 'Combo sin Destino: no cerrar las 4 si el rival tendrá Destino',
    priority: 0,
    matches: (before, cand, me) =>
      maleficentPlaybookOptions.comboSinDestino
      && uncursed(cand.resultState, me) === 0 && uncursed(before, me) > 0
      && rivalCanFateNextTurn(before, me)
      && raceStatus(before, me).opp < 70,
  },
  // ── Proteger las Maldiciones (traza 2026-12-11, Maléfica vs Juan, perdida en la ronda 20) ──
  // El progreso osciló 25↔50 % toda la partida: casi cada Maldición se perdía antes del siguiente
  // turno. Selva muere en cuanto el rival juega allí un Héroe de Fuerza 4+; Sueño y Fuego Verde
  // mueren con "Una vez en sueños" si en su ubicación hay un Héroe; Sueño, además, si Maléfica
  // juega un Aliado allí. (Se probó "Selva solo como remate" y se quitó: contradice la estrategia
  // del usuario — Selva y Sueño se juegan con normalidad, el Fuego Verde se guarda — y rompía dos
  // situaciones de prueba.)
  {
    // Sueño o Fuego Verde en una ubicación con Héroe, habiendo otra sin maldecir y sin Héroes:
    // allí "Una vez en sueños" no la alcanza (y sobre un Fuego Verde no se pueden jugar Héroes).
    id: 'mal-maldicion-lejos-de-heroes',
    name: 'Maldiciones donde no hay Héroes',
    priority: 0,
    matches: (before, cand, me) => {
      const card = playedCard(before, cand);
      if (!card || card.cardType !== CardType.CURSE || card.defId.startsWith('mal_v_selva')) return false;
      const loc = playedAt(cand, me);
      const states = getPlayer(before, me).locationStates;
      if (!loc || (states[loc]?.heroCardInstIds.length ?? 0) === 0) return false;
      return Object.entries(states).some(([id, ls]) => id !== loc && !ls.isLocked && ls.heroCardInstIds.length === 0
        && !ls.villainCardInstIds.some(c => before.allCards[c]?.cardType === CardType.CURSE));
    },
  },
  {
    // Un Aliado jugado donde está Sueño Sin Sueños la descarta: nunca.
    id: 'mal-no-aliado-sobre-sueno',
    name: 'No jugar Aliados donde está Sueño Sin Sueños',
    priority: 0,
    matches: (before, cand, me) => {
      if (playedCard(before, cand)?.cardType !== CardType.ALLY) return false;
      const loc = playedAt(cand, me);
      return !!loc && (getPlayer(before, me).locationStates[loc]?.villainCardInstIds ?? [])
        .some(id => before.allCards[id]?.defId.startsWith('mal_v_sueno'));
    },
  },
  {
    // Mover una Maldición sin que aumenten las ubicaciones maldecidas (traza 2026-12-11: 6 veces
    // en 25 rondas, una de ellas apilando dos Maldiciones en Montañas).
    id: 'mal-no-mover-maldicion-en-vano',
    name: 'No mover Maldiciones si no se maldice una ubicación más',
    priority: 0,
    matches: (before, cand, me) => {
      if (cand.kind !== ActionType.MOVE_ITEM_ALLY) return false;
      const curses = (st: GameState) => Object.entries(getPlayer(st, me).locationStates)
        .flatMap(([loc, ls]) => ls.villainCardInstIds.filter(id => st.allCards[id]?.cardType === CardType.CURSE).map(id => `${id}@${loc}`));
      const was = new Set(curses(before));
      const movedCurse = curses(cand.resultState).some(k => !was.has(k));
      return movedCurse && countLocations(cand.resultState, me, hasCurse) <= countLocations(before, me, hasCurse)
        && !curseMovedToSafety(before, cand, me);
    },
  },
  {
    // Plan base: no quemar la base con Fuego Verde (Maléfica tendría que dejar de volver allí),
    // salvo que con él queden las 4 ubicaciones malditas (gana al empezar su turno, antes de mover).
    // 2026-12-15 (usuario): "con Fuego Verde, El Bosque y La Cabaña sí se puede si lo consideras,
    // si tienes Poder o no te quieres descartar". Ya no es una prohibición: solo se evita mientras
    // quede otra ubicación sin maldecir fuera de la ruta donde ponerlo.
    id: 'mal-base-sin-fuego',
    name: 'Plan base: Fuego Verde fuera de la ruta (El Bosque, Montañas) si hay otro sitio',
    priority: 0,
    matches: (before, cand, me) =>
      maleficentPlaybookOptions.planBase
      && MAL_ROUTE.includes(newFuegoLocation(before, cand.resultState, me) ?? '')
      && hasFuegoSpotOffRoute(before, me)
      && uncursed(cand.resultState, me) > 0
      // El turno en que se cierran las 4 (combo perfecto) el plan base no restringe nada.
      && !canFinishThisTurn(before, me),
  },
  {
    // El Cuervo actúa ANTES de mover el peón: un Fuego Verde suyo en El Bosque le cierra a
    // Maléfica, ese mismo turno, la única ubicación con dos casillas de Jugar (rompía el combo
    // perfecto, 0 de 3). Con el peón sí puede ponerlo allí (ver 'mal-base-sin-fuego').
    id: 'mal-cuervo-no-fuego-bosque',
    name: 'El Cuervo no pone Fuego Verde en El Bosque antes de mover el peón',
    priority: 0,
    matches: (before, cand, me) =>
      before.turnPhase === TurnPhase.MOVE && newFuegoLocation(before, cand.resultState, me) === 'bosque',
  },
  {
    // Plan base: no dejar Fuego Verde en todas las ubicaciones a las que podría moverse (el turno
    // siguiente rompería uno al mover). Excepto si completa las 4 o tiene Desaparecer.
    id: 'mal-dejar-pisable',
    name: 'Plan base: dejar siempre una ubicación a la que moverse sin romper un Fuego Verde',
    priority: 0,
    matches: (before, cand, me) =>
      maleficentPlaybookOptions.planBase
      && !!newFuegoLocation(before, cand.resultState, me)
      && uncursed(cand.resultState, me) > 0
      && !hasSteppableDestination(cand.resultState, me)
      && !canFinishThisTurn(before, me),
  },
  {
    // EXPERIMENTO (apagado por defecto): ver maleficentPlaybookOptions.fuegoAlFinal. Un Fuego
    // Verde solo se juega si con él quedan las 4 ubicaciones malditas o si este turno se puede
    // cerrar.
    id: 'mal-fuego-al-final',
    name: 'Guardar Fuego Verde para cerrar las últimas ubicaciones',
    priority: 0,
    matches: (before, cand, me) =>
      maleficentPlaybookOptions.fuegoAlFinal
      && countLocations(cand.resultState, me, hasCurse) > countLocations(before, me, hasCurse)
      && Object.values(getPlayer(cand.resultState, me).locationStates).some(ls =>
        ls.villainCardInstIds.some(id => isFuego(cand.resultState.allCards[id]) && !before.allCards[id]?.locationId))
      && uncursed(cand.resultState, me) > 0
      && !canFinishThisTurn(before, me),
  },
  {
    // EXPERIMENTO (apagado por defecto): golpe final, ver maleficentPlaybookOptions.finalBlow.
    id: 'mal-no-exponer',
    name: 'Golpe final: no exponer Maldiciones hasta poder cerrar las 4',
    priority: 0,
    matches: (before, cand, me) => exposesCurseTooEarly(before, cand.resultState, me),
  },
  {
    // EXPERIMENTO (apagado por defecto, ver maleficentPlaybookOptions): guardar Maldiciones para
    // el combo del Cuervo. Nunca impide la Maldición que completa las 4 ubicaciones.
    id: 'mal-esperar-combo',
    name: 'Guardar la última Maldición para el combo del Cuervo',
    priority: 0,
    matches: (before, cand, me) =>
      maleficentPlaybookOptions.holdForRavenCombo
      && ravenInPlay(before, me) && !primaveraInPlay(before, me)
      && cursesInHand(before, me) === 1
      && countLocations(cand.resultState, me, hasCurse) > countLocations(before, me, hasCurse)
      && uncursed(cand.resultState, me) > 0,
  },
];

/** Plan de cierre: con una sola ubicación sin maldecir, reunir el Poder de la Maldición que la
 *  cierra (la más barata de la mano; 3 si no hay ninguna, lo que cuesta Fuego Verde o Sueño). */
export const closing: ClosingPlan = {
  powerTarget: (s, me) => {
    const p = getPlayer(s, me);
    const uncursed = Object.keys(p.locationStates).length - countLocations(s, me, hasCurse);
    if (uncursed > 1) return null;
    const costs = p.handInstIds.map(id => s.allCards[id]).filter(c => c?.cardType === CardType.CURSE).map(c => c.baseCost);
    return costs.length ? Math.min(...costs) : 3;
  },
  isClosingCard: c => c.cardType === CardType.CURSE,
};

/** Héroes que de verdad estorban a Maléfica:
 *  · Primavera (no deja jugar Maldiciones en su ubicación);
 *  · cualquier Héroe en una ubicación con Maldición: es la puerta de "Una vez en sueños" (descarta
 *    una Maldición de una ubicación con Héroe). Medido 2026-12-11 (5 partidas vs Juan): 29 de las
 *    49 Maldiciones perdidas fueron por "Una vez en sueños".
 *  El resto actúa al jugarse (Felipe, Estéfano, Huberto, Aurora, Fauna) y luego solo tapa casillas. */
export function heroMatters(s: GameState, hero: CardInst, me: PlayerId): boolean {
  if (hero.defId.startsWith('mal_f_primavera')) return true;
  // "Vigila las cartas de Destino" (claves del usuario, 2026-12-15): un Héroe con la Espada de la
  // Verdad encarece +2 las Maldiciones en su ubicación.
  if (hero.attachedItemInstIds.some(id => s.allCards[id]?.defId.startsWith('mal_f_espada'))) return true;
  const loc = hero.locationId;
  // El Bosque es su base (Ganar 3, dos Jugar, Descartar): diagnóstico combo-pieces.ts
  // (2026-12-11, 5 partidas vs Juan): tenía Héroes el 88 % de sus turnos.
  // Solo si estorba de verdad (usuario, 2026-12-15): 2+ Héroes allí tapan una casilla de Jugar.
  // Un Héroe sobre una Maldición ya no cuenta por sí solo ("no hace falta si no estorba").
  return loc === 'bosque' && bosqueBlocked(s, me);
}
