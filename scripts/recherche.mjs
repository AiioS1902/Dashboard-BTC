// Recherche (lancée à la main ou par le job de test) : compare des variantes de la jauge Tendance
// et du modèle de prévision à 3 mois sur l'historique gratuit. N'écrit rien, affiche des tableaux.
// Usage : node scripts/recherche.mjs
import { evaluate, predictFeatures, liquidityRegime } from '../site/score.js';
import { loadHistory } from './history.mjs';

const { cm, dataAt, fwd } = await loadHistory();
const START = '2014-01-01', SPLIT = '2019-01-01', SPLIT2 = '2023-01-01';
const sma = (a, n) => (a.length >= n ? a.slice(-n).reduce((x, y) => x + y, 0) / n : null);

// ---------- 1. Jauge Tendance ----------
// Signaux candidats (-1..+1), calculés avec les seules données connues le jour même
const CAND = {
  ma: (d, e) => e.ma,
  mom90: (d, e) => e.momentum,
  slope200: (d) => { const c = d.price.closes.map((x) => x[1]); const a = sma(c, 200), b = sma(c.slice(0, -30), 200); return a && b ? (a > b * 1.01 ? 1 : a < b * 0.99 ? -1 : 0) : null; },
  mayer: (d) => { const c = d.price.closes.map((x) => x[1]); const m = sma(c, 200); if (!m) return null; const r = c.at(-1) / m; return r > 1.1 ? 1 : r < 0.9 ? -1 : 0; },
  wma: (d) => (d.wma200 ? (d.price.last > d.wma200.value * 1.3 ? 1 : d.price.last < d.wma200.value ? -1 : 0) : null),
  mom30: (d) => { const c = d.price.closes; if (c.length < 31) return null; const r = c.at(-1)[1] / c.at(-31)[1] - 1; return r > 0.05 ? 1 : r < -0.05 ? -1 : 0; },
  dollar: (d, e) => e.dollar, us10y: (d, e) => e.us10y, m2: (d, e) => e.m2, stables: (d, e) => e.stables,
  liq: (d) => liquidityRegime(d).s,
  // Volatilité 30 j (écart-type des variations journalières, annualisé) : sert à la profondeur des ordres
  vol: (d) => { const c = d.price.closes.map((x) => x[1]).slice(-31); if (c.length < 31) return null; const r = c.slice(1).map((v, i) => Math.log(v / c[i])); return -Math.sqrt(r.reduce((a, x) => a + x * x, 0) / r.length) * Math.sqrt(365); },
};
const days = [];
for (let i = 0; i < cm.length; i++) {
  if (cm[i].d < START) continue;
  const dt = dataAt(i), ev = evaluate(dt);
  const e = Object.fromEntries(ev.rows.map((r) => [r.id, r.s]));
  const s = {};
  for (const [k, f] of Object.entries(CAND)) { try { s[k] = f(dt, e); } catch { s[k] = null; } }
  // Creux à venir : plus bas des 30 jours suivants par rapport au prix du jour (utile pour placer des ordres)
  let lo = Infinity; for (let k = 1; k <= 30 && cm[i + k]; k++) lo = Math.min(lo, cm[i + k].p);
  days.push({ d: cm[i].d, s, f30: fwd(i, 30), f90: fwd(i, 90), dip30: isFinite(lo) ? lo / cm[i].p - 1 : null });
}
function rank(a) { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = new Array(a.length); for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2; i = j + 1; } return r; }
function spearman(x, y) {
  const ok = x.map((v, i) => [v, y[i]]).filter(([a, b]) => a != null && b != null);
  if (ok.length < 50) return null;
  const rx = rank(ok.map((v) => v[0])), ry = rank(ok.map((v) => v[1])), n = ok.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n, my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0; for (let i = 0; i < n; i++) { num += (rx[i] - mx) * (ry[i] - my); dx += (rx[i] - mx) ** 2; dy += (ry[i] - my) ** 2; }
  return dx && dy ? Math.round((num / Math.sqrt(dx * dy)) * 100) / 100 : null;
}
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const pc = (x) => (x == null ? '   –' : (Math.round(x * 1000) / 10).toFixed(1).padStart(6));
const combo = (w) => (x) => { let a = 0, b = 0; for (const [k, v] of Object.entries(w)) if (x.s[k] != null) { a += v * x.s[k]; b += v; } return b ? (a / b) * 100 : null; };
const VARIANTS = {
  actuelle: { ma: 20, mom90: 15, dollar: 5, us10y: 5, stables: 5, m2: 5 },
  prixSeul: { ma: 20, mom90: 15 },
  prixPente: { ma: 20, mom90: 15, slope200: 15 },
  prixPenteWma: { ma: 20, mom90: 15, slope200: 15, wma: 10 },
  prixLiq: { ma: 20, mom90: 15, slope200: 15, liq: 10, stables: 5 },
  prixLiqWma: { ma: 20, mom90: 15, slope200: 15, wma: 10, liq: 10, stables: 5 },
  court: { mom30: 15, ma: 20, slope200: 10 },
  macroSeule: { dollar: 5, us10y: 5, stables: 5, m2: 5 },
  liqSeule: { liq: 10 },
  penteDollar: { ma: 20, mom90: 15, slope200: 15, dollar: 10 },
  penteDollarStables: { ma: 20, mom90: 15, slope200: 15, dollar: 10, stables: 5 },
  penteForte: { ma: 20, mom90: 10, slope200: 20, dollar: 10, stables: 5 },
};
const periods = [['2014-2018', START, SPLIT], ['2019-2022', SPLIT, SPLIT2], ['2023-2026', SPLIT2, '9999'], ['tout', START, '9999']];
console.log('\n=== Indicateurs seuls : corrélation avec rendement 90 j | creux 30 j ===');
for (const k of Object.keys(CAND)) console.log(k.padEnd(10), periods.map(([n, a, b]) => { const l = days.filter((x) => x.d >= a && x.d < b); return `${n} ${String(spearman(l.map((x) => x.s[k]), l.map((x) => x.f90))).padStart(5)} | ${String(spearman(l.map((x) => x.s[k]), l.map((x) => x.dip30))).padStart(5)}`; }).join('   '));
console.log('\n=== Variantes de jauge : corrélation 90 j | creux 30 j ; puis par zone (>30 / neutre / <-30) : rendement 90 j moyen, creux 30 j moyen ===');
for (const [name, w] of Object.entries(VARIANTS)) {
  const g = combo(w);
  const list = days.map((x) => ({ ...x, g: g(x) }));
  const cor = periods.map(([n, a, b]) => { const l = list.filter((x) => x.d >= a && x.d < b); return `${n} ${String(spearman(l.map((x) => x.g), l.map((x) => x.f90))).padStart(5)}|${String(spearman(l.map((x) => x.g), l.map((x) => x.dip30))).padStart(5)}`; }).join('  ');
  const zones = [['H', (v) => v > 30], ['N', (v) => v >= -30 && v <= 30], ['B', (v) => v < -30]].map(([z, t]) => {
    const l = list.filter((x) => x.g != null && t(x.g));
    return `${z} ${String(l.length).padStart(4)}j r90${pc(mean(l.filter((x) => x.f90 != null).map((x) => x.f90)))} creux${pc(mean(l.filter((x) => x.dip30 != null).map((x) => x.dip30)))}`;
  }).join(' · ');
  console.log(name.padEnd(13), cor, '\n              ', zones);
}

// Profondeur du creux à 30 j selon la volatilité du moment (terciles), pour placer les ordres
{
  const l = days.filter((x) => x.s.vol != null && x.dip30 != null).sort((a, b) => a.s.vol - b.s.vol);
  const q = (a, p) => a.slice().sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
  for (const [n, part] of [['forte vol', l.slice(0, l.length / 3)], ['vol moyenne', l.slice(l.length / 3, (2 * l.length) / 3)], ['faible vol', l.slice((2 * l.length) / 3)]]) {
    const v = part.map((x) => -x.s.vol), dp = part.map((x) => x.dip30);
    console.log(`${n.padEnd(12)} vol ${pc(q(v, 0.5))} % · creux 30 j : médian ${pc(q(dp, 0.5))} %, 1 fois sur 4 ${pc(q(dp, 0.25))} %, 1 fois sur 10 ${pc(q(dp, 0.1))} %`);
  }
}

// ---------- 2. Prévision à 3 mois : jeux de variables ----------
const H = 90;
const extra = (d) => {
  const c = d.price.closes.map((x) => x[1]), p = d.price.last;
  const lg = (x) => (x > 0 ? Math.log(x) : null);
  const net = d.fedbs?.net, rate = d.fedrate?.series;
  const netChg = net?.length > 13 ? net.at(-1)[1] / net.at(-14)[1] - 1 : null;
  const rateChg = rate?.length > 182 ? rate.at(-1)[1] - rate.at(-183)[1] : null;
  const m200 = sma(c, 200), m200o = sma(c.slice(0, -30), 200);
  return { wma: d.wma200 ? lg(p / d.wma200.value) : null, puell: d.puell ? lg(d.puell.value) : null, netliq: netChg, fedrate: rateChg, slope200: m200 && m200o ? m200 / m200o - 1 : null };
};
const rows = [];
for (let i = 0; i < cm.length; i++) {
  if (cm[i].d < '2013-01-01') continue;
  const dt = dataAt(i);
  rows.push({ d: cm[i].d, f: { ...predictFeatures(dt), ...extra(dt) }, r: fwd(i, H) });
}
const BASE = ['mayer', 'mvrv', 'mom30', 'mom90', 'mom180', 'drawdown', 'vol30', 'fng', 'cycleSin', 'cycleCos', 'dollar', 'us10y', 'm2', 'stables'];
const SETS = {
  actuel: BASE,
  sansCycle: BASE.filter((k) => !k.startsWith('cycle')),
  plusLiq: [...BASE, 'netliq', 'fedrate'],
  plusCycleOnchain: [...BASE, 'wma', 'puell', 'slope200'],
  tout: [...BASE, 'netliq', 'fedrate', 'wma', 'puell', 'slope200'],
  toutSansCycle: [...BASE.filter((k) => !k.startsWith('cycle')), 'netliq', 'fedrate', 'wma', 'puell', 'slope200'],
  actuelSansMacro: BASE.filter((k) => !['dollar', 'us10y', 'm2', 'stables'].includes(k)),
  actuelPlusWma: [...BASE, 'wma'],
  actuelPlusPuell: [...BASE, 'puell'],
  actuelPlusPente: [...BASE, 'slope200'],
  compact: ['mayer', 'mvrv', 'mom90', 'drawdown', 'wma', 'puell', 'netliq', 'us10y', 'dollar'],
};
function fit(train, keys, L2) {
  const n = train.length, m = keys.length;
  const col = (j) => train.map((r) => r.x[j]).filter((x) => x != null);
  const mu = keys.map((_, j) => { const v = col(j); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; });
  const sd = keys.map((_, j) => { const v = col(j); const s = v.length ? Math.sqrt(v.reduce((a, b) => a + (b - mu[j]) ** 2, 0) / v.length) : 1; return s || 1; });
  const X = train.map((r) => r.x.map((v, j) => (v == null ? 0 : Math.max(-4, Math.min(4, (v - mu[j]) / sd[j])))));
  const y = train.map((r) => (r.r > 0 ? 1 : 0)), py = y.reduce((a, c) => a + c, 0);
  const w = new Array(m).fill(0); let b = Math.log((py + 1) / (n - py + 1));
  for (let it = 0; it < 400; it++) {
    const gw = new Array(m).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) { let z = b; for (let j = 0; j < m; j++) z += w[j] * X[i][j]; const e = 1 / (1 + Math.exp(-z)) - y[i]; gb += e; for (let j = 0; j < m; j++) gw[j] += e * X[i][j]; }
    for (let j = 0; j < m; j++) w[j] -= 0.5 * (gw[j] / n + L2 * w[j]);
    b -= 0.5 * (gb / n);
  }
  return { mu, sd, w, b, base: py / n };
}
const prob = (md, x) => { let z = md.b; x.forEach((v, j) => { z += md.w[j] * (v == null ? 0 : Math.max(-4, Math.min(4, (v - md.mu[j]) / md.sd[j]))); }); return 1 / (1 + Math.exp(-z)); };
function auc(list) {
  const pos = list.filter((x) => x.r > 0).length, neg = list.length - pos; if (!pos || !neg) return null;
  const s = [...list].sort((a, b) => a.p - b.p); let sum = 0; s.forEach((x, i) => { if (x.r > 0) sum += i + 1; });
  return Math.round(((sum - (pos * (pos + 1)) / 2) / (pos * neg)) * 1000) / 1000;
}
console.log(`\n=== Prévision ${H} j, validation en avançant dans le temps (2017-2026) ===`);
for (const L2 of [0.05]) for (const [name, keys] of Object.entries(SETS)) {
  const data = rows.map((r) => ({ d: r.d, r: r.r, x: keys.map((k) => (r.f[k] == null || !isFinite(r.f[k]) ? null : r.f[k])) }));
  const preds = [];
  for (let Y = 2017; Y <= 2026; Y++) {
    const cut = new Date(Date.parse(`${Y}-01-01`) - H * 864e5).toISOString().slice(0, 10);
    const md = fit(data.filter((r) => r.d < cut && r.r != null), keys, L2);
    for (const r of data.filter((x) => x.d.startsWith(String(Y)) && x.r != null)) preds.push({ d: r.d, p: prob(md, r.x), r: r.r, base: md.base });
  }
  const acc = mean(preds.map((x) => ((x.p > 0.5) === (x.r > 0) ? 1 : 0)));
  const brier = mean(preds.map((x) => (x.p - (x.r > 0 ? 1 : 0)) ** 2)), bref = mean(preds.map((x) => (x.base - (x.r > 0 ? 1 : 0)) ** 2));
  const bins = [[0, 0.4], [0.4, 0.6], [0.6, 1.01]].map(([a, b]) => { const s = preds.filter((x) => x.p >= a && x.p < b); return `${String(s.length).padStart(4)}j ${pc(mean(s.map((x) => (x.r > 0 ? 1 : 0))))}%`; }).join(' | ');
  const y2326 = preds.filter((x) => x.d >= '2023');
  console.log(`L2=${L2} ${name.padEnd(17)} juste ${pc(acc)} % AUC ${auc(preds)} (2023+ ${auc(y2326)}) Brier ${brier.toFixed(3)} vs ${bref.toFixed(3)} · <40/40-60/>60 : ${bins}`);
}
