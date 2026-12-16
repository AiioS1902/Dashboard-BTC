// Données d'exemple pour l'aperçu : valeurs du 11/12/2026 réelles, historiques simulés.
import { writeFileSync } from 'node:fs';
import { computeGex, parseOption } from '../scripts/gex.mjs';
import { buildPositions } from '../scripts/positions.mjs';
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
const day = (i) => new Date(Date.UTC(2026, 11, 11) - i * 864e5).toISOString().slice(0, 10);
const walk = (n, end, vol, drift) => { const a = [end]; for (let i = 1; i < n; i++) a.push(a[i - 1] * (1 - drift + rnd() * vol)); return a.reverse().map((v, i) => [day(n - 1 - i), v]); };
const closes = walk(400, 46809, 0.05, -0.0017);
const d = {
  updated: '2026-12-11T20:00:00Z',
  sampleNote: "Aperçu avec données d'exemple : prix, Fear & Greed, MVRV, dominance, open interest et flux ETF des 5 derniers jours sont les valeurs relevées le 11/12/2026 ; les historiques et les autres indicateurs sont simulés. Le site réel lira les API toutes les 2 heures.",
  price: { source: 'Kraken (exemple)', closes, last: 46809 },
  fng: { value: 5, label: 'Extreme Fear' },
  funding: { OKX: { avg7d: -0.004, oiUsd: 2.55e9 }, Hyperliquid: { avg7d: 0.002, oiUsd: 1.6e9 }, Binance: { avg7d: -0.003, oiUsd: 7e9 } },
  oi: { source: 'OKX (exemple)', series: walk(60, 2.55e9, 0.04, 0.003) },
  longshort: { series: walk(60, 2.26, 0.03, 0) },
  dominance: { value: 52.4, series: walk(40, 52.4, 0.004, 0) },
  etf: { source: 'Farside (exemple)', days: [['2026-11-24',-120.4],['2026-11-25',95.2],['2026-11-26',-310.8],['2026-11-28',42.1],['2026-12-01',-266.9],['2026-12-02',-402.5],['2026-12-03',-715.6],['2026-12-04',-535.7],['2026-12-07',214.0],['2026-12-08',418.2],['2026-12-09',177.1],['2026-12-10',-86.3]] },
  mvrv: { value: 0.92, date: '2026-12-10' },
  dollar: { series: walk(140, 121.4, 0.004, 0.0004) },
  us10y: { series: walk(90, 4.05, 0.012, -0.0008) },
  m2: { series: Array.from({ length: 48 }, (_, i) => [new Date(Date.UTC(2022, 10 + i, 1)).toISOString().slice(0, 10), 21000 * (1 + (i < 18 ? -i * 0.002 : -0.036 + (i - 18) * 0.0035))]) },
  fedrate: { series: [['2023-12-15', 5.5, 5.25], ['2024-09-19', 5, 4.75], ['2024-11-08', 4.75, 4.5], ['2024-12-19', 4.5, 4.25], ['2025-09-18', 4.25, 4], ['2025-10-30', 4, 3.75], ['2025-12-11', 3.75, 3.5], ['2026-06-18', 4, 3.75], ['2026-12-10', 4.25, 4], ['2026-12-11', 4.25, 4]] },
  fedbs: (() => { const b = [], n = []; for (let i = 156; i >= 0; i--) { const dt = new Date(Date.UTC(2026, 11, 9) - i * 7 * 864e5).toISOString().slice(0, 10); const v = 7700 - (156 - i) * 8.5 + rnd() * 20; b.push([dt, Math.round(v)]); n.push([dt, Math.round(v - 750 - Math.max(0, 600 - (156 - i) * 6) + rnd() * 180 - (i < 13 ? (13 - i) * 12 : 0))]); } return { balance: b, net: n }; })(),
  stables: { series: walk(120, 3.1e11, 0.003, 0.0006) },
  hashrate: { series: walk(90, 9.86e20, 0.04, 0.001) },
  premium: { pct: -0.03 },
  dvol: { value: 58.2 },
  bgeo: { date: '2026-12-11', nupl: -0.08, mvrvz: -0.35, puell: 0.62, sopr: 0.97 },
  ...(() => {
    // Planchers (simulés) : prix réalisé, coût de production, Hash Ribbons, Puell sur 3 ans
    const n = 1095, px = walk(n, 46809, 0.035, -0.0004), fs = [], ms = [], pu = [];
    for (let i = 0; i < n; i++) {
      const dt = px[i][0], t = i / n, rp = 30000 + 23000 * Math.min(1, t * 1.3) - 1500 * Math.max(0, t - 0.95) * 20;
      fs.push([dt, Math.round(px[i][1]), Math.round(rp)]);
      const h = 450 + 520 * t - (t > 0.93 ? (t - 0.93) * 1200 : 0);
      ms.push([dt, Math.round(h * 10) / 10, Math.round((h + (t > 0.93 ? 30 : -8)) * 10) / 10, Math.round(h * 1e6 * (32 - 11 * t) * 24 / 1000 * 0.05 / (t < 0.33 ? 900 : 450)), Math.round(px[i][1]), Math.round(h * 1e6 * (26 - 9 * t) * 24 / 1000 * 0.04 / (t < 0.33 ? 900 : 450))]);
      pu.push([dt, Math.round((0.6 + 0.8 * Math.sin(t * 9) ** 2) * 100) / 100]);
    }
    return {
      floors: { source: 'Coin Metrics (exemple)', series: fs, long: fs.map((x, i) => [x[0], x[1], x[2], ms[i][3], ms[i][5]]),
        test: { bottoms: [{ name: '2015', date: '2015-01-14', price: 176 }, { name: '2018', date: '2018-12-15', price: 3185 }, { name: '2022', date: '2022-11-21', price: 15758 }], best: 'full', floors: [
          { id: 'realized', name: 'Prix réalisé', gaps: [-43.6, -31, -24.6], meanAbs: 33.1, touched: 3, daysBelowPct: 12 },
          { id: 'avg', name: 'Coût électrique, mineur moyen', gaps: [60, 23, 43], meanAbs: 42, touched: 0, daysBelowPct: 2 },
          { id: 'full', name: 'Coût complet, mineur moyen', gaps: [12, -14, 0.5], meanAbs: 8.8, touched: 2, daysBelowPct: 9 },
          { id: 'best', name: 'Coût électrique, mineurs les plus efficaces', gaps: [120, 110, 160], meanAbs: 130, touched: 0, daysBelowPct: 0 }] },
        episodes: [
        { start: '2014-12-14', end: '2015-10-09', ongoing: false, days: 300, daysBelow: 250, lowPct: -41.5, lowDate: '2015-01-14', lowPrice: 178 },
        { start: '2018-11-19', end: '2019-04-02', ongoing: false, days: 135, daysBelow: 130, lowPct: -30.4, lowDate: '2018-12-15', lowPrice: 3236 },
        { start: '2020-03-12', end: '2020-03-23', ongoing: false, days: 12, daysBelow: 10, lowPct: -27.1, lowDate: '2020-03-12', lowPrice: 4858 },
        { start: '2022-06-13', end: '2023-01-13', ongoing: false, days: 215, daysBelow: 170, lowPct: -25.6, lowDate: '2022-11-21', lowPrice: 15782 },
        { start: '2026-12-07', end: '2026-12-11', ongoing: true, days: 5, daysBelow: 5, lowPct: -17.2, lowDate: '2026-12-05', lowPrice: 42100 },
      ] },
      miners: { source: 'Coin Metrics (exemple)', assumptions: { kwh: 0.05, elecShare: 0.7, eff: 20.9, bestKwh: 0.04, bestEff: 17, bestEffTable: [['2024-01-01', 19], ['2026-01-01', 17]], effTable: [['2021-01-01', 45], ['2022-01-01', 38], ['2023-01-01', 32], ['2024-01-01', 28], ['2025-01-01', 24], ['2026-01-01', 21], ['2027-01-01', 19]] }, series: ms },
      puell: { source: 'Coin Metrics (exemple)', value: 0.62, date: '2026-12-10', series: pu },
    };
  })(),
  errors: [], binanceStatus: "exemple (sur le vrai site : lu depuis ton navigateur)",
};
// GEX d'exemple : options simulées (gros paquet de puts à 44 k et 40 k, calls au-dessus de 48 k)
d.gex = (() => {
  const now = Date.UTC(2026, 11, 11, 20), rows = [];
  for (const e of ['12DEC26', '18DEC26', '25DEC26', '29JAN27', '27MAR27']) for (let k = 36000; k <= 60000; k += 1000) {
    const expiry = parseOption(`BTC-${e}-${k}-C`).expiry, f = 1 + (rnd() + 0.5);
    rows.push({ strike: k, expiry, type: 'C', oi: (k >= 48000 ? 500 : k >= 46000 ? 250 : 40) * f * (k % 5000 ? 1 : 2.2), iv: 0.48, ex: k % 3 ? 'Deribit' : 'OKX' });
    rows.push({ strike: k, expiry, type: 'P', oi: (k <= 47000 ? 350 : 40) * f * (k === 44000 ? 3 : k === 40000 ? 5 : k % 5000 ? 1 : 2) , iv: 0.55, ex: k % 3 ? 'Deribit' : 'OKX' });
  }
  return { ...computeGex(rows, 46809, now), at: '2026-12-11T20:00:00Z', sources: ['Deribit', 'OKX'], pct: null, days: 1 };
})();

// Positions à levier : OI simulé (montée pendant la hausse, purge pendant la chute), prix = clôtures
{
  const end = Date.UTC(2026, 11, 11, 20), px = closes.map((c) => c[1]);
  let oi = 22000; const daily = [], hourly = [];
  for (let i = 0; i < 370; i++) { const t = end - (370 - i) * 864e5; const p = px[Math.min(px.length - 1, 30 + i)]; oi *= 1 + rnd() * 0.04 + (i < 330 ? 0.0015 : -0.006); daily.push([t, 0, oi, oi * p]); }
  for (let h = 0; h < 24 * 60; h++) { const t = end - (24 * 60 - h) * 36e5; const k = px.length - 60 + Math.floor(h / 24); const p = px[k] * (1 + rnd() * 0.01); oi *= 1 + rnd() * 0.012 - (h < 24 * 40 ? 0.0002 : 0.0001); hourly.push([t, 0, oi, oi * p]); }
  d.positions = { ...buildPositions(daily, hourly), source: 'OKX (exemple simulé)', oi: daily.map((r) => [day(Math.round((end - r[0]) / 864e5)), Math.round(r[2]), Math.round(r[3] / 1e6)]), ratio: [['2026-12-11', 1.35]] };
}
writeFileSync(new URL('./sample.json', import.meta.url), JSON.stringify(d));
