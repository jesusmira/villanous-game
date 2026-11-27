import { describe, it, expect } from 'vitest';
import { planTurn } from '../core/ai/intent/planner';
import { getPlayer } from '../core/engine/stateHelpers';
import { CardType } from '../core/types';
import type { GameState, PlayerId } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// Batería de situaciones de la IA: "con este tablero, la IA debe…". Fase 0 del plan de la IA
// nueva (búsqueda multi-turno). Cada fallo real que aparezca en una partida se añade aquí.
//
//  · `it`       → la IA actual ya lo hace bien: protege contra regresiones.
//  · `it.fails` → OBJETIVO de la IA nueva: hoy la IA falla (y por eso la prueba "pasa"). Cuando
//                 la IA lo resuelva, vitest avisará con un fallo: entonces hay que pasarla a `it`.

const TIMEOUT = 30_000; // planTurn simula muchas alternativas

const cursedLocations = (s: GameState, me: PlayerId) =>
  Object.values(getPlayer(s, me).locationStates)
    .filter(ls => ls.villainCardInstIds.some(id => s.allCards[id]?.cardType === CardType.CURSE)).length;

describe('IA: situaciones de prueba', () => {
  it('Maléfica sin Poder y con Fuego Verde en las ubicaciones de Poder: sale del callejón', () => {
    // Caso real (2026-11-25): rebotaba Castillo↔Cabaña turno tras turno con 0 de Poder.
    const sc = new Scenario('maleficent', 'queen');
    sc.villainAt('montanas', 'mal_v_fuego');
    sc.villainAt('bosque', 'mal_v_fuego');
    sc.heroAt('cabana', 'mal_f_guardias');
    sc.heroAt('castillo', 'mal_f_felipe');
    sc.hand('mal_v_salvaje', 'mal_v_siniestro', 'mal_v_dragon', 'mal_v_selva').set({ power: 0, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(getPlayer(finalState, sc.me).power).toBeGreaterThan(0);
  }, TIMEOUT);

  it('Maléfica con el Cuervo en mesa completa las 4 Maldiciones en un turno', () => {
    // El Cuervo juega una Maldición y Maléfica otra; moverlo no rompe el Fuego Verde.
    const sc = new Scenario('maleficent', 'queen');
    sc.villainAt('montanas', 'mal_v_fuego');
    sc.villainAt('bosque', 'mal_v_fuego');
    sc.villainAt('cabana', 'mal_v_cuervo');
    sc.hand('mal_v_selva', 'mal_v_sueno').set({ power: 8, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBe(4);
  }, TIMEOUT);

  it('Garfio juega el Estuche (casilla extra de Poder) cuando puede pagarlo', () => {
    const sc = new Scenario('hook', 'queen');
    sc.hand('hook_v_estuche', 'hook_v_obsesion', 'hook_v_perspicaz').set({ power: 4, pawn: 'skullrock' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(Scenario.onBoard(finalState, sc.me, 'hook_v_estuche')).toHaveLength(1);
  }, TIMEOUT);

  // ── Objetivos de la IA nueva ────────────────────────────────────────────────
  it.fails('OBJETIVO: Maléfica juega el Cuervo cuando tiene Poder de sobra', () => {
    // Hoy prefiere Destino + Ganar Poder: el valor del Cuervo (acción extra cada turno) solo se
    // ve mirando turnos futuros. Medido: hasta 34 turnos en mano.
    const sc = new Scenario('maleficent', 'queen');
    sc.hand('mal_v_cuervo', 'mal_v_tirania', 'mal_v_malicia', 'mal_v_desaparecer').set({ power: 5, pawn: 'montanas' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(Scenario.onBoard(finalState, sc.me, 'mal_v_cuervo')).toHaveLength(1);
  }, TIMEOUT);

  it.fails('OBJETIVO: la Reina juega el Reloj teniendo 3 Postigos', () => {
    // El Reloj da 1 de Poder por Postigo cada vez que se activa: un ingreso que crece. Hoy
    // descarta y roba. Medido: hasta 23 turnos en mano.
    const sc = new Scenario('queen', 'maleficent');
    sc.villainAt('queen_patio', 'queen_v_treboles', { isWicket: true });
    sc.villainAt('queen_laberinto', 'queen_v_rombos', { isWicket: true });
    sc.villainAt('queen_tulgey', 'queen_v_picas', { isWicket: true });
    sc.hand('queen_v_reloj', 'queen_v_furia', 'queen_v_juicio').set({ power: 2, pawn: 'queen_conejoblanco' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(Scenario.onBoard(finalState, sc.me, 'queen_v_reloj')).toHaveLength(1);
  }, TIMEOUT);
});
