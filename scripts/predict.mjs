// Jauge de prévision : probabilité que le BTC soit plus haut dans 90 jours.
// Régression logistique sur les variables de predictFeatures (site/score.js), validée « en avançant
// dans le temps » : pour chaque année testée, le modèle n'est entraîné que sur les années d'avant.
// Lancé par le job une fois par semaine ; écrit site/model.json. Usage : node scripts/predict.mjs [--si-perime]
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { predictFeatures, FEATURES } from '../site/score.js';
import { loadHistory, day } from './history.mjs';

const OUT = new URL('../site/model.json', import.meta.url);
const H = 90;            // horizon en jours
const START = '2013-01-01';
const FIRST_TEST = 2017; // première année testée (entraînement 2013-2016)
const L2 = 0.05;         // régularisation : limite le surajustement

const hash = createHash('sha1').update(await readFile(new URL('../site/score.js', import.meta.url)) + await readFile(new URL(import.meta.url))).digest('hex').slice(0, 12);
if (process.argv.includes('--si-perime')) {
  const old = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => null);
  if (old && old.hash === hash && Date.now() - Date.parse(old.updated) < 6 * 864e5) { console.log('Modèle à jour'); process.exit(0); }
}

const { cm, dataAt, fwd } = await loadHistory();
const keys = Object.keys(FEATURES);
const rows = [];
for (let i = 0; i < cm.length; i++) {
  if (cm[i].d < START) continue;
  const f = predictFeatures(dataAt(i));
  rows.push({ d: cm[i].d, x: keys.map((k) => (f[k] == null || !isFinite(f[k]) ? null : f[k])), r: fwd(i, H) });
}

// Régression logistique : variables centrées-réduites (valeur absente = moyenne), descente de gradient
function fit(train) {
  const n = train.length, m = keys.length;
  const mean = keys.map((_, j) => { const v = train.map((r) => r.x[j]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; });
  const std = keys.map((_, j) => { const v = train.map((r) => r.x[j]).filter((x) => x != null); const s = v.length ? Math.sqrt(v.reduce((a, b) => a + (b - mean[j]) ** 2, 0) / v.length) : 1; return s || 1; });
  const X = train.map((r) => r.x.map((v, j) => (v == null ? 0 : Math.max(-4, Math.min(4, (v - mean[j]) / std[j])))));
  const y = train.map((r) => (r.r > 0 ? 1 : 0));
  const w = new Array(m).fill(0); let b = Math.log((y.reduce((a, c) => a + c, 0) + 1) / (n - y.reduce((a, c) => a + c, 0) + 1));
  for (let it = 0; it < 400; it++) {
    const gw = new Array(m).fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b; for (let j = 0; j < m; j++) z += w[j] * X[i][j];
      const e = 1 / (1 + Math.exp(-z)) - y[i]; gb += e; for (let j = 0; j < m; j++) gw[j] += e * X[i][j];
    }
    for (let j = 0; j < m; j++) w[j] -= 0.5 * (gw[j] / n + L2 * w[j]);
    b -= 0.5 * (gb / n);
  }
  return { mean, std, w, b, base: y.reduce((a, c) => a + c, 0) / n };
}
const prob = (mdl, x) => { let z = mdl.b; x.forEach((v, j) => { z += mdl.w[j] * (v == null ? 0 : Math.max(-4, Math.min(4, (v - mdl.mean[j]) / mdl.std[j]))); }); return 1 / (1 + Math.exp(-z)); };

// Validation en avançant dans le temps : jamais de données de l'année testée (ni des 90 j avant) dans l'entraînement
const preds = [];
const lastYear = +rows.at(-1).d.slice(0, 4);
for (let Y = FIRST_TEST; Y <= lastYear; Y++) {
  const cut = day(Date.parse(`${Y}-01-01`) - H * 864e5);
  const train = rows.filter((r) => r.d < cut && r.r != null);
  const mdl = fit(train);
  for (const r of rows.filter((x) => x.d.startsWith(String(Y)))) preds.push({ d: r.d, p: prob(mdl, r.x), r: r.r, base: mdl.base });
}

// Mesures de fiabilité (hors échantillon)
function auc(list) {
  const pos = list.filter((x) => x.r > 0).map((x) => x.p), neg = list.filter((x) => x.r <= 0).map((x) => x.p);
  if (!pos.length || !neg.length) return null;
  const all = [...pos.map((p) => [p, 1]), ...neg.map((p) => [p, 0])].sort((a, b) => a[0] - b[0]);
  let rk = 0, sumPos = 0; all.forEach(([, lab], i) => { rk = i + 1; if (lab) sumPos += rk; });
  return Math.round(((sumPos - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length)) * 1000) / 1000;
}
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const r1 = (x) => (x == null ? null : Math.round(x * 1000) / 10);
function metrics(all) {
  const list = all.filter((x) => x.r != null); // résultat connu (plus de 90 jours)
  if (!list.length) return null;
  const acc = mean(list.map((x) => ((x.p > 0.5) === (x.r > 0) ? 1 : 0)));
  const always = mean(list.map((x) => (x.r > 0 ? 1 : 0)));
  const brier = mean(list.map((x) => (x.p - (x.r > 0 ? 1 : 0)) ** 2)), brierBase = mean(list.map((x) => (x.base - (x.r > 0 ? 1 : 0)) ** 2));
  const bin = (name, lo, hi) => { const s = list.filter((x) => x.p >= lo && x.p < hi); return { name, jours: s.length, hausseObservee: r1(mean(s.map((x) => (x.r > 0 ? 1 : 0)))), rendementMoyen: r1(mean(s.map((x) => x.r))) }; };
  return {
    jours: list.length, bonneDirection: r1(acc), toujoursHausse: r1(always), auc: auc(list),
    brier: Math.round(brier * 1000) / 1000, brierReference: Math.round(brierBase * 1000) / 1000,
    parNiveau: [bin('Moins de 40 %', 0, 0.4), bin('40 à 60 %', 0.4, 0.6), bin('Plus de 60 %', 0.6, 1.01)],
  };
}
const byYear = {};
for (let Y = FIRST_TEST; Y <= lastYear; Y++) byYear[Y] = metrics(preds.filter((x) => x.d.startsWith(String(Y))));

// Modèle final : entraîné sur tout l'historique connu
const final = fit(rows.filter((r) => r.r != null));
await writeFile(OUT, JSON.stringify({
  updated: new Date().toISOString(), hash, horizon: H, features: keys,
  mean: final.mean, std: final.std, w: final.w, b: final.b, base: final.base,
  validation: { periode: `${FIRST_TEST}-${lastYear}`, global: metrics(preds), parAnnee: byYear },
  serie: preds.filter((x) => x.d >= day(Date.now() - 3 * 365 * 864e5)).map((x) => [x.d, Math.round(x.p * 100)]),
}));
const g = metrics(preds);
console.log(`Prévision ${H} j : bonne direction ${g.bonneDirection} % (toujours hausse ${g.toujoursHausse} %), AUC ${g.auc}, Brier ${g.brier} vs ${g.brierReference}`);
