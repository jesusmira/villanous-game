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

  // ── Conseguidos con la Fase 2 (mirar el turno siguiente) ────────────────────
  it('Maléfica juega el Cuervo cuando tiene Poder de sobra', () => {
    // El valor del Cuervo (una acción extra cada turno) solo se ve mirando el turno siguiente.
    // Antes de la Fase 2 prefería Destino + Ganar Poder (llegó a pasar 34 turnos en mano).
    const sc = new Scenario('maleficent', 'queen');
    sc.hand('mal_v_cuervo', 'mal_v_tirania', 'mal_v_malicia', 'mal_v_desaparecer').set({ power: 5, pawn: 'montanas' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(Scenario.onBoard(finalState, sc.me, 'mal_v_cuervo')).toHaveLength(1);
  }, TIMEOUT);

  // ── Manual de juego (reglas básicas por villano, ver core/ai/intent/playbook.ts) ──
  it('Garfio juega el Mapa de Nunca Jamás en cuanto puede pagarlo', () => {
    // Medido antes del manual: con el Mapa en mano y Poder para pagarlo, solo lo jugaba el 15 %.
    const sc = new Scenario('hook', 'queen');
    sc.hand('hook_v_mapa', 'hook_v_espadachin', 'hook_v_sable', 'hook_v_perspicaz').set({ power: 4, pawn: 'jollyroger' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(getPlayer(finalState, sc.me).locationStates['hangman'].isLocked).toBe(false);
  }, TIMEOUT);

  it('Maléfica juega una Maldición si puede pagarla y hay ubicaciones sin maldecir', () => {
    const sc = new Scenario('maleficent', 'queen');
    sc.hand('mal_v_selva', 'mal_v_salvaje', 'mal_v_siniestro', 'mal_v_tirania').set({ power: 3, pawn: 'montanas' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBeGreaterThanOrEqual(1);
  }, TIMEOUT);

  it('la Reina pone un Postigo en la única ubicación que le falta', () => {
    const sc = new Scenario('queen', 'maleficent');
    sc.villainAt('queen_patio', 'queen_v_treboles', { isWicket: true });
    sc.villainAt('queen_laberinto', 'queen_v_rombos', { isWicket: true });
    sc.villainAt('queen_tulgey', 'queen_v_picas', { isWicket: true });
    sc.villainAt('queen_conejoblanco', 'queen_v_corazones');
    sc.hand('queen_v_furia', 'queen_v_juicio', 'queen_v_lanza').set({ power: 2, pawn: 'queen_tulgey' });
    const { finalState } = planTurn(sc.s, sc.me);
    const covered = Object.values(getPlayer(finalState, sc.me).locationStates)
      .filter(ls => ls.villainCardInstIds.some(id => finalState.allCards[id]?.isWicket)).length;
    expect(covered).toBe(4);
  }, TIMEOUT);

  it('el Príncipe Juan derrota a Robin Hood si tiene Aliados para ello', () => {
    const sc = new Scenario('jhon', 'queen');
    sc.heroAt('jhon_iglesia', 'jhon_f_robin');
    sc.villainAt('jhon_iglesia', 'jhon_v_rino');
    sc.villainAt('jhon_iglesia', 'jhon_v_arqueros');
    sc.hand('jhon_v_avaricia', 'jhon_v_cobardia', 'jhon_v_flecha').set({ power: 2, pawn: 'jhon_bosque' });
    const { finalState } = planTurn(sc.s, sc.me);
    const robin = Object.values(getPlayer(finalState, sc.me).locationStates)
      .flatMap(ls => ls.heroCardInstIds).filter(id => finalState.allCards[id]?.defId === 'jhon_f_robin');
    expect(robin).toHaveLength(0);
  }, TIMEOUT);

  it('Maléfica con el Cuervo en mesa pone 2 Maldiciones en un turno', () => {
    // Combo: el Cuervo (antes de mover) pone una y Maléfica otra en su ubicación.
    const sc = new Scenario('maleficent', 'queen');
    sc.villainAt('cabana', 'mal_v_cuervo');
    // Sueño en vez de Fuego Verde: desde 2026-12-15 el Fuego Verde se guarda para el final (usuario).
    sc.hand('mal_v_selva', 'mal_v_sueno', 'mal_v_salvaje', 'mal_v_tirania').set({ power: 5, pawn: 'castillo' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(cursedLocations(finalState, sc.me)).toBe(2);
  }, TIMEOUT);

  it('regla común: con Juan cerca de ganar (15 Monedas) Maléfica va a por Destino', () => {
    // No gana el turno que viene (la carrera no salta), pero está a ≥ 70 %: el manual manda frenarle.
    const sc = new Scenario('maleficent', 'jhon');
    sc.rivalHeroAt('jhon_bosque', 'jhon_f_fraile');
    sc.rivalSet({ power: 15 });
    sc.hand('mal_v_salvaje', 'mal_v_siniestro', 'mal_v_tirania', 'mal_v_malicia').set({ power: 2, pawn: 'bosque' });
    const { audit } = planTurn(sc.s, sc.me);
    expect(audit.actionsTaken.some(a => a.label.startsWith('Destino'))).toBe(true);
  }, TIMEOUT);

  // ── Carrera de victoria (rival ≥ 70 %: ¿gana en su próximo turno?) ────────────
  it('Maléfica frena con Destino al Príncipe Juan cuando él ya tiene 21 Monedas', () => {
    // Juan gana al EMPEZAR su turno con ≥ 20: si Maléfica no le quita Poder en este turno,
    // pierde. Desde el Bosque no hay Destino: tiene que ir a Montañas o al Castillo y elegir
    // "Robar a los Ricos" (le quita 4) entre las cartas reveladas.
    const sc = new Scenario('maleficent', 'jhon');
    sc.rivalHeroAt('jhon_bosque', 'jhon_f_fraile');
    sc.rivalFateTop('jhon_f_skippy', 'jhon_f_robar');
    sc.rivalSet({ power: 21 });
    sc.hand('mal_v_selva', 'mal_v_salvaje', 'mal_v_tirania', 'mal_v_malicia').set({ power: 3, pawn: 'bosque' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(finalState.winner).not.toBe(sc.rival);
    expect(getPlayer(finalState, sc.rival).power).toBeLessThan(20);
  }, TIMEOUT * 2);

  it('la Reina juega el Reloj teniendo 3 Postigos', () => {
    // El Reloj da 1 de Poder por Postigo cada vez que se activa: un ingreso que crece. Antes de
    // la Fase 2 descartaba y robaba (llegó a pasar 23 turnos en mano).
    const sc = new Scenario('queen', 'maleficent');
    sc.villainAt('queen_patio', 'queen_v_treboles', { isWicket: true });
    sc.villainAt('queen_laberinto', 'queen_v_rombos', { isWicket: true });
    sc.villainAt('queen_tulgey', 'queen_v_picas', { isWicket: true });
    sc.hand('queen_v_reloj', 'queen_v_furia', 'queen_v_juicio').set({ power: 2, pawn: 'queen_conejoblanco' });
    const { finalState } = planTurn(sc.s, sc.me);
    expect(Scenario.onBoard(finalState, sc.me, 'queen_v_reloj')).toHaveLength(1);
  }, TIMEOUT);
});
