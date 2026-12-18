import { CardType } from '../../types';
import type {
  GameState, PlayerId, CardInstId, LocationId, ConditionCtx,
} from '../../types';
import { EffectId, CardDefId } from '../effectIds';
import {
  getPlayer, updatePlayer, updateLocationState, updateCard, addLog, moveAttachedItems,
} from '../../engine/stateHelpers';
import { runEffects } from '../../engine/EffectEngine';
import { shuffle } from '../../utils/shuffle';
import { buildPlayCtx } from '../../ai/contextBuilder';
import { locName } from '../registry';

// ── Find Robin Hood anywhere and play him at targetLocId ──────────────────────
function findAndPlayRobinHood(
  state: GameState,
  playerId: PlayerId,
  targetLocId: LocationId,
): GameState {
  const player = getPlayer(state, playerId);

  // 1. Kingdom
  for (const [locId, locState] of Object.entries(player.locationStates)) {
    const heroId = locState.heroCardInstIds.find(
      id => state.allCards[id]?.defId === CardDefId.JHON_ROBIN_HOOD,
    );
    if (heroId) {
      let s = updateLocationState(state, playerId, locId, {
        heroCardInstIds: locState.heroCardInstIds.filter(id => id !== heroId),
      });
      const dest = getPlayer(s, playerId).locationStates[targetLocId];
      s = updateLocationState(s, playerId, targetLocId, {
        heroCardInstIds: [...dest.heroCardInstIds, heroId],
      });
      s = updateCard(s, heroId, { locationId: targetLocId });
      // Sus Objetos de Destino unidos viajan con él; antes se quedaban en la ubicación de origen,
      // sueltos (2026-12-18).
      s = moveAttachedItems(s, heroId, targetLocId);
      return addLog(s, `Robin Hood movido a ${locName(targetLocId)}.`);
    }
  }

  // 2. Fate discard
  let heroId = player.fateDiscardInstIds.find(
    id => state.allCards[id]?.defId === CardDefId.JHON_ROBIN_HOOD,
  );
  if (heroId) {
    let s = updatePlayer(state, playerId, {
      fateDiscardInstIds: player.fateDiscardInstIds.filter(id => id !== heroId),
    });
    const dest = getPlayer(s, playerId).locationStates[targetLocId];
    s = updateLocationState(s, playerId, targetLocId, {
      heroCardInstIds: [...dest.heroCardInstIds, heroId],
    });
    s = updateCard(s, heroId, { locationId: targetLocId });
    return addLog(s, `Robin Hood encontrado y jugado en ${locName(targetLocId)}.`);
  }

  // 3. Fate deck (reshuffle after)
  heroId = player.fateDeckInstIds.find(
    id => state.allCards[id]?.defId === CardDefId.JHON_ROBIN_HOOD,
  );
  if (heroId) {
    const newDeck = shuffle(player.fateDeckInstIds.filter(id => id !== heroId), { seed: state.rngSeed, key: `destino:${playerId}` });
    let s = updatePlayer(state, playerId, { fateDeckInstIds: newDeck });
    const dest = getPlayer(s, playerId).locationStates[targetLocId];
    s = updateLocationState(s, playerId, targetLocId, {
      heroCardInstIds: [...dest.heroCardInstIds, heroId],
    });
    s = updateCard(s, heroId, { locationId: targetLocId });
    return addLog(s, `Robin Hood encontrado en el mazo y jugado en ${locName(targetLocId)}.`);
  }

  return state;
}

// ── Cobardía condition handler ────────────────────────────────────────────────
function handleCobardia(s: GameState, reactingPlayerId: PlayerId, ctx: ConditionCtx): GameState {
  if (!ctx.allyInstId || !ctx.targetLocationId) return s;
  const ally = s.allCards[ctx.allyInstId];
  if (!ally || ally.cardType !== CardType.ALLY) return s;
  s = updatePlayer(s, reactingPlayerId, {
    handInstIds: getPlayer(s, reactingPlayerId).handInstIds.filter(id => id !== ctx.allyInstId),
  });
  const locState = getPlayer(s, reactingPlayerId).locationStates[ctx.targetLocationId];
  s = updateLocationState(s, reactingPlayerId, ctx.targetLocationId, {
    villainCardInstIds: [...locState.villainCardInstIds, ctx.allyInstId],
  });
  s = updateCard(s, ctx.allyInstId, { locationId: ctx.targetLocationId });
  // Ver el comentario equivalente en hook/resolvers.ts (handlePerspicaz): sin pasar por
  // buildPlayCtx, cualquier Aliado gratuito con un ON_PLAY que necesite un target calculado
  // (p. ej. mover un Héroe) recibiría `targetLocationId` mal interpretado como su propio
  // destino de colocación en vez del que su efecto realmente necesita.
  const playCtx = buildPlayCtx(s, reactingPlayerId, ctx.allyInstId, ctx.targetLocationId);
  s = runEffects(s, ctx.allyInstId, 'ON_PLAY', {
    actingPlayerId: reactingPlayerId,
    cardInstId: ctx.allyInstId,
    targetLocationId: ctx.targetLocationId,
    ...playCtx,
  });
  return addLog(s, `Cobardía: ${ally.name} jugado gratis en ${locName(ctx.targetLocationId)}.`);
}

export const conditionHandlers = {
  [EffectId.JHON_COBARDIA_COND]: handleCobardia,
};

// ── onVanquish: Lady Marian → find Robin Hood; Little John → return stored power ──
export function onVanquish(
  state: GameState,
  _playerId: PlayerId,
  heroInstId: CardInstId,
  heroLocId: LocationId,
): GameState {
  const hero = state.allCards[heroInstId];
  let s = state;
  if (hero?.defId === CardDefId.JHON_LADY_MARIAN) {
    s = findAndPlayRobinHood(s, hero.ownerId, heroLocId);
  }
  if (hero?.storedPower && hero.storedPower > 0) {
    const pj = getPlayer(s, hero.ownerId);
    s = updatePlayer(s, hero.ownerId, { power: pj.power + hero.storedPower });
    s = addLog(s, `${hero.name} devuelve ${hero.storedPower} Moneda(s) al Príncipe Juan.`);
    // Limpiar tras devolver: sin esto, un héroe que se recicla (Toby vuelve al mazo de Destino
    // en vez de descartarse para siempre) seguiría llevando este mismo storedPower marcado la
    // próxima vez que sea derrotado, regalando esas Monedas OTRA VEZ aunque nadie haya vuelto a
    // jugar Robar a los Ricos/Little John sobre él — confirmado con un script de reproducción:
    // 2a derrota de Toby sumaba +4 Poder fantasma sin ninguna carta nueva de por medio.
    s = updateCard(s, heroInstId, { storedPower: 0 });
  }
  return s;
}

// ── onHeroDiscarded: Toby returns to fate deck ────────────────────────────────
export function onHeroDiscarded(
  state: GameState,
  playerId: PlayerId,
  heroInstId: CardInstId,
): GameState {
  const hero = state.allCards[heroInstId];
  if (hero?.defId !== CardDefId.JHON_TOBY) return state;
  const player = getPlayer(state, playerId);
  const newDiscard = player.fateDiscardInstIds.filter(id => id !== heroInstId);
  const newDeck = shuffle([...player.fateDeckInstIds, heroInstId], { seed: state.rngSeed, key: `destino:${playerId}` });
  const s = updatePlayer(state, playerId, {
    fateDiscardInstIds: newDiscard,
    fateDeckInstIds: newDeck,
  });
  return addLog(s, 'Toby vuelve al mazo de Destino.');
}
