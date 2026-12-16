import { describe, it, expect } from 'vitest';
import { canMoveItemAlly } from '../core/engine/RuleEngine';
import { moveItemAlly } from '../core/engine/GameEngine';
import { getPlayer } from '../core/engine/stateHelpers';
import { planTurn } from '../core/ai/intent/planner';
import { CardType, TurnPhase } from '../core/types';
import type { GameState, PlayerId } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// Guía de Maléfica: "Para mover una Maldición usa la acción Mover un Objeto o un Aliado". Antes el
// motor solo dejaba mover Aliados y Objetos, y el combo clásico (apilar Maldiciones y repartirlas
// el turno final) era imposible.
const MOVE_SLOT_MONTANAS = 0; // Montañas Prohibidas: Mover · Jugar · +1 Poder · Destino

const cursedLocations = (s: GameState, me: PlayerId) =>
  Object.values(getPlayer(s, me).locationStates)
    .filter(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.cardType === CardType.CURSE)).length;

function atMontanas(sc: Scenario) {
  sc.set({ pawn: 'montanas' });
  sc.s = { ...sc.s, turnPhase: TurnPhase.ACTIVATE, usedActionSlotIndices: [] };
}

describe('Mover Maldiciones (Maléfica)', () => {
  it('una Maldición se puede mover a una ubicación adyacente', () => {
    const sc = new Scenario('maleficent', 'queen');
    const selva = sc.villainAt('montanas', 'mal_v_selva');
    atMontanas(sc);
    expect(canMoveItemAlly(sc.s, sc.me, selva, 'cabana', MOVE_SLOT_MONTANAS).valid).toBe(true);
    const after = moveItemAlly(sc.s, sc.me, selva, 'cabana', MOVE_SLOT_MONTANAS);
    expect(after.allCards[selva].locationId).toBe('cabana');
  });

  it('mover un Fuego Verde a la ubicación de Maléfica no lo descarta (no es ella la que se mueve)', () => {
    const sc = new Scenario('maleficent', 'queen');
    const fuego = sc.villainAt('cabana', 'mal_v_fuego');
    atMontanas(sc);
    const after = moveItemAlly(sc.s, sc.me, fuego, 'montanas', MOVE_SLOT_MONTANAS);
    expect(getPlayer(after, sc.me).locationStates.montanas.villainCardInstIds).toContain(fuego);
  });

  it('se puede mover una Maldición a la ubicación de Primavera (solo impide jugarlas)', () => {
    const sc = new Scenario('maleficent', 'queen');
    const selva = sc.villainAt('montanas', 'mal_v_selva');
    sc.heroAt('cabana', 'mal_f_primavera');
    atMontanas(sc);
    expect(canMoveItemAlly(sc.s, sc.me, selva, 'cabana', MOVE_SLOT_MONTANAS).valid).toBe(true);
  });

  it('IA: con 2 Maldiciones apiladas y Primavera al lado, el Cuervo le pasa una', () => {
    const sc = new Scenario('maleficent', 'queen');
    sc.villainAt('montanas', 'mal_v_selva');
    sc.villainAt('montanas', 'mal_v_sueno');
    sc.heroAt('cabana', 'mal_f_primavera');
    sc.villainAt('bosque', 'mal_v_cuervo');
    sc.hand('mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia', 'mal_v_risueno').set({ power: 0, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBeGreaterThanOrEqual(2);
  }, 60_000);
});
