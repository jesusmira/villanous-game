import { describe, it, expect } from 'vitest';
import { activateRaven } from '../core/engine/actions/turn';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { ActionType, TurnPhase } from '../core/types';
import { resolveCuervo } from '../core/engine/PendingStateResolver';
import { Scenario } from './helpers/aiScenario';

// El Cuervo tiene que moverse a OTRA ubicación para hacer su acción (usuario, 2026-12-15):
// "muévelo a cualquier ubicación y lleva a cabo una de las acciones disponibles" en la nueva.
describe('El Cuervo tiene que moverse', () => {
  it('a su misma ubicación no hace nada y sigue disponible; a otra, sí actúa', () => {
    const sc = new Scenario('maleficent', 'jhon');
    const raven = sc.villainAt('cabana', 'mal_v_cuervo');
    const s0 = { ...sc.s, turnPhase: TurnPhase.MOVE };

    const same = activateRaven(s0, sc.me, raven, 'cabana');
    expect(same).toBe(s0);
    expect(getPlayer(same, sc.me).ravenUsedThisTurn).toBeFalsy();

    const moved = activateRaven(s0, sc.me, raven, 'bosque');
    expect(moved.allCards[raven].locationId).toBe('bosque');
    expect(getPlayer(moved, sc.me).ravenUsedThisTurn).toBe(true);
  });

  it('partida real vs la Reina (ronda 15): el Cuervo actúa y Maléfica juega su Fuego Verde', () => {
    // Antes: la única acción que se le ofrecía al Cuervo en El Bosque/La Cabaña era "Fuego Verde
    // allí" (prohibido por el plan base), así que no hacía nada; y fuegoAlFinal guardaba los dos
    // Fuego Verde con 7 de Poder. 7 rondas sin avanzar.
    const sc = new Scenario('maleficent', 'queen');
    const raven = sc.villainAt('castillo', 'mal_v_cuervo');
    sc.villainAt('castillo', 'mal_v_siniestro');
    sc.heroAt('montanas', 'mal_f_estefano');
    sc.heroAt('montanas', 'mal_f_felipe');
    sc.heroAt('cabana', 'mal_f_aurora');
    sc.hand('mal_v_fuego', 'mal_v_fuego', 'mal_v_malicia', 'mal_v_tirania').set({ power: 7, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(finalState.allCards[raven].locationId).not.toBe('castillo');
    const fuegos = Object.values(getPlayer(finalState, sc.me).locationStates)
      .flatMap(ls => ls.villainCardInstIds).filter(id => finalState.allCards[id]?.defId.startsWith('mal_v_fuego'));
    expect(fuegos.length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it('mover el Cuervo a una ubicación con Sueño Sin Sueños no la rompe; jugar allí un Aliado, sí', () => {
    // Usuario (2026-12-15): el Cuervo ya está jugado; moverlo no es jugar un Aliado.
    const sc = new Scenario('maleficent', 'jhon');
    const raven = sc.villainAt('cabana', 'mal_v_cuervo');
    const sueno = sc.villainAt('bosque', 'mal_v_sueno');
    sc.hand('mal_v_risueno', 'mal_v_tirania', 'mal_v_malicia', 'mal_v_salvaje').set({ power: 5 });
    const s0 = { ...sc.s, turnPhase: TurnPhase.MOVE };
    const moved = activateRaven(s0, sc.me, raven, 'bosque');
    expect(moved.allCards[sueno].locationId).toBe('bosque');
    const gained = resolveCuervo(moved, ActionType.GAIN_POWER, {});
    expect(gained.allCards[sueno].locationId).toBe('bosque');
    const ally = getPlayer(moved, sc.me).handInstIds.find(id => moved.allCards[id]?.defId.startsWith('mal_v_risueno'))!;
    const played = resolveCuervo(moved, ActionType.PLAY_CARD, { cardInstId: ally, targetLocationId: 'bosque' });
    expect(played.allCards[sueno].locationId).toBeFalsy();
  });

  it('después de mover el peón ya no se puede usar ese turno', () => {
    // Usuario (2026-12-15): primero el Cuervo, luego el peón; si el peón mueve primero, el Cuervo
    // se queda donde está y no hace ninguna acción.
    const sc = new Scenario('maleficent', 'jhon');
    const raven = sc.villainAt('cabana', 'mal_v_cuervo');
    const afterPawn = { ...sc.s, turnPhase: TurnPhase.ACTIVATE };
    const res = activateRaven(afterPawn, sc.me, raven, 'bosque');
    expect(res).toBe(afterPawn);
    expect(res.allCards[raven].locationId).toBe('cabana');
  });
});
