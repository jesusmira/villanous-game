import { describe, it, expect } from 'vitest';
import { endTurn } from '../core/engine/actions/turn';
import { checkWin, discardCardFromKingdom } from '../core/engine/stateHelpers';
import { CardType } from '../core/types';
import type { GameState, PlayerId } from '../core/types';
import {
  makeState, makeJhonState, malId, hookId, jhonId,
  placeVillainCard, setPower, setCurrentPlayer,
} from './helpers/factories';

// Maléfica y el Príncipe Juan tienen objetivos "Empieza tu turno con…": cumplirlos a mitad de
// turno no da la victoria; el rival tiene su turno entero para impedirlo.

const MAL_LOCATIONS = ['montanas', 'cabana', 'bosque', 'castillo'];

/** Pone una Maldición distinta en cada ubicación de Maléfica. */
function curseEverywhere(state: GameState, id: PlayerId): { s: GameState; curses: string[] } {
  // Cualquier Maldición sirve (estén en el mazo o en la mano inicial, que se reparte al azar).
  const curses = Object.keys(state.allCards)
    .filter(k => state.allCards[k]?.ownerId === id && state.allCards[k]?.cardType === CardType.CURSE)
    .slice(0, MAL_LOCATIONS.length);
  let s = state;
  MAL_LOCATIONS.forEach((loc, i) => { s = placeVillainCard(s, id, loc, curses[i]); });
  return { s, curses };
}

describe('Maléfica: "Empieza tu turno con una Maldición en cada ubicación"', () => {
  it('completar las 4 Maldiciones a mitad de turno no da la victoria', () => {
    const base = makeState();
    const id = malId(base);
    let { s } = curseEverywhere(setCurrentPlayer(base, id), id);
    s = checkWin(s);
    expect(s.winner).toBeNull();
  });

  it('gana al empezar su siguiente turno si las 4 siguen ahí', () => {
    const base = makeState();
    const id = malId(base);
    let { s } = curseEverywhere(setCurrentPlayer(base, id), id);
    s = endTurn(s);                 // empieza el turno del rival: Maléfica aún no gana
    expect(s.winner).toBeNull();
    s = endTurn(s);                 // empieza el turno de Maléfica
    expect(s.winner).toBe(id);
  });

  it('no gana si el rival le quita una Maldición durante su turno', () => {
    const base = makeState();
    const id = malId(base);
    const placed = curseEverywhere(setCurrentPlayer(base, id), id);
    const { curses } = placed;
    let s = endTurn(placed.s);      // turno del rival
    s = discardCardFromKingdom(s, curses[0]);
    s = endTurn(s);                 // vuelve Maléfica, con 3 de 4
    expect(s.winner).toBeNull();
  });

  it('no gana al empezar el turno del RIVAL aunque tenga las 4', () => {
    const base = makeState();
    const id = malId(base);
    let { s } = curseEverywhere(setCurrentPlayer(base, hookId(base)), id);
    s = endTurn(s);                 // empieza el turno de Maléfica → gana
    expect(s.winner).toBe(id);
    // Y al revés: con el turno del rival empezando, no.
    let { s: s2 } = curseEverywhere(setCurrentPlayer(base, id), id);
    s2 = endTurn(s2);
    expect(s2.winner).toBeNull();
  });
});

describe('Príncipe Juan: "Empieza tu turno con al menos 20 Monedas de Poder"', () => {
  it('llegar a 20 a mitad de turno no da la victoria; al empezar su turno, sí', () => {
    const base = makeJhonState();
    const id = jhonId(base);
    let s = setPower(setCurrentPlayer(base, id), id, 20);
    s = checkWin(s);
    expect(s.winner).toBeNull();
    s = endTurn(s);                 // turno del rival
    expect(s.winner).toBeNull();
    s = endTurn(s);                 // empieza el turno de Juan
    expect(s.winner).toBe(id);
  });

  it('no gana si baja de 20 antes de que empiece su turno', () => {
    const base = makeJhonState();
    const id = jhonId(base);
    let s = setPower(setCurrentPlayer(base, id), id, 20);
    s = endTurn(s);
    s = setPower(s, id, 19);        // p. ej. el rival le roba Poder
    s = endTurn(s);
    expect(s.winner).toBeNull();
  });
});
