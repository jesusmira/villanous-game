import { createInitialState } from '../../core/engine/actions/init';
import { TurnPhase } from '../../core/types';
import type { CardInstId, GameState, LocationId, PlayerId, VillainId } from '../../core/types';

/**
 * Montaje de situaciones de prueba para la IA ("con este tablero, la IA debe…"). Parte de una
 * partida con semilla fija (repetible) y deja al villano indicado listo para empezar su turno.
 * Todas las cartas se buscan por prefijo de defId entre las del dueño, estén donde estén.
 */
export class Scenario {
  s: GameState;
  readonly me: PlayerId;
  readonly rival: PlayerId;
  private used = new Set<CardInstId>();

  constructor(villain: VillainId, rival: VillainId, seed = 1) {
    this.s = createInitialState({
      player1: { villainId: rival, isAI: true, name: 'Rival' },
      player2: { villainId: villain, isAI: true, name: 'IA' },
      seed,
    });
    this.me = this.s.players[1].id;
    this.rival = this.s.players[0].id;
    this.s = { ...this.s, currentPlayerIndex: 1, turnPhase: TurnPhase.MOVE, usedActionSlotIndices: [] };
  }

  get player() { return this.s.players.find(p => p.id === this.me)!; }

  /** Saca la carta de donde esté (mano, mazos, descartes) sin ponerla en ningún sitio. */
  private take(prefix: string, owner: PlayerId = this.me): CardInstId {
    const id = Object.keys(this.s.allCards).find(k =>
      this.s.allCards[k].ownerId === owner && this.s.allCards[k].defId.startsWith(prefix) && !this.used.has(k));
    if (!id) throw new Error(`No queda ninguna carta "${prefix}"`);
    this.used.add(id);
    this.s = {
      ...this.s,
      players: this.s.players.map(p => p.id !== owner ? p : {
        ...p,
        handInstIds: p.handInstIds.filter(x => x !== id),
        villainDeckInstIds: p.villainDeckInstIds.filter(x => x !== id),
        villainDiscardInstIds: p.villainDiscardInstIds.filter(x => x !== id),
        fateDeckInstIds: p.fateDeckInstIds.filter(x => x !== id),
        fateDiscardInstIds: p.fateDiscardInstIds.filter(x => x !== id),
      }),
    };
    return id;
  }

  private putAt(locId: LocationId, id: CardInstId, asHero: boolean, patch: object = {}, owner: PlayerId = this.me): CardInstId {
    this.s = {
      ...this.s,
      allCards: { ...this.s.allCards, [id]: { ...this.s.allCards[id], locationId: locId, ...patch } },
      players: this.s.players.map(p => {
        if (p.id !== owner) return p;
        const ls = p.locationStates[locId];
        return {
          ...p,
          locationStates: {
            ...p.locationStates,
            [locId]: asHero
              ? { ...ls, heroCardInstIds: [...ls.heroCardInstIds, id] }
              : { ...ls, villainCardInstIds: [...ls.villainCardInstIds, id] },
          },
        };
      }),
    };
    return id;
  }

  /** Carta de Villano (Aliado, Objeto, Maldición…) en una ubicación propia. */
  villainAt(locId: LocationId, prefix: string, patch: object = {}): CardInstId {
    return this.putAt(locId, this.take(prefix), false, patch);
  }

  /** Héroe del propio mazo de Destino en una ubicación propia. */
  heroAt(locId: LocationId, prefix: string): CardInstId {
    return this.putAt(locId, this.take(prefix), true);
  }

  /** Mano exacta: la actual vuelve al mazo y se reparten estas cartas. */
  hand(...prefixes: string[]): this {
    const ids = prefixes.map(p => this.take(p));
    this.s = {
      ...this.s,
      players: this.s.players.map(p => p.id !== this.me ? p : {
        ...p, villainDeckInstIds: [...p.handInstIds, ...p.villainDeckInstIds], handInstIds: ids,
      }),
    };
    return this;
  }

  /** Héroe del mazo de Destino del RIVAL en una ubicación del rival. */
  rivalHeroAt(locId: LocationId, prefix: string): CardInstId {
    return this.putAt(locId, this.take(prefix, this.rival), true, {}, this.rival);
  }

  /** Pone estas cartas, en este orden, encima del mazo de Destino del rival. */
  rivalFateTop(...prefixes: string[]): this {
    const ids = prefixes.map(p => this.take(p, this.rival));
    this.s = {
      ...this.s,
      players: this.s.players.map(p => p.id !== this.rival ? p : { ...p, fateDeckInstIds: [...ids, ...p.fateDeckInstIds] }),
    };
    return this;
  }

  rivalSet(patch: { power?: number; pawn?: LocationId }): this {
    return this.set(patch, this.rival);
  }

  set(patch: { power?: number; pawn?: LocationId }, owner: PlayerId = this.me): this {
    this.s = {
      ...this.s,
      players: this.s.players.map(p => p.id !== owner ? p : {
        ...p,
        ...(patch.power !== undefined ? { power: patch.power } : {}),
        ...(patch.pawn !== undefined ? { pawnLocationId: patch.pawn } : {}),
      }),
    };
    return this;
  }

  /** ¿Qué cartas con este prefijo hay en el tablero propio? */
  static onBoard(state: GameState, playerId: PlayerId, prefix: string): CardInstId[] {
    const p = state.players.find(x => x.id === playerId)!;
    return Object.values(p.locationStates).flatMap(ls => ls.villainCardInstIds)
      .filter(id => state.allCards[id]?.defId.startsWith(prefix));
  }
}
