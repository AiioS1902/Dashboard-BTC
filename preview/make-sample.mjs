// Données d'exemple pour l'aperçu : valeurs du 11/12/2026 réelles, historiques simulés.
import { writeFileSync } from 'node:fs';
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
  m2: { series: Array.from({ length: 12 }, (_, i) => [new Date(Date.UTC(2025, 11 + i, 1)).toISOString().slice(0, 10), 22000 * (1 + i * 0.003)]) },
  stables: { series: walk(120, 3.1e11, 0.003, 0.0006) },
  hashrate: { series: walk(90, 9.86e20, 0.04, 0.001) },
  premium: { pct: -0.03 },
  dvol: { value: 58.2 },
  bgeo: { date: '2026-12-11', nupl: -0.08, mvrvz: -0.35, puell: 0.62, sopr: 0.97 },
  errors: [], binanceStatus: "exemple (sur le vrai site : lu depuis ton navigateur)",
};
writeFileSync(new URL('./sample.json', import.meta.url), JSON.stringify(d));
