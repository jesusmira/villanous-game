// ─── Puntuador universal de acciones ──────────────────────────────────────────────
// Cada acción candidata se valora en: progreso hacia la victoria, impacto en el enemigo,
// economía del turno, sinergia con la mano, preparación de victoria, alineación con la intención
// elegida, presión acumulada (colocación de héroes vía Destino), colocación de Aliados — y −10 si
// es un "mover" que no abre opciones nuevas.
import { ActionType, CardType, EffectTrigger } from '../../types';
import type { PlayerId, VillainId } from '../../types';
import type { OpponentProfile } from '../opponentModel';
import type { AIContext, ActionCandidate, ActionScoreBreakdown, IntentionDef, ScoredAction } from './types';
import { buildAIContext } from './context';
import { lerpCurve } from './curve';
import { getEffectiveStrength } from '../../engine/stateHelpers';
import { getCoveredSlotIndices } from '../../engine/slotHelpers';
import { activateCard } from '../../engine/GameEngine';
import { resolveCuervo } from '../../engine/PendingStateResolver';
import { chooseCuervoAction } from './legalMoves';
import { getEffectDef, getPlugin } from '../../villains/registry';
import { CardDefPrefix } from '../../villains/effectIds';
import { findPeterPan } from '../../villains/hook/aiHelpers';
import { HookLocationId } from '../../villains/hook/cards';
import { fuegoVerdeWouldSealCritical } from '../../villains/maleficent/intentions';
import { computeStructuralThreatBonus } from './structuralThreats';
import { DEFAULT_VILLAIN_WEIGHTS, weightForCategory } from './villainWeights';

const WEIGHTS = {
  // NOTA: para el Príncipe Juan, ownProgress ES el Poder (progress = power/20*100) — un peso
  // alto aquí penalizaría CUALQUIER carta con coste como si fuera un desastre (gastar 2 de
  // Poder = -10 puntos de progreso), ahogando jugadas estructuralmente buenas (p. ej.
  // Encarcelar a Robin Hood). Deliberadamente bajo: el progreso "de verdad" para Jhon ya lo
  // cubre su propia intención JHON_GENERATE_POWER (con curva por tramos, ver jhon/intentions.ts)
  // vía intentionAlignment, y este término solo aporta la señal genérica para Garfio/Maléfica
  // (cuyo progreso NO es un recurso que se gasta).
  PROGRESS: 0.35,
  // Victoria/derrota reales: deben dominar sobre cualquier otro término sin excepción.
  WIN: 1_000_000,
  LOSE: -1_000_000,
  ENEMY_IMPACT: 2.5,
  // Poder: cada moneda hasta el tope vale algo por sí sola (opciones futuras), con
  // rendimientos decrecientes por encima de él — sin este término POSITIVO, Ganar Poder solo
  // tenía valor indirecto (vía intentionAlignment de GENERATE_POWER cuando esa era la intención
  // elegida), y con otra intención activa puntuaba EXACTAMENTE 0 — empatado con "no hacer nada"
  // y por tanto nunca elegido (ver bestActivateRollout: exige > 0 salvo Destino). Mismo espíritu
  // que POWER_USEFUL del motor anterior.
  ECONOMY_POWER_VALUE: 0.6,
  // OJO: casi 0 a propósito. Con un valor mayor, ganar Poder por encima del tope BAJABA la nota
  // y la IA prefería pasar turno para siempre antes que coger monedas (partidas estancadas) —
  // mismo escarmiento que POWER_HOARD_PENALTY en el motor anterior. Ganar Poder NUNCA debe
  // puntuar peor que no hacer nada.
  ECONOMY_HOARD_PENALTY: 0.05,
  ECONOMY_HOARD_CAP: 6,
  // Bajo a propósito: mide "opciones futuras" (cuántas otras cartas siguen siendo asequibles),
  // pero NO puede pesar tanto que desanime la acción central del juego (gastar Poder para jugar
  // cartas) — un peso alto aquí castigaba CUALQUIER jugada que redujera el Poder por debajo del
  // coste de otra carta en mano, incluso cuando jugar la primera era claramente lo correcto.
  HAND_SYNERGY_AFFORDABLE: 0.5,
  HAND_SYNERGY_OPTION: 0.15,
  // Cartas muertas en mano (ver AIContext.deadHandCardIds): reducirlas SIEMPRE suma, sin
  // depender de qué intención esté activa — sin este término directo, descartar una carta
  // muerta solo perdía puntos vía HAND_SYNERGY_AFFORDABLE/OPTION (menos cartas en mano = peor
  // por esos dos términos) y la IA nunca ciclaba la mano, ni siquiera con DISCARD_DEAD_HAND
  // como intención elegida (ver EMPTY_ACTIVATE_TURN en la memoria del usuario).
  DEAD_HAND_CARD: 5,
  // Desarrollo del propio reino (independiente de qué intención se haya elegido este turno):
  // Aliados en juego valen algo por sí solos, y los héroes propios sin vencer restan porque
  // tapan ranuras — sin esto, una acción solo se veía "bien vista" cuando coincidía con la
  // intención elegida, y p. ej. Vencer perdía su valor estructural si el turno se orientaba a
  // otra cosa (Generar Poder). Pesos equivalentes a OWN_ALLY_STRENGTH/OWN_HERO_STRENGTH_PENALTY
  // del motor anterior.
  DEVELOPMENT_ALLY: 1.0,
  OWN_HERO_BLOCKAGE: 2.2,
  // Bajo a propósito: PREPARE_VICTORY (intención, con su propio clamp vía intentionAlignment)
  // ya cubre la señal principal de "cerca de ganar" cuando esa es la intención elegida; este
  // término es solo un matiz adicional, no debe duplicar el mismo peso completo (evita que dos
  // mecanismos castiguen la MISMA fluctuación de progreso a la vez).
  VICTORY_PREP: 0.15,
  INTENTION: 0.25,
  USELESS_MOVE_PENALTY: -10,
  // Presión acumulada (colocación de héroes rivales vía Destino) — fórmula pedida por el
  // usuario: heroBlockValue×10 + futureHeroSynergy×12 + villainWeaknessToHeroes×8 +
  // costToRemoveHero×6. Los cuatro factores se normalizan a una escala ~0-3 (ver funciones más
  // abajo) para que la suma quede en un rango comparable al resto de términos.
  PRESSURE_BLOCK: 10,
  PRESSURE_SYNERGY: 12,
  PRESSURE_WEAKNESS: 8,
  PRESSURE_COST: 6,
  // Colocación inteligente de Aliados: cuánto del hueco Aliado↔héroe (mín(aliados, héroe) en la
  // MISMA ubicación) queda cubierto — independiente de la intención elegida, mismo espíritu que
  // DEVELOPMENT_ALLY/OWN_HERO_BLOCKAGE (estructural, no solo cuando coincide con el foco del turno).
  ALLY_PLACEMENT_FIT: 1.5,
  // Bono fijo por jugar una carta de búsqueda de Peter Pan (Rival Digno/Démosles un susto)
  // mientras Garfio aún no lo ha encontrado (ver computeSearchBonus). Rival Digno corta su mazo
  // de Destino en un punto ALEATORIO dentro de su propio efecto — puntuar la candidata solo por
  // el resultState de ese muestreo puntual la infravalora la mitad de las veces por pura mala
  // suerte, y sin este bono estructural la IA la descartaba en vez de jugarla (confirmado con el
  // simulador: "Buscar a Peter Pan" se quedaba clavada en la misma puntuación 15+ rondas seguidas
  // — Peter Pan nunca se buscaba de verdad). 20 basta para ganarle claramente a descartar (~-0.7)
  // sin dominar el resto de la puntuación.
  PP_SEARCH_BONUS: 20,
  // Jugar Fuego Verde en una ubicación que sellaría para siempre Vencer o Mover Aliado/Objeto
  // (ver fuegoVerdeWouldSealCritical) — penalización, no veto: debe pesar MENOS que el progreso
  // típico de cubrir una ubicación (progress ≈ 8.75 por el 0.35 de WEIGHTS.PROGRESS, más
  // intentionAlignment/allyPlacement/DEAD_HAND_CARD encima) para no impedir jugarlo cuando de
  // verdad es la única opción que queda.
  FUEGO_VERDE_SEAL_PENALTY: 12,
  // Selva de Mortales Espinos (coste 2, la Maldición más barata de Maléfica) se descarta SOLA en
  // cuanto se juegue CUALQUIER Héroe de Fuerza 4+ ahí (ON_HERO_PLAYED_HERE, sin ventana de
  // reacción — ver mal_selva_curse en effects.ts), a diferencia de Fuego Verde (solo se pierde si
  // Maléfica misma vuelve a pisar esa ubicación, evitable) o Sueño Sin Sueños (necesita que el
  // rival tenga y juegue "Una vez en sueños" Y haya un Héroe ya presente, con ventana para
  // Vencerlo antes). Medido con scripts/_diag_maleficent.ts (60 partidas vs Jhon): 8.5
  // Maldiciones jugadas por partida vs 6.4 perdidas — casi todo el "churn" era Selva (43.6% de
  // las pérdidas, pese a ser solo 3 de sus 8 Maldiciones) y el 100% de las pérdidas ocurrían en
  // el turno del rival, nunca el propio. Como el motor genérico puntúa las 3 Maldiciones con el
  // mismo progress/economy (cubren la misma ubicación, ahorra solo 1 Moneda), la más barata y más
  // frágil ganaba el desempate por defecto. Penalización, no veto — igual que Fuego Verde, debe
  // seguir jugándose cuando es la única Maldición en mano.
  SELVA_FRAGILITY_PENALTY: 6,
  // Ver computeJollyRogerGarrisonBonus: mismo orden de magnitud que ALLY_PLACEMENT_FIT (1.5) por
  // ser el mismo tipo de señal (encaje Aliado↔objetivo real), pero contra la ubicación FIJA donde
  // Peter Pan debe ser Vencido (Jolly Roger) en vez de contra su ubicación actual, que va
  // cambiando turno a turno mientras se le acerca.
  JR_GARRISON_FIT: 1.5,
  // Ver computeActivationPotentialBonus: fracción del valor estimado de activarla YA que se
  // concede como incentivo a colocarla, no el valor completo — activarla de verdad cuesta otra
  // ranura/turno futuro y las condiciones pueden cambiar de aquí a entonces (p. ej. el nº de
  // Postigos del Reloj puede subir o bajar). 0.5 es deliberadamente conservador: basta para sacar
  // a estas cartas de una puntuación de 0 (clavadas en mano) sin fingir que jugarlas YA vale lo
  // mismo que jugarlas Y activarlas en el mismo turno.
  ACTIVATION_POTENTIAL_FRACTION: 0.5,
};

function vanquishableCount(ctx: AIContext): number {
  return ctx.locations.filter(l => l.heroStrength > 0 && l.allyStrength >= l.heroStrength).length;
}

function oppBlockageStrength(ctx: AIContext): number {
  return ctx.oppLocations.filter(l => l.blocksSlots).reduce((sum, l) => sum + l.heroStrength, 0);
}

/** Suma de `storedPower` aparcado en cartas del rival (p. ej. Little John / Robar a los Ricos de
 *  Príncipe Juan: roban Poder y lo guardan SOBRE una carta en vez de destruirlo). Genérico — no
 *  referencia a Jhon, solo lee el campo; si otro villano usa el mismo mecanismo, se beneficia
 *  igual. Usado para no dar crédito de "Poder arrebatado para siempre" en enemyImpact cuando en
 *  realidad es un préstamo que vuelve al rival en cuanto derrote esa carta (ver onVanquish en
 *  jhon/resolvers.ts). */
function opponentStoredPower(ctx: AIContext): number {
  if (!ctx.opponent) return 0;
  let total = 0;
  for (const ls of Object.values(ctx.opponent.locationStates)) {
    for (const id of [...ls.heroCardInstIds, ...ls.villainCardInstIds]) {
      total += ctx.state.allCards[id]?.storedPower ?? 0;
    }
  }
  return total;
}

/** Suma la Fuerza de héroes propios que SÍ tapan ranuras (excluye ubicaciones con
 *  heroesNeverCoverSlots, p. ej. La Prisión — un héroe ahí no bloquea nada que quitar). */
function ownHeroBlockageStrength(ctx: AIContext): number {
  return ctx.locations.filter(l => l.blocksSlots).reduce((sum, l) => sum + l.heroStrength, 0);
}

function ownAllyStrength(ctx: AIContext): number {
  return ctx.locations.reduce((sum, l) => sum + l.allyStrength, 0);
}

/** Suma, por ubicación PROPIA, min(fuerza de Aliados, fuerza de héroes) — cuánto del hueco
 *  Aliado↔héroe ya está cubierto. Usado tanto para el término estructural de colocación de
 *  Aliados como (invertido) por las intenciones de "eliminar/preparar combo". */
function allyHeroFit(ctx: AIContext): number {
  return ctx.locations.reduce((sum, l) => sum + Math.min(l.allyStrength, l.heroStrength), 0);
}

const EXTRA_SLOT_VALUE: Record<string, number> = {
  VANQUISH_WITH_HERO: 10, VANQUISH_EMPTY: 4, GAIN_POWER: 3, MOVE_HERO: 4, OTHER: 2,
};

/** Valor de las ranuras de acción EXTRA que dan ciertos Objetos en juego (p. ej. El Estuche de
 *  Garfio: +1 Ganar Poder; Mecanismo Ingenioso: +1 Mover Héroe) — sin este término, esos Objetos
 *  no tenían NINGUNA razón estructural para jugarse (cuestan Poder, no afectan ningún otro
 *  término existente) y se quedaban en mano indefinidamente. Solo cuenta el primero de cada tipo
 *  por ubicación (duplicados no añaden ranuras útiles nuevas). */
/** ¿Llegar a esta ubicación tiene castigo? (un Héroe con efecto al llegar el peón, p. ej. Tic Tac:
 *  descartar la mano). Una casilla extra allí solo se usa pagando ese castigo. */
function arrivalPunished(ctx: AIContext, locId: string): boolean {
  return (ctx.player.locationStates[locId]?.heroCardInstIds ?? []).some(h =>
    (ctx.state.allCards[h]?.effectIds ?? []).some(e => getEffectDef(e)?.trigger === EffectTrigger.ON_PAWN_ARRIVES));
}

/**
 * Valor de una casilla extra de Vencer (Cañón de Garfio). Vencer puede derrotar a CUALQUIER Héroe
 * del Reino desde cualquier casilla de Vencer (RuleEngine.canVanquishFree), así que su valor
 * depende de si es la única forma de Vencer, no de que haya un Héroe en esa ubicación. Partida
 * real (2026-12-11): Garfio pagó 2 por un Cañón en la Laguna de Tic Tac con el Jolly Roger (que ya
 * tiene Vencer) libre — inútil: usarlo obligaba a descartar la mano al llegar.
 *  · 0 si la ubicación ya tiene Vencer propio o si llegar allí tiene castigo (Tic Tac);
 *  · 0 si el villano tiene otra casilla de Vencer libre (el Jolly Roger): el Cañón no aporta
 *    nada que no tenga ya (indicación del usuario, 2026-12-11);
 *  · VANQUISH_WITH_HERO si todas las demás casillas de Vencer están tapadas o bloqueadas (es su
 *    única forma de Vencer) y hay Héroes en el Reino; VANQUISH_EMPTY si no hay Héroes.
 */
function extraVanquishValue(ctx: AIContext, locId: string): number {
  const locs = getPlugin(ctx.player.villainId).locations;
  const nativeIdx = (id: string) => (locs.find(l => l.id === id)?.actions ?? [])
    .flatMap((a, i) => (a.type === ActionType.VANQUISH ? [i] : []));
  if (nativeIdx(locId).length > 0 || arrivalPunished(ctx, locId)) return 0;
  const otherFreeVanquish = locs.some(l => {
    if (l.id === locId || ctx.player.locationStates[l.id]?.isLocked) return false;
    const covered = new Set(getCoveredSlotIndices(ctx.state, ctx.player.id, l.id));
    return nativeIdx(l.id).some(i => !covered.has(i));
  });
  if (otherFreeVanquish) return 0;
  const heroesInRealm = ctx.locations.some(l => l.heroStrength > 0);
  return heroesInRealm ? EXTRA_SLOT_VALUE.VANQUISH_WITH_HERO : EXTRA_SLOT_VALUE.VANQUISH_EMPTY;
}

function extraSlotValue(ctx: AIContext): number {
  return ctx.locations.reduce((sum, l) => {
    const seenTypes = new Set<string>();
    return sum + l.villainCardInstIds.reduce((t, id) => {
      const c = ctx.state.allCards[id];
      if (!c?.grantsActionSlot) return t;
      const slotType = c.grantsActionSlot.type;
      if (seenTypes.has(slotType)) return t;
      seenTypes.add(slotType);
      if (slotType === 'VANQUISH') return t + extraVanquishValue(ctx, l.id);
      if (slotType === 'GAIN_POWER') return t + EXTRA_SLOT_VALUE.GAIN_POWER;
      if (slotType === 'MOVE_HERO') return t + EXTRA_SLOT_VALUE.MOVE_HERO;
      return t + EXTRA_SLOT_VALUE.OTHER;
    }, 0);
  }, 0);
}

function affordableHandCount(ctx: AIContext): number {
  return ctx.player.handInstIds.filter(id => {
    const c = ctx.state.allCards[id];
    if (!c) return false;
    const cost = Math.max(0, c.baseCost + c.costModifier);
    return ctx.player.power >= cost;
  }).length;
}

/** Curva de "cerca de ganar" continua, reutilizada como bonus de preparación de victoria.
 *  Deliberadamente plana hasta el 85% — solo se activa cuando la victoria está REALMENTE cerca
 *  (1-2 turnos), para no solaparse con el vaivén normal de progreso a mitad de partida (para el
 *  Príncipe Juan, cuyo progreso ES su Poder, cualquier carta con coste movería este término si
 *  la curva empezara antes) — esa señal de mitad de partida ya la cubren `progress` y las
 *  intenciones propias de cada villano (p. ej. JHON_GENERATE_POWER). */
function victoryPrepCurve(progress: number): number {
  return lerpCurve(progress, [[0, 0], [85, 0], [92, 15], [97, 40], [100, 100]]);
}

// ─── Presión acumulada ─────────────────────────────────────────────────────────────

export const SLOT_DAMAGE: Record<string, number> = {
  PLAY_CARD: 9, VANQUISH: 8, GAIN_POWER: 5, MOVE_HERO: 5,
  FATE: 4, MOVE_ITEM_ALLY: 4, DISCARD: 2,
};

/** Cuánto vale estructuralmente bloquear las 2 primeras ranuras de una ubicación del rival. */
function slotDamageForLocation(locDef: { actions: { type: string }[] } | undefined): number {
  if (!locDef) return 0;
  const blocked = Math.min(2, locDef.actions.length);
  let dmg = 0;
  for (let i = 0; i < blocked; i++) dmg += SLOT_DAMAGE[locDef.actions[i].type] ?? 3;
  return dmg;
}

/** Debilidad estructural de cada villano ante quedar bloqueado por héroes: Garfio siempre
 *  conserva su ranura de Vencer en el Jolly Roger (menos vulnerable), Maléfica necesita Jugar
 *  Carta en CADA ubicación para ganar (muy vulnerable), Jhon depende de pocas ubicaciones para
 *  Ganar Poder/Jugar Carta (vulnerable). 1.0 por defecto para villanos futuros sin calibrar. */
const VILLAIN_WEAKNESS_TO_HEROES: Partial<Record<VillainId, number>> = {
  hook: 0.7,
  maleficent: 1.2,
  jhon: 1.15,
};

/** Detecta si `resultState` colocó un héroe NUEVO en el reino rival respecto a `ctxBefore`
 *  (vía Destino) — genérico, no depende del tipo de candidato. */
function findNewHeroPlacement(ctxBefore: AIContext, ctxAfter: AIContext): { locId: string; heroId: string } | null {
  for (const locAfter of ctxAfter.oppLocations) {
    const locBefore = ctxBefore.oppLocations.find(l => l.id === locAfter.id);
    const beforeIds = new Set(locBefore?.heroCardInstIds ?? []);
    const newHero = locAfter.heroCardInstIds.find(id => !beforeIds.has(id));
    if (newHero) return { locId: locAfter.id, heroId: newHero };
  }
  return null;
}

function computePressureScore(ctxBefore: AIContext, ctxAfter: AIContext): number {
  const placement = findNewHeroPlacement(ctxBefore, ctxAfter);
  if (!placement || !ctxAfter.opponent || !ctxAfter.oppPlugin) return 0;

  const locBefore = ctxBefore.oppLocations.find(l => l.id === placement.locId);
  const locAfter = ctxAfter.oppLocations.find(l => l.id === placement.locId)!;
  const locDef = ctxAfter.oppPlugin.locations.find(l => l.id === placement.locId);
  const wasAlreadyBlocked = (locBefore?.heroCardInstIds.length ?? 0) > 0;

  // heroBlockValue: bloqueo NUEVO pleno, o marginal (0.3×) si ya había otro héroe ahí.
  const rawBlockValue = locAfter.blocksSlots ? slotDamageForLocation(locDef) : 0;
  // Sin valor de bloqueo si la ubicación YA estaba bloqueada por otro héroe — bloquear ranuras
  // es binario (0 ó 2 ranuras tapadas), así que un segundo héroe ahí no bloquea NADA nuevo. Sin
  // este corte a 0 (antes 0.3× marginal), apilar seguía compitiendo con abrir un frente nuevo y
  // el rival apilaba TODO el mazo de héroes en una sola ubicación en vez de repartir la presión
  // (confirmado con el simulador: 7-8 héroes amontonados en un solo sitio, partida estancada
  // porque ya no se puede reunir Fuerza suficiente para limpiarlo nunca).
  const heroBlockValue = wasAlreadyBlocked || !locAfter.blocksSlots ? 0 : Math.min(3, rawBlockValue / 3);

  // futureHeroSynergy: bono PLANO (no escala con la cantidad) por no estar solo — el segundo
  // héroe en una ubicación sí cuesta más Fuerza limpiar de golpe, pero el tercero en adelante no
  // añade nada real (las reglas no premian "más apilado", y premiarlo artificialmente crea el
  // mismo problema de arriba).
  const otherHeroesHere = Math.max(0, locAfter.heroCardInstIds.length - 1);
  const adjHeroes = (locDef?.adjacentIds ?? []).reduce((n, adjId) => {
    const adjLoc = ctxAfter.oppLocations.find(l => l.id === adjId);
    return n + (adjLoc?.heroCardInstIds.length ?? 0);
  }, 0);
  const futureHeroSynergy = (otherHeroesHere > 0 ? 1.5 : 0) + (adjHeroes > 0 ? 0.5 : 0);

  const villainWeaknessToHeroes = VILLAIN_WEAKNESS_TO_HEROES[ctxAfter.opponent.villainId] ?? 1.0;

  const heroStr = getEffectiveStrength(ctxAfter.state, placement.heroId);
  const needsMultiple = (ctxAfter.state.allCards[placement.heroId]?.effectIds ?? [])
    .some(id => getEffectDef(id)?.requiresMultipleAlliesToVanquish);
  const costToRemoveHero = Math.min(3, heroStr / 3 + (needsMultiple ? 0.5 : 0));

  const rawPressure = heroBlockValue * WEIGHTS.PRESSURE_BLOCK
    + futureHeroSynergy * WEIGHTS.PRESSURE_SYNERGY
    + villainWeaknessToHeroes * WEIGHTS.PRESSURE_WEAKNESS
    + costToRemoveHero * WEIGHTS.PRESSURE_COST;

  // Saturación: cuanto más del reino rival ya esté bloqueado, menos vale seguir apilando más
  // presión ahí en vez de usar el turno en desarrollarse. Sin esto, dos IAs enfrentadas entran
  // en una carrera de Destino mutua (nunca cuesta Poder, así que siempre parece rentable) que
  // ninguna puede ganar — confirmado con el simulador: partidas de 150+ rondas donde ambos
  // reinos terminan con la mayoría de héroes de SU PROPIO mazo de Destino ya revelados y
  // amontonados, sin Fuerza de Aliados suficiente en ningún lado para limpiar nada.
  //
  // OJO: se mide sobre ctxBefore (antes de esta colocación concreta), NO ctxAfter. Medirlo sobre
  // ctxAfter era autocontradictorio: colocar un héroe en una ubicación NUEVA sube el recuento de
  // "ubicaciones bloqueadas" de esa misma jugada, así que esa jugada se autopenalizaba más que
  // apilar OTRO héroe en una ubicación que YA contaba como bloqueada (que no mueve el recuento).
  // Resultado medible: apilar salía más barato que repartir — justo lo contrario de la intención
  // original — y en partidas reales toda la presión terminaba amontonada en una sola ubicación
  // del reino rival en vez de repartida. Con ctxBefore, la saturación es una propiedad de la
  // SITUACIÓN (igual para todos los candidatos de esta decisión), no de la elección concreta.
  const blockableLocs = ctxBefore.oppLocations.filter(l => l.blocksSlots);
  const blockedCount = blockableLocs.filter(l => l.heroCardInstIds.length > 0).length;
  const saturation = blockableLocs.length > 0 ? blockedCount / blockableLocs.length : 0;
  const saturationFactor = 1 - saturation * 0.7;

  return rawPressure * saturationFactor;
}

/** Ver ActionScoreBreakdown.searchBonus / WEIGHTS.PP_SEARCH_BONUS: bono fijo por jugar una carta
 *  de búsqueda de Peter Pan mientras Garfio aún no lo ha encontrado, independiente de que el
 *  corte de mazo aleatorio de Rival Digno le tocara favorable o no en este muestreo puntual. */
function computeSearchBonus(ctxBefore: AIContext, candidate: ActionCandidate): number {
  if (candidate.kind !== ActionType.PLAY_CARD || !candidate.cardInstId) return 0;
  if (ctxBefore.player.villainId !== 'hook') return 0;
  if (findPeterPan(ctxBefore.state, ctxBefore.player)) return 0;
  const defId = ctxBefore.state.allCards[candidate.cardInstId]?.defId ?? '';
  const isSearchCard = defId.startsWith(CardDefPrefix.HOOK_RIVAL) || defId.startsWith(CardDefPrefix.HOOK_SUSTO);
  return isSearchCard ? WEIGHTS.PP_SEARCH_BONUS : 0;
}

/** Ver WEIGHTS.FUEGO_VERDE_SEAL_PENALTY: penaliza jugar Fuego Verde en una ubicación que
 *  sellaría para siempre Vencer o Mover Aliado/Objeto mientras aún hacen falta. */
function computeFuegoVerdeSealPenalty(ctxBefore: AIContext, candidate: ActionCandidate): number {
  if (ctxBefore.player.villainId !== 'maleficent') return 0;
  if (candidate.kind !== ActionType.PLAY_CARD || !candidate.cardInstId) return 0;
  const card = ctxBefore.state.allCards[candidate.cardInstId];
  if (!card?.defId.startsWith(CardDefPrefix.MAL_FUEGO)) return 0;
  const targetLocId = candidate.resultState.allCards[candidate.cardInstId]?.locationId;
  if (!targetLocId) return 0;
  return fuegoVerdeWouldSealCritical(ctxBefore.state, ctxBefore.player, targetLocId)
    ? -WEIGHTS.FUEGO_VERDE_SEAL_PENALTY
    : 0;
}

/** Ver WEIGHTS.SELVA_FRAGILITY_PENALTY: penaliza jugar Selva de Mortales Espinos (se descarta
 *  sola sin ventana de reacción en cuanto el rival juegue ahí un Héroe de Fuerza 4+) para que el
 *  motor prefiera Fuego Verde/Sueño Sin Sueños cuando también estén disponibles, en vez de la
 *  Maldición más barata por defecto. */
function computeSelvaFragilityPenalty(ctxBefore: AIContext, candidate: ActionCandidate): number {
  if (ctxBefore.player.villainId !== 'maleficent') return 0;
  if (candidate.kind !== ActionType.PLAY_CARD || !candidate.cardInstId) return 0;
  const card = ctxBefore.state.allCards[candidate.cardInstId];
  if (!card?.defId.startsWith(CardDefPrefix.MAL_SELVA)) return 0;
  return -WEIGHTS.SELVA_FRAGILITY_PENALTY;
}

/** Ver WEIGHTS.ACTIVATION_POTENTIAL_FRACTION: cartas cuyo valor de verdad llega por una
 *  ACTIVACIÓN futura (ACTIVATE_CARD), no por su colocación en sí — p. ej. Reloj de la Reina
 *  (Objeto sin Fuerza que solo genera Poder al activarse) o El Cuervo de Maléfica (Aliado de
 *  Fuerza 1 cuyo papel real es moverse y actuar vía ACTIVATED). El resto de scoreAction puntúa
 *  por delta inmediato de un solo paso (simulate-then-evaluate) y no ve ese valor futuro: sin
 *  relación entre sí (villanos y tipos de carta distintos, ningún nombre de carta hardcodeado
 *  aquí — el enganche es genérico, por EffectTrigger.ACTIVATED), eran las 2 cartas MÁS atascadas
 *  en mano de TODO el informe agregado de scripts/simulate.ts (Reloj hasta 48 turnos quieta,
 *  Cuervo hasta 41) — el patrón común es tener un efecto ACTIVATED y ningún valor inmediato al
 *  jugarse, así que jugarlas puntuaba prácticamente 0 (peor que cualquier otra carta jugable) y
 *  nunca ganaban la comparación.
 *
 *  Simula activarla YA MISMO, quieta en su propia ubicación (sin intentar elegir el mejor
 *  destino — eso ya lo cubre `maybeUseRaven` en planner.ts para el Cuervo en concreto, con una
 *  búsqueda real entre ubicaciones — esto solo necesita un suelo de valor razonable, no el
 *  óptimo). Si el efecto deja un `pendingCuervo` (mecánica de "muévete y actúa" — hoy solo El
 *  Cuervo la usa, pero el enganche es genérico por RAVEN_ACTIVATE/pendingCuervo, no por nombre de
 *  carta), se resuelve con la MISMA lógica que ya usa el motor para el Cuervo real
 *  (`chooseCuervoAction` + `resolveCuervo`, ver legalMoves.ts) en vez de devolver 0 a ciegas: sin
 *  esto, El Cuervo quedaba estructuralmente excluido de este bono (activarlo SIEMPRE pasa por
 *  `pendingCuervo`) pese a ser, junto a Reloj, la carta más atascada en mano de todo el informe
 *  agregado — confirmado midiendo antes/después con scripts/simulate.ts: el bono sí bajaba el
 *  atasco de Reloj pero no tocaba en absoluto el de El Cuervo. Mide la ganancia genérica
 *  (progreso propio + Poder, los mismos dos términos que ya usa el resto del motor) y devuelve
 *  solo una FRACCIÓN (ver WEIGHTS.ACTIVATION_POTENTIAL_FRACTION) como incentivo a colocarla. */
function computeActivationPotentialBonus(ctxAfter: AIContext, candidate: ActionCandidate): number {
  if (candidate.kind !== ActionType.PLAY_CARD || !candidate.cardInstId) return 0;
  const card = ctxAfter.state.allCards[candidate.cardInstId];
  if (!card?.locationId) return 0;
  const hasActivatedEffect = card.effectIds.some(id => getEffectDef(id)?.trigger === EffectTrigger.ACTIVATED);
  if (!hasActivatedEffect) return 0;
  const activationCost = Math.max(0, card.activationCost ?? 0);
  if (ctxAfter.player.power < activationCost) return 0;
  let simulated = activateCard(ctxAfter.state, ctxAfter.playerId, candidate.cardInstId, -1, { targetLocationId: card.locationId });
  if (simulated.pendingCuervo) {
    const { action, params } = chooseCuervoAction(simulated);
    simulated = resolveCuervo(simulated, action, params);
  }
  const ctxSimulated = buildAIContext(simulated, ctxAfter.playerId);
  const progressGain = Math.max(0, ctxSimulated.ownProgress - ctxAfter.ownProgress) * WEIGHTS.PROGRESS;
  const powerGain = Math.max(0, ctxSimulated.player.power - ctxAfter.player.power) * WEIGHTS.ECONOMY_POWER_VALUE;
  return (progressGain + powerGain) * WEIGHTS.ACTIVATION_POTENTIAL_FRACTION;
}

/** Objetos ITEM sin Fuerza propia cuyo único efecto depende de un evento FUTURO que el motor no
 *  puede valorar sin inventarse el resto de la partida: `computePlayCostModifier` CONTINUOUS
 *  (descuento a cartas que se jueguen ahí más adelante — Cetro de Maléfica, Corona del Rey
 *  Ricardo de Jhon) u ON_VANQUISH (Poder al Vencer un Héroe ahí más adelante — Rueca de
 *  Maléfica). Ninguno de los términos existentes ve ese valor (cero Fuerza, cero progreso, cero
 *  impacto en el rival), así que jugarlas SIEMPRE puntuaba negativo por su sola Precio —
 *  confirmado jugando Cetro y Corona EN SOLITARIO (sin ninguna otra carta compitiendo por la
 *  ranura): -1.63 y hasta -4.25 (para Jhon el progreso ES el Poder — ver WEIGHTS.PROGRESS — así
 *  que gastarlo penaliza el doble). Mismo patrón en 2 villanos distintos con mecánicas
 *  independientes, detectado mirando el informe agregado de scripts/simulate.ts antes de tocar
 *  código (ver [[project_ai_activation_potential_bonus]]).
 *
 *  Distinto de `computeActivationPotentialBonus` (ACTIVATED): ahí se puede SIMULAR el paso
 *  siguiente (activar ya mismo) para estimar un valor real. Aquí el pago depende de qué juegue el
 *  villano en esa ubicación turnos futuros — demasiado especulativo para simular. En vez de
 *  inventar un valor positivo, solo se anula el propio coste de jugarla (Math.max(total, 0)):
 *  igual que Ganar Poder nunca puntúa peor que no hacer nada (ver ECONOMY_HOARD_PENALTY), colocar
 *  una carta puramente estructural tampoco debería, aunque su beneficio real siga sin conocerse.
 *
 *  También cubre `EffectDef.deferredValue` (p. ej. Desaparecer de Maléfica: fija `skipNextMove`,
 *  una decisión que `planner.ts` YA compara aparte contra la mejor alternativa de moverse —
 *  jugarla en sí no mueve ninguna aguja de esta puntuación de un solo paso). Coste 0, pero el
 *  mismo síntoma: -1.02 en solitario, solo por el hueco de mano que deja de "contar" como
 *  jugable (handSynergy) — hasta 61 turnos quieta en el informe agregado, la más atascada de la
 *  sesión tras corregir Reloj/Cuervo/Cetro/Rueca/Corona. */
function isFutureOnlyStructuralItem(ctxBefore: AIContext, candidate: ActionCandidate): boolean {
  if (candidate.kind !== ActionType.PLAY_CARD || !candidate.cardInstId) return false;
  const card = ctxBefore.state.allCards[candidate.cardInstId];
  if (!card || (card.baseStrength ?? 0) > 0) return false;
  return card.effectIds.some(id => {
    const def = getEffectDef(id);
    return !!def && (def.computePlayCostModifier !== undefined || def.trigger === EffectTrigger.ON_VANQUISH || def.deferredValue === true);
  });
}

/** Ver WEIGHTS.JR_GARRISON_FIT: recompensa CONTINUA por Fuerza de Aliados estacionada en Jolly
 *  Roger — el único sitio donde Garfio puede Vencer a Peter Pan (RuleEngine.ts:202-205: "Peter
 *  Pan solo puede ser derrotado en el Jolly Roger"). Sin esto, jugar un Aliado en Jolly Roger
 *  ANTES de que Peter Pan llegue ahí no sumaba nada más que DEVELOPMENT_ALLY (igual que jugarlo
 *  en cualquier otro sitio): allyHeroFit/ALLY_PLACEMENT_FIT solo premia encaje con un héroe YA
 *  presente EN ESA MISMA ubicación, así que la IA nunca pre-posicionaba Fuerza en Jolly Roger y
 *  en cambio perseguía la ubicación ACTUAL de Peter Pan turno a turno — la Fuerza quedaba varada
 *  donde él había estado, no donde hace falta para Vencerlo cuando por fin llega (partida real
 *  analizada: Peter Pan terminó en Roca Calavera con 12 de Fuerza y solo 2 de Fuerza propia
 *  esperándolo en Jolly Roger).
 *
 *  Objetivo dinámico = Fuerza efectiva ACTUAL de Peter Pan (igual que movePeterPanIntention:
 *  `jrAllyStr >= ppStr`) — nada especulativo, se recalcula solo cuando el rival lo refuerza (p.
 *  ej. Polvo de Hada). Antes de que Peter Pan aparezca en el reino no hay objetivo que fijar
 *  (vale 0): en esa ventana ya domina la intención HOOK_FIND_PETER_PAN.
 *
 *  Solo se premia que la Fuerza en Jolly Roger SUBA (mismo patrón que `allyPlacement` más abajo:
 *  nunca se penaliza que baje, para no crear la trampa de gradiente de "el logro se pierde al
 *  completarlo" — ver polarity en IntentionDef) y se capa en `target` para no incentivar
 *  amontonar Fuerza sin límite una vez ya alcanza. */
function computeJollyRogerGarrisonBonus(ctxBefore: AIContext, ctxAfter: AIContext): number {
  if (ctxBefore.player.villainId !== 'hook') return 0;
  const pp = findPeterPan(ctxAfter.state, ctxAfter.player);
  if (!pp) return 0;
  const target = getEffectiveStrength(ctxAfter.state, pp.id);
  if (target <= 0) return 0;
  const jrStrength = (ctx: AIContext) =>
    Math.min(target, ctx.locations.find(l => l.id === HookLocationId.JOLLY_ROGER)?.allyStrength ?? 0);
  return Math.max(0, jrStrength(ctxAfter) - jrStrength(ctxBefore)) * WEIGHTS.JR_GARRISON_FIT;
}

export function scoreAction(
  ctxBefore: AIContext,
  candidate: ActionCandidate,
  chosenIntention: IntentionDef,
  playerId: PlayerId,
  profile?: OpponentProfile,
): ScoredAction {
  const ctxAfter = buildAIContext(candidate.resultState, playerId, profile);
  // Capa de pesos dinámicos por villano (ver villainWeights.ts): multiplica los términos de
  // ActionScoreBreakdown que encajan con una de las 7 categorías, en el punto de ENSAMBLAJE — no
  // toca el cálculo interno de ningún término (oppBlockageStrength, powerValue,
  // computePressureScore, computeSearchBonus, computeStructuralThreatBonus siguen intactos). Con
  // todos los pesos en 1.0 (valor por defecto) es un no-op, idéntico al resultado de antes de
  // esta capa.
  const villainWeights = ctxBefore.plugin.aiWeights ?? DEFAULT_VILLAIN_WEIGHTS;

  if (candidate.resultState.winner === playerId) {
    const breakdown: ActionScoreBreakdown = {
      progress: WEIGHTS.WIN, enemyImpact: 0, economy: 0, handSynergy: 0, victoryPrep: 0,
      intentionAlignment: 0, pressureScore: 0, allyPlacement: 0, searchBonus: 0, uselessPenalty: 0, total: WEIGHTS.WIN,
    };
    return { ...candidate, breakdown };
  }
  if (candidate.resultState.winner && candidate.resultState.winner !== playerId) {
    const breakdown: ActionScoreBreakdown = {
      progress: WEIGHTS.LOSE, enemyImpact: 0, economy: 0, handSynergy: 0, victoryPrep: 0,
      intentionAlignment: 0, pressureScore: 0, allyPlacement: 0, searchBonus: 0, uselessPenalty: 0, total: WEIGHTS.LOSE,
    };
    return { ...candidate, breakdown };
  }

  const progress = (ctxAfter.ownProgress - ctxBefore.ownProgress) * WEIGHTS.PROGRESS * villainWeights.objectiveWeight;

  // Descuenta la bajada de oppProgress causada por Poder que ha quedado APARCADO en una carta
  // del rival (storedPower), no destruido: volverá en cuanto derrote esa carta (a veces con
  // bonus — Flecha Dorada). Sin esto, jugar una carta de Destino que "roba" Poder así puntuaba
  // como una denegación permanente cuando en realidad es un préstamo — confirmado con el
  // simulador: los 3 villanos pierden 80-97% de sus partidas contra Jhon, y su mano se llenaba
  // de Destino repetido contra él sin que le costara nada a medio plazo.
  const oppPowerLoss = Math.max(0, (ctxBefore.opponent?.power ?? 0) - (ctxAfter.opponent?.power ?? 0));
  const storedPowerDelta = Math.max(0, opponentStoredPower(ctxAfter) - opponentStoredPower(ctxBefore));
  const recoverableFraction = oppPowerLoss > 0 ? Math.min(1, storedPowerDelta / oppPowerLoss) : 0;
  const oppProgressDrop = (ctxBefore.oppProgress - ctxAfter.oppProgress) * (1 - recoverableFraction);

  const enemyImpact = ((oppBlockageStrength(ctxAfter) - oppBlockageStrength(ctxBefore)) * WEIGHTS.ENEMY_IMPACT
    + oppProgressDrop * WEIGHTS.ENEMY_IMPACT * 2) * villainWeights.heroRemovalWeight;

  // Valor del Poder hasta el tope (positivo) menos penalización por acaparar por encima de él.
  const powerValue = (p: number) => Math.min(p, WEIGHTS.ECONOMY_HOARD_CAP) * WEIGHTS.ECONOMY_POWER_VALUE
    - Math.max(0, p - WEIGHTS.ECONOMY_HOARD_CAP) * WEIGHTS.ECONOMY_HOARD_PENALTY;
  const economy = (powerValue(ctxAfter.player.power) - powerValue(ctxBefore.player.power)) * villainWeights.powerWeight;

  // Cartas muertas: SOLO se premia que bajen (descartarlas) — nunca se penaliza que suban,
  // porque una carta puede volverse muerta como efecto COLATERAL de una acción buena y ajena
  // (p. ej. Vencer consume el único Aliado del reino, y una Flecha Dorada en mano — que se
  // adjunta a un Aliado — pasa a estar "muerta" sin que la acción de Vencer tenga culpa de eso).
  // Misma trampa de gradiente que ya se corrigió en `allyPlacement` — ver ese comentario.
  //
  // Restringido a candidatas DISCARD/PAY_TO_DISCARD: jugar una carta que se autodescarta sin
  // efecto por falta de objetivo (p. ej. Arco con Flechas/Flecha Dorada sin ningún Aliado en el
  // reino — ver `discardCardFromKingdom` dentro de su propio `execute()`) TAMBIÉN saca la carta
  // de deadHandCardIds, así que sin esta restricción se llevaba el mismo crédito que un descarte
  // gratuito — pero jugarla además paga su coste en Poder para NADA. Confirmado con una traza
  // real: "Jugar Arco con Flechas" puntuaba +5.0 (exactamente WEIGHTS.DEAD_HAND_CARD) en turnos
  // sin ningún Aliado en el reino, suficiente para tapar el coste y hacerla parecer rentable.
  const deadCardDelta = ctxAfter.deadHandCardIds.length - ctxBefore.deadHandCardIds.length;
  const isDiscardKind = candidate.kind === ActionType.DISCARD || candidate.kind === 'PAY_TO_DISCARD';
  const deadHandTerm = isDiscardKind && deadCardDelta < 0 ? -deadCardDelta * WEIGHTS.DEAD_HAND_CARD : 0;

  // Jugada de Objeto "requiresTargetCard" (se adjunta a un Aliado/Héroe) SIN objetivo válido: el
  // propio efecto se autodescarta sin ningún efecto (ver discardCardFromKingdom en el execute()
  // de Arco con Flechas/Flecha Dorada), pagando su coste para nada. El estado resultante es
  // INDISTINGUIBLE de un descarte legítimo para cualquier término que solo mire "¿cuántas cartas
  // muertas quedan?" — por eso deadHandTerm de arriba se restringe por tipo de candidata, y por
  // eso intentionAlignment de abajo también se anula aquí: sin esto, la intención universal
  // "Descartar mano muerta" (o "Buscar carta clave", que usa la misma cuenta) premiaba esta
  // jugada desperdiciada igual que un descarte gratuito de verdad — confirmado con una traza
  // real, +2.35 en un turno sin ningún Aliado en el reino.
  //
  // Restringido a cardType ITEM: para un OBJETO, terminar en villainDiscardInstIds SÍ distingue
  // "sin objetivo" (autodescarte explícito en su propio execute()) de "con objetivo" (queda EN
  // JUEGO, adjunto). Para un EFECTO o CONDICIÓN (Menguar, ¡Que le corten la cabeza!, Forma de
  // Dragón de Maléfica...) el motor genérico los descarta SIEMPRE tras ejecutar su ON_PLAY (ver
  // engine/actions/play.ts: `if (card.cardType === EFFECT || CONDITION) discardCardFromKingdom`),
  // tuvieran objetivo válido o no — así que sin este filtro por tipo, isWastedTargetedPlay daba
  // false positive en el 100% de sus jugadas EXITOSAS y anulaba intentionAlignment siempre,
  // dejando estas cartas sin ninguna vía de puntuación positiva salvo que además redujeran del
  // todo la Fuerza de un héroe (ownHeroBlockageStrength) — Menguar nunca lo hace (no toca
  // Fuerza, solo casillas tapadas), así que quedaba huérfana de intención Y de score genérico.
  const isWastedTargetedPlay = candidate.kind === ActionType.PLAY_CARD && !!candidate.cardInstId
    && ctxBefore.state.allCards[candidate.cardInstId]?.cardType === CardType.ITEM
    && (ctxBefore.state.allCards[candidate.cardInstId]?.effectIds ?? []).some(id => getEffectDef(id)?.requiresTargetCard)
    && ctxAfter.player.villainDiscardInstIds.includes(candidate.cardInstId);

  // handSynergy/allyPlacement/uselessPenalty quedan SIN peso deliberadamente: son términos
  // estructurales genéricos (mano jugable, encaje Aliado↔héroe, penalización de reposicionar sin
  // abrir opciones) que no encajan con ninguna de las 7 categorías del perfil sin forzarlo — y
  // dividir handSynergy en sub-términos para ponderar solo una parte (p. ej. OWN_HERO_BLOCKAGE
  // por heroRemoval) tocaría el cálculo interno de la función en vez de solo su ensamblaje.
  const handSynergy = (affordableHandCount(ctxAfter) - affordableHandCount(ctxBefore)) * WEIGHTS.HAND_SYNERGY_AFFORDABLE
    + (ctxAfter.player.handInstIds.length - ctxBefore.player.handInstIds.length) * WEIGHTS.HAND_SYNERGY_OPTION
    + (ownAllyStrength(ctxAfter) - ownAllyStrength(ctxBefore)) * WEIGHTS.DEVELOPMENT_ALLY
    - (ownHeroBlockageStrength(ctxAfter) - ownHeroBlockageStrength(ctxBefore)) * WEIGHTS.OWN_HERO_BLOCKAGE
    + (extraSlotValue(ctxAfter) - extraSlotValue(ctxBefore))
    + deadHandTerm;

  const victoryPrep = (victoryPrepCurve(ctxAfter.ownProgress) - victoryPrepCurve(ctxBefore.ownProgress)) * WEIGHTS.VICTORY_PREP * villainWeights.objectiveWeight;

  // polarity corrige el signo: para intenciones "de urgencia" (evaluate baja al resolverse),
  // resolver el problema debe SUMAR alineación, no restarla (ver IntentionDef.polarity).
  const intentionAlignmentRaw = (chosenIntention.evaluate(ctxAfter) - chosenIntention.evaluate(ctxBefore)) * chosenIntention.polarity;
  // Acotado: evaluate() está calibrado para SELECCIONAR entre intenciones (escala 0-150+), no
  // para sumarse directo a las demás puntuaciones de acción (escala de un dígito a decenas) —
  // sin este límite, una intención con un salto grande podía dominar por completo el resto de
  // términos estructurales (progreso, desarrollo, etc.) en una sola acción.
  // Pondera por la categoría de la intención ELEGIDA ese turno (misma idea que en
  // chooseIntention(): el score de una intención se multiplica por el peso de su categoría) —
  // clamp ANTES de ponderar, no después, para que un peso alto amplifique la influencia real de
  // la intención en vez de hacer que se recorte antes por el tope de ±20.
  const intentionAlignment = isWastedTargetedPlay
    ? 0
    : Math.max(-20, Math.min(20, intentionAlignmentRaw)) * WEIGHTS.INTENTION * weightForCategory(villainWeights, chosenIntention.category);

  const pressureScore = candidate.kind === ActionType.FATE
    ? computePressureScore(ctxBefore, ctxAfter) * villainWeights.pressureWeight
    : 0;

  // Solo se premia que el encaje SUBA (Aliado recién bien colocado) — nunca se penaliza que
  // baje, porque baja tanto al Vencer (héroe Y Aliados desaparecen a la vez: ya lo recoge
  // OWN_HERO_BLOCKAGE de sobra) como al perder un Aliado por Destino (ya lo recoge
  // DEVELOPMENT_ALLY) — contarlo aquí también sería la misma trampa de gradiente de "el logro
  // se pierde al completarlo" que ya se corrigió con `polarity` para las intenciones.
  const allyPlacement = Math.max(0, allyHeroFit(ctxAfter) - allyHeroFit(ctxBefore)) * WEIGHTS.ALLY_PLACEMENT_FIT;

  // Bono estructural genérico (ver core/ai/intent/structuralThreats.ts): vencer o acercarse al
  // héroe que de verdad bloquea el camino a la victoria de este villano (declarado vía
  // VillainPlugin.structuralThreats), independiente de la intención elegida ese turno. Vacío
  // ([]) para villanos sin amenaza estructural configurada.
  // computeSearchBonus (buscar en el propio mazo de Destino) pondera por 'fate'; el bono de
  // amenaza estructural (vencer/acercarse al bloqueante real) pondera por 'heroRemoval', igual
  // que enemyImpact arriba. fuegoVerdeSealPenalty queda sin peso: es un ajuste de mecánica de
  // una carta concreta de Maléfica, no encaja en ninguna de las 7 categorías.
  const structuralThreatBonus = computeStructuralThreatBonus(ctxBefore, ctxAfter, candidate);
  // computeJollyRogerGarrisonBonus pondera por 'objective' (como progress/victoryPrep): es
  // preparación directa del objetivo de victoria (Vencer a PP en JR), no remoción de amenazas.
  const adjustmentParts: Record<string, number> = {
    busquedaPeterPan: computeSearchBonus(ctxBefore, candidate) * villainWeights.fateWeight,
    bloqueanteEstructural: structuralThreatBonus * villainWeights.heroRemovalWeight,
    sellarFuegoVerde: computeFuegoVerdeSealPenalty(ctxBefore, candidate),
    fragilidadSelva: computeSelvaFragilityPenalty(ctxBefore, candidate),
    activacionFutura: computeActivationPotentialBonus(ctxAfter, candidate),
    guarnicionJollyRoger: computeJollyRogerGarrisonBonus(ctxBefore, ctxAfter) * villainWeights.objectiveWeight,
  };
  const searchBonus = Object.values(adjustmentParts).reduce((a, b) => a + b, 0);

  // structuralThreatBonus > 0 cubre el caso de un salto INTERMEDIO hacia la amenaza (acerca un
  // Aliado sin llegar a reunir fuerza suficiente todavía): vanquishableCount no sube ese turno
  // (el Aliado sigue sin estar en la misma ubicación que el héroe), así que sin este OR el
  // −10 de USELESS_MOVE_PENALTY se comía el bono de acercamiento entero.
  const openedNewOptions = progress !== 0
    || vanquishableCount(ctxAfter) > vanquishableCount(ctxBefore)
    || affordableHandCount(ctxAfter) !== affordableHandCount(ctxBefore)
    || ctxAfter.deadHandCardIds.length !== ctxBefore.deadHandCardIds.length
    || structuralThreatBonus > 0;
  const uselessPenalty = candidate.isRepositioning && !openedNewOptions ? WEIGHTS.USELESS_MOVE_PENALTY : 0;

  const preliminaryTotal = progress + enemyImpact + economy + handSynergy + victoryPrep + intentionAlignment
    + pressureScore + allyPlacement + searchBonus + uselessPenalty;

  // Ver isFutureOnlyStructuralItem: anula (no premia) el coste de jugar un Objeto puramente
  // estructural cuyo beneficio real es demasiado futuro/especulativo para simular. Se suma al
  // bucket de searchBonus (mismo cajón de ajustes estructurales que no encajan en las 7
  // categorías) para que el desglose reportado siga sumando al total real.
  const structuralUtilityFloor = preliminaryTotal < 0 && isFutureOnlyStructuralItem(ctxBefore, candidate)
    ? -preliminaryTotal
    : 0;
  const searchBonusWithFloor = searchBonus + structuralUtilityFloor;
  const cardAdjustments: Record<string, number> = {};
  for (const [k, v] of Object.entries({ ...adjustmentParts, sueloObjetoEstructural: structuralUtilityFloor })) {
    if (v !== 0) cardAdjustments[k] = v;
  }

  const total = preliminaryTotal + structuralUtilityFloor;

  const breakdown: ActionScoreBreakdown = {
    progress, enemyImpact, economy, handSynergy, victoryPrep, intentionAlignment,
    pressureScore, allyPlacement, searchBonus: searchBonusWithFloor, cardAdjustments, uselessPenalty, total,
  };
  return { ...candidate, breakdown };
}

// scoreAction() puntúa por DELTA (antes→después): "no hacer nada" vale 0 en todos los términos
// por construcción, así que el planificador solo necesita comparar candidate.breakdown.total > 0
// (con el mismo margen/empate que ya usa para Destino) sin necesitar una línea base aparte.

// Re-exportado por conveniencia de otros módulos que necesitan clasificar mano jugable.
export function isPlayableCardType(cardType: string): boolean {
  return cardType !== CardType.CONDITION;
}
