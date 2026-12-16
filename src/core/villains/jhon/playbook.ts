// Manual de juego del Príncipe Juan (ver core/ai/intent/playbook.ts).
import type { ClosingPlan, PlaybookRule } from '../../ai/intent/types';
import { getEffectiveStrength, getPlayer } from '../../engine/stateHelpers';
import { CardType } from '../../types';
import type { CardInst, GameState, PlayerId } from '../../types';
import { playedCard, removedHeroes } from '../../ai/intent/playbook';
import { CardDefId } from '../effectIds';

/** Robin Hood, Rey Ricardo o un Héroe con Monedas de Juan encima. */
const isKeyHero = (h: CardInst | undefined) => !!h
  && (h.defId === CardDefId.JHON_ROBIN_HOOD || h.defId === CardDefId.JHON_REY_RICARDO || (h.storedPower ?? 0) > 0);

export const playbook: PlaybookRule[] = [
  {
    // Los únicos héroes que de verdad le frenan: Robin Hood (−1 a cada ganancia de Poder, también
    // desde La Prisión), Rey Ricardo (bloquea todos sus Efectos) y cualquiera con Monedas suyas
    // encima (Little John, Robar a los Ricos): derrotarlo se las devuelve todas.
    id: 'jhon-vencer-clave',
    name: 'Héroe clave: derrotar a Robin Hood, Rey Ricardo o un Héroe con Monedas',
    priority: 95,
    matches: (before, cand, me) => removedHeroes(before, cand, me).some(isKeyHero),
  },
  // NOTA (2026-12-03): probadas y QUITADAS, se dejan a la puntuación:
  //  · "jugar siempre Sheriff/Orden de Búsqueda/Corona": en La Prisión (una sola casilla de
  //    Jugar) jugaba la Corona en vez de encarcelar a Robin Hood (prueba jhon-power-urgency).
  //  · "jugar el Sheriff en cuanto se pueda" (prioridad 75): prueba rápida jhon-vs-queen 7/10 →
  //    3/10 y partidas más largas (37 → 46 rondas). Le cuesta 3 Monedas de su objetivo y le quita
  //    jugadas mejores; solo devuelve 1 Moneda si hay Héroes donde va.
];

/** Cartas de Juan que devuelven Poder (ingresos): Orden de Búsqueda, Corona, Sheriff. */
const INCOME_PREFIXES = ['jhon_v_orden', CardDefId.JHON_CORONA, 'jhon_v_sherif'];

/**
 * ¿Deja la carta recién jugada (Aliado u Objeto) a sus Aliados con Fuerza suficiente para vencer a
 * un Héroe clave de esa misma ubicación? Antes bastaba con que hubiera un Héroe clave en el Reino,
 * y como la Reina se los pone casi siempre, Juan jugó 29 Aliados en 54 turnos (traza 2026-12-09).
 */
function enablesKeyVanquish(s: GameState, me: PlayerId, cardId: string): boolean {
  const entry = Object.entries(getPlayer(s, me).locationStates)
    .find(([, ls]) => ls.villainCardInstIds.includes(cardId)
      || ls.villainCardInstIds.some(id => s.allCards[id]?.attachedItemInstIds?.includes(cardId)));
  if (!entry) return false;
  const ls = entry[1];
  const strength = ls.villainCardInstIds
    .filter(id => s.allCards[id]?.cardType === CardType.ALLY)
    .reduce((n, id) => n + getEffectiveStrength(s, id), 0);
  return ls.heroCardInstIds.some(id => isKeyHero(s.allCards[id]) && getEffectiveStrength(s, id) <= strength);
}

/**
 * Plan de cierre: el objetivo de Juan ES el Poder (empezar el turno con 20), así que está siempre
 * "cerrando": cada Moneda que gasta es progreso perdido. Traza 2026-12-09: con 9 de Poder bajó a
 * 0 en 14 turnos comprando Aliados, Objetos y Condiciones; en cuanto dejó de gastar, llegó a 20
 * en 10 turnos. Solo gasta en:
 *  · quitar de en medio (mover o derrotar) a un Héroe clave — Robin Hood le resta en cada
 *    ganancia (prueba jhon-power-urgency: Encarcelamiento a 16-18 de Poder);
 *  · cartas de ingresos (INCOME_PREFIXES);
 *  · Aliados y Objetos mientras haya un Héroe clave en su Reino (para poder derrotarlo).
 */
export const closing: ClosingPlan = {
  powerTarget: () => 20,
  allowSpend: (before, cand, me) => {
    const card = playedCard(before, cand);
    if (card && INCOME_PREFIXES.some(p => card.defId.startsWith(p))) return true;
    if (card && (card.cardType === CardType.ALLY || card.cardType === CardType.ITEM)) return enablesKeyVanquish(cand.resultState, me, card.instId);
    const where = (st: GameState) => {
      const m = new Map<string, string>();
      for (const [loc, ls] of Object.entries(getPlayer(st, me).locationStates))
        for (const id of ls.heroCardInstIds) m.set(id, loc);
      return m;
    };
    const after = where(cand.resultState);
    return [...where(before)].some(([id, loc]) => after.get(id) !== loc && isKeyHero(before.allCards[id]));
  },
};

/** Héroes que de verdad estorban a Juan: los clave (Robin Hood, Rey Ricardo, con Monedas suyas
 *  encima). Alan-a-Dale (+1 Fuerza a los demás), Toby, Skippy, Lady Kluck, Fraile Tuck y Lady
 *  Marian solo tapan casillas — derrotar a Marian incluso trae a Robin Hood. (Revisado con el
 *  usuario, 2026-12-11.) */
export function heroMatters(_s: GameState, hero: CardInst, _me: PlayerId): boolean {
  return isKeyHero(hero);
}
