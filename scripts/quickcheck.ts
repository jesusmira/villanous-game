// ─── Prueba rápida de la IA (capa B) ───────────────────────────────────────────────
//
// Cada villano juega N partidas (10 por defecto) contra UN rival de referencia fijo, no todos
// contra todos: con V villanos son V tandas, no V·(V−1)/2. Las tandas corren en paralelo (un
// proceso por villano). Partida i → semilla base + i (cada partida, un barajado distinto).
// Semilla base AL AZAR por defecto (usuario, 2026-12-16: con la base fija 1 todas las mediciones
// repetían los mismos 10 repartos y la IA podía ajustarse a esas partidas concretas). Se imprime en
// la cabecera; con --seed S se repite exactamente una medición (p. ej. para comparar dos versiones
// de la IA sobre los mismos repartos).
//
// Uso:
//   npx tsx scripts/quickcheck.ts [N] [--vs villano] [--sin-manual] [--seed S] [--solo-villano v] [--mal-espera]
//   (por defecto: rival de referencia = Príncipe Juan; para el propio Juan, la Reina)
//   El manual de juego lo usa SOLO el villano que se mide: el rival de referencia juega siempre
//   sin manual, para que cada cifra diga exactamente lo que aporta ese manual.
//   --mal-espera: experimento de Maléfica, guardar la última Maldición para el combo del Cuervo.
//   --mal-golpe: experimento de Maléfica, "golpe final" (no exponer Maldiciones hasta poder cerrar).
//   --mal-fuego-final: experimento de Maléfica, guardar los Fuego Verde para cerrar las últimas ubicaciones.
//   --mal-base: plan del jugador (Maléfica vive en El Bosque, Fuego Verde fuera de su ruta).
//   --mal-combo-sin-destino: Maléfica solo cierra las 4 ubicaciones si el rival no tendrá Destino.
//   --mal-fuego-normal: Fuego Verde se juega con normalidad (no guardado para el final).
//   --mal-tapar P: prioridad de "tapar el Destino del rival" (por defecto 89).
//   --arquetipo A: fuerza el arquetipo (aggro|combo|control|midrange|ninguno) del villano medido.
//   --sin-suelo-parar: planificador como antes del 2026-12-09 (ver plannerOptions.stopFloor).
//   --frenar P: progreso del rival (0-100) desde el que la regla común hace Destino (por defecto 70).
//
// La medición completa (todos contra todos, 50 partidas) sigue siendo scripts/simulate.ts:
// solo antes de subir a main.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInitialState } from '../src/core/engine/GameEngine';
import { runAIStep } from '../src/core/ai/runAIStep';
import { setPlaybookEnabled, playbookOptions } from '../src/core/ai/intent/playbook';
import { plannerOptions } from '../src/core/ai/intent/planner';
import { getAllPlugins } from '../src/core/villains/registry';
import { getWinProgress } from '../src/core/ai/intent/context';
import { maleficentPlaybookOptions } from '../src/core/villains/maleficent/playbook';
import type { VillainId } from '../src/core/types';
import type { Archetype } from '../src/core/ai/intent/types';

const args = process.argv.slice(2);
const flag = (name: string) => args.indexOf(name);
const valueOf = (name: string) => (flag(name) >= 0 ? args[flag(name) + 1] : undefined);
const N = Number(args.find((a, i) => /^\d+$/.test(a) && !args[i - 1]?.startsWith('--')) ?? 10);
const noPlaybook = flag('--sin-manual') >= 0;
const seedArg = valueOf('--seed');
// Ciclo del Cuervo de Maléfica (experimento, apagado por defecto).
if (flag('--mal-ciclo') >= 0) maleficentPlaybookOptions.ravenCycle = true;
const seed = seedArg !== undefined ? Number(seedArg) : 1 + Math.floor(Math.random() * 1_000_000);
const vsArg = valueOf('--vs') as VillainId | undefined;
const solo = valueOf('--solo') as VillainId | undefined;
const only = valueOf('--solo-villano') as VillainId | undefined;
if (flag('--mal-espera') >= 0) maleficentPlaybookOptions.holdForRavenCombo = true;
if (flag('--mal-golpe') >= 0) maleficentPlaybookOptions.finalBlow = true;
if (flag('--mal-fuego-final') >= 0) maleficentPlaybookOptions.fuegoAlFinal = true;
if (flag('--mal-base') >= 0) maleficentPlaybookOptions.planBase = true;
if (flag('--mal-combo-sin-destino') >= 0) maleficentPlaybookOptions.comboSinDestino = true;
if (flag('--mal-fuego-normal') >= 0) maleficentPlaybookOptions.fuegoAlFinal = false;
// --mal-tapar P: prioridad de la regla 'mal-tapar-destino' (por defecto la del código, 89).
const taparArg = valueOf('--mal-tapar');
if (taparArg) {
  const rule = getAllPlugins().find(p => p.id === 'maleficent')?.playbook?.find(r => r.id === 'mal-tapar-destino');
  if (rule) rule.priority = Number(taparArg);
}
const archArg = valueOf('--arquetipo');
if (flag('--sin-suelo-parar') >= 0) plannerOptions.stopFloor = false;
if (valueOf('--frenar')) playbookOptions.stopRivalFrom = Number(valueOf('--frenar'));
const MAX_STEPS = 3000;

const refFor = (v: VillainId): VillainId => vsArg && vsArg !== v ? vsArg : v === 'jhon' ? 'queen' : 'jhon';

interface Result {
  villain: VillainId; rival: VillainId; games: number; wins: number; losses: number; stalled: number;
  rounds: number; turns: number; emptyTurns: number; ruleActions: Record<string, number>; seconds: number;
  /** Turnos propios en los que el progreso del objetivo no subió (2026-12-14: "dime cuáles no
   *  hacen nada"). Para Juan el progreso es su Poder; Reina, Postigos; Maléfica, Maldiciones. */
  stuckTurns: number;
  /** Partidas terminadas en 20 rondas o menos (objetivo del usuario). */
  under20: number;
  roundsList: number[];
}

function runOne(villain: VillainId): Result {
  setPlaybookEnabled(noPlaybook ? false : [villain]);
  if (archArg) playbookOptions.archetypeOverride[villain] = archArg === 'ninguno' ? null : archArg as Archetype;
  const rival = refFor(villain);
  const t0 = Date.now();
  const r: Result = { villain, rival, games: N, wins: 0, losses: 0, stalled: 0, rounds: 0, turns: 0, emptyTurns: 0, ruleActions: {}, seconds: 0, stuckTurns: 0, under20: 0, roundsList: [] };
  for (let g = 0; g < N; g++) {
    let s = createInitialState({
      player1: { villainId: villain, isAI: true, name: villain },
      player2: { villainId: rival, isAI: true, name: rival },
      startingPlayerIndex: (g % 2) as 0 | 1,
      seed: seed + g,
    });
    const me = s.players[0].id;
    for (let step = 0; step < MAX_STEPS && !s.winner; step++) {
      const { final, audit } = runAIStep(s);
      if (final === s && !final.winner) break;
      if (audit && audit.playerId === me) {
        r.turns++;
        if (getWinProgress(final, me) <= getWinProgress(s, me)) r.stuckTurns++;
        if (audit.actionsTaken.length === 0) r.emptyTurns++;
        for (const a of audit.actionsTaken) if (a.rule) r.ruleActions[a.rule] = (r.ruleActions[a.rule] ?? 0) + 1;
      }
      s = final;
    }
    if (s.winner === me) r.wins++;
    else if (s.winner) r.losses++;
    else r.stalled++;
    if (s.winner) r.rounds += s.roundNumber;
    r.roundsList.push(s.roundNumber);
    if (s.winner && s.roundNumber <= 20) r.under20++;
  }
  r.seconds = (Date.now() - t0) / 1000;
  return r;
}

if (solo) {
  // Proceso hijo: una sola tanda, resultado en JSON por stdout.
  process.stdout.write(JSON.stringify(runOne(solo)));
} else {
  const villains = only ? [only] : getAllPlugins().map(p => p.id);
  const self = fileURLToPath(import.meta.url);
  const passthrough = args.filter((a, i) => a !== '--solo' && args[i - 1] !== '--solo');
  // Todas las tandas con la misma semilla base (la elegida aquí si no se pasó --seed).
  if (seedArg === undefined) passthrough.push('--seed', String(seed));
  console.log(`Prueba rápida: ${N} partidas por villano contra un rival de referencia (sin manual) · semilla ${seed} · manual del villano medido ${noPlaybook ? 'APAGADO' : 'encendido'}${maleficentPlaybookOptions.holdForRavenCombo ? ' · Maléfica guarda Maldiciones para el combo' : ''}${maleficentPlaybookOptions.finalBlow ? ' · Maléfica: golpe final' : ''}${maleficentPlaybookOptions.fuegoAlFinal ? ' · Maléfica: Fuego Verde al final' : ''}${maleficentPlaybookOptions.planBase ? ' · Maléfica: plan base' : ''}${maleficentPlaybookOptions.ravenCycle ? ' · Maléfica: ciclo del Cuervo' : ''}${maleficentPlaybookOptions.comboSinDestino ? ' · Maléfica: combo sin Destino' : ''}${maleficentPlaybookOptions.fuegoAlFinal ? '' : ' · Fuego Verde normal'}${taparArg ? ` · tapar Destino ${taparArg}` : ''}${archArg ? ` · arquetipo: ${archArg}` : ''}${plannerOptions.stopFloor ? '' : ' · SIN suelo de parar'}\n`);
  const t0 = Date.now();
  const results = await Promise.all(villains.map(v => new Promise<Result>((resolve, reject) => {
    let out = '';
    const child = spawn(process.execPath, [...process.execArgv, self, ...passthrough, '--solo', v], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.on('data', d => { out += d; });
    child.on('exit', code => (code === 0 ? resolve(JSON.parse(out) as Result) : reject(new Error(`${v}: código ${code}`))));
  })));
  for (const r of results) {
    const decided = r.wins + r.losses;
    console.log(`${r.villain} vs ${r.rival}: gana ${r.wins}/${r.games}  (pierde ${r.losses}, estancadas ${r.stalled})`
      + `  · rondas medias ${decided ? (r.rounds / decided).toFixed(1) : '-'}`
      + `  · turnos vacíos ${r.turns ? ((100 * r.emptyTurns) / r.turns).toFixed(1) : 0} %  · ${r.seconds.toFixed(0)} s`);
    console.log(`    acaban en ≤ 20 rondas: ${r.under20}/${r.games} · turnos sin avanzar el objetivo: ${r.turns ? ((100 * r.stuckTurns) / r.turns).toFixed(0) : 0} % · rondas por partida ${JSON.stringify(r.roundsList)}`);
    for (const [rule, n] of Object.entries(r.ruleActions)) console.log(`    regla "${rule}": ${n}×`);
  }
  console.log(`\nTotal: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
