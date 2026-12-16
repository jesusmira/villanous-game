import { describe, it, expect } from 'vitest';
import { chooseConditionResolution } from '../core/ai/conditionAI';
import { resolveCondition } from '../core/engine/PendingStateResolver';
import { getPlayer } from '../core/engine/stateHelpers';
import { CardType } from '../core/types';
import type { CardInstId, ConditionTriggerType } from '../core/types';
import { Scenario } from './helpers/aiScenario';

// Revisión 2026-12-14: la IA ignoraba siempre Malicia, Tiranía (Maléfica), Furia y Juicio (Reina).
const handId = (sc: Scenario, prefix: string): CardInstId =>
  getPlayer(sc.s, sc.me).handInstIds.find(id => sc.s.allCards[id]?.defId.startsWith(prefix))!;
const pending = (sc: Scenario, trigger: ConditionTriggerType, ...ids: CardInstId[]) =>
  ({ reactingPlayerId: sc.me, triggerType: trigger, eligibleCardInstIds: ids });

describe('IA: condiciones en el turno del rival', () => {
  it('Malicia derrota al Héroe que estorba (Primavera) antes que a otro más fuerte que no estorba', () => {
    // Desde 2026-12-15 un Héroe sobre una Maldición ya no cuenta como estorbo (usuario).
    const sc = new Scenario('maleficent', 'jhon');
    sc.heroAt('montanas', 'mal_f_estefano');
    const guardias = sc.heroAt('cabana', 'mal_f_primavera');
    sc.hand('mal_v_malicia', 'mal_v_tirania', 'mal_v_risueno', 'mal_v_salvaje');
    const res = chooseConditionResolution(sc.s, pending(sc, 'VANQUISH_4PLUS', handId(sc, 'mal_v_malicia')));
    expect(res.condInstId).toBe(handId(sc, 'mal_v_malicia'));
    expect(res.ctx.targetCardInstId).toBe(guardias);
  });

  it('Tiranía descarta 3 cartas que no son Maldiciones', () => {
    const sc = new Scenario('maleficent', 'jhon');
    sc.hand('mal_v_tirania', 'mal_v_fuego', 'mal_v_risueno', 'mal_v_salvaje', 'mal_v_desaparecer');
    const res = chooseConditionResolution(sc.s, pending(sc, 'ALLY_3PLUS', handId(sc, 'mal_v_tirania')));
    expect(res.condInstId).toBe(handId(sc, 'mal_v_tirania'));
    expect(res.ctx.discardInstIds).toHaveLength(3);
    expect(res.ctx.discardInstIds!.every(id => sc.s.allCards[id]?.cardType !== CardType.CURSE)).toBe(true);
  });

  it('Obsesión (Garfio): descarta los no-Héroes de arriba y Peter Pan va al Árbol del Ahorcado', () => {
    // Carta física (foto del usuario, 2026-12-14): revela TU mazo de Destino hasta un Héroe.
    const sc = new Scenario('hook', 'jhon');
    sc.hand('hook_v_obsesion', 'hook_v_canon', 'hook_v_susto', 'hook_v_estuche');
    const me = getPlayer(sc.s, sc.me);
    const find = (defId: string) => me.fateDeckInstIds.find(id => sc.s.allCards[id]?.defId.startsWith(defId))!;
    const burla = find('hook_f_burla'), polvo = find('hook_f_polvo'), pp = find('hook_fate_peter_pan');
    sc.s = { ...sc.s, players: sc.s.players.map(p => p.id !== sc.me ? p : {
      ...p, fateDeckInstIds: [burla, polvo, pp, ...p.fateDeckInstIds.filter(id => ![burla, polvo, pp].includes(id))],
    }) };
    const obs = handId(sc, 'hook_v_obsesion');
    const res = chooseConditionResolution(sc.s, pending(sc, 'VANQUISH_4PLUS', obs));
    expect(res.condInstId).toBe(obs);
    const after = resolveCondition({ ...sc.s, pendingCondition: pending(sc, 'VANQUISH_4PLUS', obs) }, res.condInstId, res.ctx);
    const p = getPlayer(after, sc.me);
    expect(p.locationStates.hangman.heroCardInstIds).toContain(pp);
    expect(p.fateDiscardInstIds).toEqual(expect.arrayContaining([burla, polvo]));
    const rival = getPlayer(after, sc.rival);
    expect(Object.values(rival.locationStates).some(ls => ls.heroCardInstIds.includes(pp))).toBe(false);
  });

  it('Juicio (Reina, +3 de Poder) se juega siempre', () => {
    const sc = new Scenario('queen', 'jhon');
    sc.hand('queen_v_juicio', 'queen_v_lanza', 'queen_v_furia', 'queen_v_menguar');
    const res = chooseConditionResolution(sc.s, pending(sc, 'ALLY_3PLUS', handId(sc, 'queen_v_juicio')));
    expect(res.condInstId).toBe(handId(sc, 'queen_v_juicio'));
  });
});
