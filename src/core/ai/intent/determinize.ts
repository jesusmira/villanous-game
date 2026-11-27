// ─── Información oculta: la IA no puede ver el orden de los mazos ni la mano del rival ────────
//
// Fase 1 del plan de IA nueva. Antes, la IA decidía simulando sobre el estado REAL de la partida:
// al valorar Destino veía las 2 cartas que iban a salir, al valorar Efectúa el tiro veía las 5
// que se iban a revelar, al estimar la amenaza del rival usaba su mano real… Decidía con
// información que un jugador no tiene.
//
// Ahora, para decidir, crea varias copias ("determinizaciones") en las que baraja lo que no puede
// ver, valora cada jugada en todas y se queda con la que mejor funciona de media. La jugada
// elegida se aplica después sobre la partida REAL. Las copias nunca tocan la partida.
//
// Qué se baraja (desde el punto de vista de `viewerId`):
//   · el orden de su propio mazo de Villano (sabe qué cartas tiene, no en qué orden salen);
//   · el orden de los mazos de Destino de los dos jugadores;
//   · la mano del rival, mezclada con su mazo de Villano (sabe cuántas cartas tiene, no cuáles),
//     salvo que sea pública (Flora en juego: Maléfica juega con la mano a la vista).
// Lo demás (tablero, descartes, Poder, mano propia) es público o propio y no se toca.

import type { GameState, PlayerId, PlayerState } from '../../types';
import { shuffle } from '../../utils/shuffle';

/** Número de copias barajadas por decisión: más copias = decisiones más robustas, pero más lento. */
export const DETERMINIZATIONS = 3;

const HAND_REVEALING_EFFECTS = ['mal_flora_reveal_hand'];

/** ¿Tiene `player` la mano a la vista (p. ej. un Héroe Flora en su Reino)? */
function handIsPublic(state: GameState, player: PlayerState): boolean {
  return Object.values(player.locationStates)
    .flatMap(ls => ls.heroCardInstIds)
    .some(id => state.allCards[id]?.effectIds.some(e => HAND_REVEALING_EFFECTS.includes(e)));
}

/**
 * Copia de `state` con la información oculta para `viewerId` barajada. `sample` distingue las
 * copias entre sí. En el simulador (estado con semilla) el barajado es repetible; en partidas
 * normales usa azar.
 */
export function determinize(state: GameState, viewerId: PlayerId, sample: number): GameState {
  const seeded = (what: string) => ({
    seed: state.rngSeed,
    key: `ia:${viewerId}:${state.roundNumber}:${state.log.length}:${sample}:${what}`,
  });
  return {
    ...state,
    players: state.players.map(p => {
      const fateDeckInstIds = shuffle(p.fateDeckInstIds, seeded(`destino:${p.id}`));
      if (p.id === viewerId) {
        return { ...p, fateDeckInstIds, villainDeckInstIds: shuffle(p.villainDeckInstIds, seeded('mazo')) };
      }
      if (handIsPublic(state, p)) {
        return { ...p, fateDeckInstIds, villainDeckInstIds: shuffle(p.villainDeckInstIds, seeded(`mazo:${p.id}`)) };
      }
      const pool = shuffle([...p.handInstIds, ...p.villainDeckInstIds], seeded(`mano:${p.id}`));
      return {
        ...p,
        fateDeckInstIds,
        handInstIds: pool.slice(0, p.handInstIds.length),
        villainDeckInstIds: pool.slice(p.handInstIds.length),
      };
    }),
  };
}

/** Las `DETERMINIZATIONS` copias barajadas para una decisión. */
export function determinizations(state: GameState, viewerId: PlayerId): GameState[] {
  return Array.from({ length: DETERMINIZATIONS }, (_, k) => determinize(state, viewerId, k));
}
