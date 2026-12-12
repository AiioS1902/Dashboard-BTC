// Test sur le passé (backtest) des deux jauges, depuis 2018.
// Lancé par le job GitHub une fois par semaine ; écrit site/backtest.json.
// Indicateurs avec un historique gratuit : moyennes mobiles, variation 90 j, MVRV, Fear & Greed,
// dollar, taux 10 ans, M2, stablecoins. Sans historique (donc absents du test) : ETF, funding,
// open interest, dominance. Usage : node scripts/backtest.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { evaluate, DEFAULTS, BLOCKS } from '../site/score.js';
import { loadHistory, day } from './history.mjs';

const OUT = new URL('../site/backtest.json', import.meta.url);
// Avec --si-perime : ne relance que si le dernier test a plus de 6 jours ou si les règles (score.js) ont changé
const scoreHash = createHash('sha1').update(await readFile(new URL('../site/score.js', import.meta.url)) + await readFile(new URL(import.meta.url))).digest('hex').slice(0, 12);
if (process.argv.includes('--si-perime')) {
  const old = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => null);
  if (old && old.scoreHash === scoreHash && Date.now() - Date.parse(old.updated) < 6 * 864e5) { console.log('Backtest à jour'); process.exit(0); }
}
const START = '2018-02-01';
const SPLIT = '2023-01-01'; // poids réglés sur 2018-2022, vérifiés sur 2023-aujourd'hui

const { cm, dataAt, fwd } = await loadHistory();

// 2. Signal de chaque indicateur, jour par jour (données coupées à la date du jour : pas d'information future)
const ids = [];
const days = [];
for (let i = 0; i < cm.length; i++) {
  const t = cm[i].d;
  if (t < START) continue;
  const dt = dataAt(i);
  const ev = evaluate(dt);
  if (!ids.length) ids.push(...ev.rows.map((r) => r.id));
  days.push({ d: t, p: cm[i].p, fng: dt.fng?.value ?? null, s: ev.rows.map((r) => r.s), f7: fwd(i, 7), f30: fwd(i, 30), f90: fwd(i, 90), f180: fwd(i, 180), f365: fwd(i, 365) });
}
const blockOf = Object.fromEntries(evaluate({}).rows.map((r) => [r.id, r.block]));
const gaugeOf = (id) => BLOCKS.find((b) => b.id === blockOf[id])?.gauge;

// 3. Score d'une jauge pour un jeu de poids, et mesures de qualité
const gaugeScore = (day, w) => { let a = 0, b = 0; ids.forEach((id, k) => { const s = day.s[k]; if (s != null && w[id] > 0) { a += w[id] * s; b += w[id]; } }); return b ? Math.round((a / b) * 100) : null; };
function rank(a) { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2; i = j + 1; } return r; }
function spearman(x, y) {
  const ok = x.map((v, i) => [v, y[i]]).filter(([a, b]) => a != null && b != null);
  if (ok.length < 50) return null;
  const rx = rank(ok.map((v) => v[0])), ry = rank(ok.map((v) => v[1])), n = ok.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n, my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0; for (let i = 0; i < n; i++) { num += (rx[i] - mx) * (ry[i] - my); dx += (rx[i] - mx) ** 2; dy += (ry[i] - my) ** 2; }
  return Math.round((num / Math.sqrt(dx * dy)) * 1000) / 1000;
}
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const pctR = (x) => (x == null ? null : Math.round(x * 1000) / 10);
function buckets(list, scoreKey, fwd, cuts) {
  return cuts.map(([name, test]) => {
    const sel = list.filter((x) => x[scoreKey] != null && test(x[scoreKey]) && x[fwd] != null);
    return { name, jours: sel.length, rendementMoyen: pctR(mean(sel.map((x) => x[fwd]))), partPositive: sel.length ? Math.round((sel.filter((x) => x[fwd] > 0).length / sel.length) * 100) : null };
  });
}
const weightsOf = (cfg) => Object.fromEntries(ids.map((id) => [id, Number(cfg.ind[id]?.w) || 0]));
function report(w, label) {
  const dirW = Object.fromEntries(ids.map((id) => [id, gaugeOf(id) === 'dir' ? w[id] : 0]));
  const oppW = Object.fromEntries(ids.map((id) => [id, gaugeOf(id) === 'opp' ? w[id] : 0]));
  const rows = days.map((x) => ({ ...x, dir: gaugeScore(x, dirW), opp: gaugeScore(x, oppW) }));
  const part = (from, to) => rows.filter((x) => x.d >= from && x.d < to);
  const per = (list) => ({
    tendance: {
      correlation30j: spearman(list.map((x) => x.dir), list.map((x) => x.f30)),
      correlation90j: spearman(list.map((x) => x.dir), list.map((x) => x.f90)),
      parCategorie90j: buckets(list, 'dir', 'f90', [['Haussière', (v) => v > DEFAULTS.bullAt], ['Neutre', (v) => v >= DEFAULTS.bearAt && v <= DEFAULTS.bullAt], ['Baissière', (v) => v < DEFAULTS.bearAt]]),
    },
    opportunite: {
      correlation180j: spearman(list.map((x) => x.opp), list.map((x) => x.f180)),
      correlation365j: spearman(list.map((x) => x.opp), list.map((x) => x.f365)),
      parCategorie365j: buckets(list, 'opp', 'f365', [['Forte', (v) => v >= DEFAULTS.oppHigh], ['Moyenne', (v) => v > DEFAULTS.oppLow && v < DEFAULTS.oppHigh], ['Faible', (v) => v <= DEFAULTS.oppLow]]),
    },
  });
  return { label, poids: w, reglage: per(part(START, SPLIT)), verification: per(part(SPLIT, '9999')), tout: per(rows), rows };
}

// 4. Recherche des poids : grille sur les indicateurs testables, objectif = corrélation sur 2018-2022
const base = weightsOf(DEFAULTS);
const train = days.filter((x) => x.d < SPLIT);
const corrOn = (list, w, fwd) => spearman(list.map((x) => gaugeScore(x, w)), list.map((x) => x[fwd]));
function search(cands, fwd, gauge) {
  const grid = [0, 5, 10, 15, 20, 25];
  let best = null;
  const w = Object.fromEntries(ids.map((id) => [id, gaugeOf(id) === gauge && !cands.includes(id) ? base[id] : 0]));
  const rec = (k) => {
    if (k === cands.length) {
      if (!cands.some((id) => w[id] > 0)) return;
      const c = corrOn(train, w, fwd);
      if (c != null && (!best || c > best.c)) best = { c, w: { ...w } };
      return;
    }
    for (const g of grid) { w[cands[k]] = g; rec(k + 1); }
  };
  rec(0);
  return best;
}
const tested = ids.filter((id) => days.some((x) => x.s[ids.indexOf(id)] != null));
const dirC = tested.filter((id) => gaugeOf(id) === 'dir' && base[id] > 0);
const oppC = tested.filter((id) => gaugeOf(id) === 'opp' && base[id] > 0);
const bestDir = search(dirC, 'f90', 'dir');
const bestOpp = search(oppC, 'f365', 'opp');
const tuned = { ...base };
for (const id of dirC) tuned[id] = bestDir.w[id];
for (const id of oppC) tuned[id] = bestOpp.w[id];

// Étude dédiée au Fear & Greed : rendement futur selon son niveau, à plusieurs horizons
const fngDays = days.filter((x) => x.fng != null);
const FNG_BINS = [['0-10', 0, 10], ['10-25', 10, 25], ['25-45', 25, 45], ['45-55', 45, 55], ['55-75', 55, 75], ['75-90', 75, 90], ['90-100', 90, 101]];
function fngTable(list) {
  const line = (name, sel) => ({ name, jours: sel.length, ...Object.fromEntries(['f7', 'f30', 'f90', 'f365'].flatMap((h) => {
    const v = sel.filter((x) => x[h] != null);
    return [[`${h}Moyen`, pctR(mean(v.map((x) => x[h])))], [`${h}Positif`, v.length ? Math.round((v.filter((x) => x[h] > 0).length / v.length) * 100) : null]];
  })) });
  return [line('Tous les jours', list), ...FNG_BINS.map(([n, lo, hi]) => line(n, list.filter((x) => x.fng >= lo && x.fng < hi)))];
}
// Événements : première entrée sous 15 (peur extrême) ou au-dessus de 80 après 30 jours sans y être
function fngEvents(list, test, gap = 30) {
  const ev = []; let lastIn = -Infinity;
  list.forEach((x, i) => { if (test(x.fng)) { if (i - lastIn > gap) ev.push(x); lastIn = i; } });
  return { nombre: ev.length, dates: ev.map((x) => x.d), ...Object.fromEntries(['f7', 'f30', 'f90', 'f365'].map((h) => [h, pctR(mean(ev.filter((x) => x[h] != null).map((x) => x[h])))])) };
}
const fngStudy = {
  tout: fngTable(fngDays), reglage: fngTable(fngDays.filter((x) => x.d < SPLIT)), verification: fngTable(fngDays.filter((x) => x.d >= SPLIT)),
  correlation: Object.fromEntries(['f7', 'f30', 'f90', 'f365'].map((h) => [h, spearman(fngDays.map((x) => -x.fng), fngDays.map((x) => x[h]))])),
  entreesPeurExtreme: fngEvents(fngDays, (v) => v < 15), entreesAvidite: fngEvents(fngDays, (v) => v > 80),
};

const cur = report(base, 'Poids actuels');
const opt = report(tuned, 'Poids optimisés sur 2018-2022');
const strip = ({ rows, ...r }) => r;
await writeFile(OUT, JSON.stringify({
  updated: new Date().toISOString(), scoreHash,
  periode: { debut: days[0].d, fin: days.at(-1).d, reglageJusquA: SPLIT },
  testes: tested, absents: ids.filter((id) => !tested.includes(id) && base[id] > 0),
  actuels: strip(cur), optimises: strip(opt), fearGreed: fngStudy,
  // Jauges recalculées avec les poids actuels, pour l'historique affiché sur la page (3 dernières années)
  serie: cur.rows.filter((x) => x.d >= day(Date.now() - 3 * 365 * 864e5)).map((x) => [x.d, x.dir, x.opp]),
}));
console.log('Backtest', days[0].d, '->', days.at(-1).d, 'tendance', cur.verification.tendance.correlation90j, '->', opt.verification.tendance.correlation90j, '| opportunité', cur.verification.opportunite.correlation365j, '->', opt.verification.opportunite.correlation365j);
