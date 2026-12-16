import { describe, it, expect } from 'vitest';
import { getEffectDef } from '../core/villains/registry';
import { getPlayer } from '../core/engine/stateHelpers';
import { Scenario } from './helpers/aiScenario';

// Regla: un Héroe no puede salir de una ubicación bloqueada. Peter Pan no sale del Árbol del
// Ahorcado hasta que Garfio juega el Mapa de Nunca Jamás (antes, Starkey lo sacaba).
describe('Sr. Starkey y ubicaciones bloqueadas', () => {
  const setup = () => {
    const sc = new Scenario('hook', 'queen');
    const pp = sc.heroAt('hangman', 'hook_fate_peter_pan');
    const starkey = sc.villainAt('lagoon', 'hook_v_starkey');
    return { sc, pp, starkey };
  };
  const runStarkey = (sc: Scenario, starkey: string, pp: string) =>
    getEffectDef('hook_starkey_move_hero')!.execute(sc.s, {
      actingPlayerId: sc.me, cardInstId: starkey, targetCardInstId: pp, targetLocationId: 'lagoon',
    });

  it('no saca a Peter Pan del Árbol del Ahorcado bloqueado', () => {
    const { sc, pp, starkey } = setup();
    expect(getPlayer(sc.s, sc.me).locationStates.hangman.isLocked).toBe(true);
    const after = runStarkey(sc, starkey, pp);
    expect(after.allCards[pp].locationId).toBe('hangman');
  });

  it('sí lo mueve con el Árbol desbloqueado', () => {
    const { sc, pp, starkey } = setup();
    sc.s = {
      ...sc.s,
      players: sc.s.players.map(p => p.id !== sc.me ? p : {
        ...p, locationStates: { ...p.locationStates, hangman: { ...p.locationStates.hangman, isLocked: false } },
      }),
    };
    const after = runStarkey(sc, starkey, pp);
    expect(after.allCards[pp].locationId).toBe('lagoon');
  });
});
