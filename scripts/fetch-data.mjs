// Job planifié (GitHub Actions) : lit les API gratuites et écrit site/data.json.
// Node 20+, sans dépendance. Usage : node scripts/fetch-data.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { evaluate, predict } from '../site/score.js';
import { computeGex, parseOption } from './gex.mjs';

const OUT = new URL('../site/data.json', import.meta.url);
const HIST = new URL('../site/history.json', import.meta.url);
const UA = { 'User-Agent': 'dashboard-btc/1.0 (personal, non-commercial)' };
const errors = [];
const day = (t) => new Date(t).toISOString().slice(0, 10);
const today = day(Date.now());

async function get(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { ...UA, ...(opt.headers || {}) }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return opt.text ? r.text() : r.json();
}
async function step(name, fn) {
  try { return await fn(); } catch (e) { errors.push({ source: name, message: String(e.message || e) }); console.error(`✗ ${name}: ${e.message}`); return null; }
}
// FRED : depuis le 19/12/2026, FRED renvoie souvent HTTP 403 aux serveurs de GitHub quand on enchaîne
// les appels (surtout en parallèle). Donc : un appel à la fois, une pause entre deux, et jusqu'à
// 4 essais espacés. Si le secret FRED_API_KEY existe, on passe par l'API officielle (clé gratuite),
// plus tolérante ; sinon par le fichier CSV public.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fredLast = 0;
const fredOnce = async (id, start) => {
  const wait = fredLast + 1500 - Date.now();
  if (wait > 0) await sleep(wait);
  fredLast = Date.now();
  const key = process.env.FRED_API_KEY;
  if (key) {
    const j = await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${key}&file_type=json&observation_start=${start}`);
    return j.observations.filter((o) => o.value !== '.' && !isNaN(+o.value)).map((o) => [o.date, +o.value]);
  }
  const txt = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`, { text: true });
  return txt.trim().split('\n').slice(1).map((l) => l.split(',')).filter(([, v]) => v && v !== '.' && !isNaN(+v)).map(([d, v]) => [d, +v]);
};
let fredQueue = Promise.resolve();
const fredCsv = (id, days) => {
  const start = day(Date.now() - days * 864e5);
  const run = async () => {
    for (let k = 0; ; k++) {
      try { return await fredOnce(id, start); } catch (e) {
        if (k >= 3) throw e;
        await sleep([5000, 15000, 30000][k]);
      }
    }
  };
  const p = fredQueue.then(run, run);
  fredQueue = p.catch(() => {});
  return p;
};
// Si une série FRED reste en échec, on garde la dernière valeur connue (l'erreur reste affichée
// dans « État des sources » et l'alerte « source en panne » fonctionne toujours).
const keepPrev = (name, cur, old) => (cur ?? (old && errors.some((e) => e.source === name) ? { ...old, stale: true } : null));

const prev = await readFile(OUT, 'utf8').then(JSON.parse).catch(() => ({}));
const hist = await readFile(HIST, 'utf8').then(JSON.parse).catch(() => ({ dominance: [], score: [], premium: [] }));
const d = { updated: new Date().toISOString(), sources: {} };

// Prix journalier : Kraken (720 j), secours Coinbase (300 j)
d.price = await step('Prix Kraken', async () => {
  const j = await get('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1440');
  const rows = Object.values(j.result).find(Array.isArray);
  return { source: 'Kraken', closes: rows.map((r) => [day(r[0] * 1000), +r[4]]) };
}) || await step('Prix Coinbase', async () => {
  const j = await get('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=86400');
  return { source: 'Coinbase', closes: j.map((r) => [day(r[0] * 1000), +r[4]]).reverse() };
});
if (d.price) { d.price.closes = d.price.closes.slice(-400); d.price.last = d.price.closes.at(-1)[1]; }

d.fng = await step('Fear & Greed', async () => {
  const j = await get('https://api.alternative.me/fng/?limit=90');
  const s = j.data.map((x) => [day(+x.timestamp * 1000), +x.value]).reverse();
  return { value: +j.data[0].value, label: j.data[0].value_classification, series: s };
});

// Funding (% par 8 h) et open interest
d.funding = {};
d.funding.OKX = await step('Funding OKX', async () => {
  const [h, oi] = await Promise.all([
    get('https://www.okx.com/api/v5/public/funding-rate-history?instId=BTC-USDT-SWAP&limit=21'),
    get('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP'),
  ]);
  const rates = h.data.map((x) => +x.fundingRate * 100);
  return { avg7d: rates.reduce((a, b) => a + b, 0) / rates.length, last: rates[0], oiUsd: +oi.data[0].oiUsd };
});
d.funding.Hyperliquid = await step('Funding Hyperliquid', async () => {
  const post = (body) => get('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const [[meta, ctx], hist7] = await Promise.all([
    post({ type: 'metaAndAssetCtxs' }),
    post({ type: 'fundingHistory', coin: 'BTC', startTime: Date.now() - 7 * 864e5 }),
  ]);
  const i = meta.universe.findIndex((u) => u.name === 'BTC');
  const rates = hist7.map((x) => +x.fundingRate * 100 * 8); // horaire -> 8 h
  return { avg7d: rates.reduce((a, b) => a + b, 0) / rates.length, last: +ctx[i].funding * 800, oiUsd: +ctx[i].openInterest * +ctx[i].markPx };
});
// Kraken Futures (agréé en Europe) : funding horaire du perpétuel PF_XBTUSD, ramené à 8 h comme les autres
d.funding.Kraken = await step('Funding Kraken Futures', async () => {
  const [h, t] = await Promise.all([
    get('https://futures.kraken.com/derivatives/api/v3/historical-funding-rates?symbol=PF_XBTUSD'),
    get('https://futures.kraken.com/derivatives/api/v3/tickers/PF_XBTUSD'),
  ]);
  const since = Date.now() - 7 * 864e5;
  const rows = (h.rates || []).filter((x) => Date.parse(x.timestamp) >= since);
  if (!rows.length) throw new Error('pas de funding sur 7 jours');
  if (process.env.DEBUG_SOURCES) console.log('Kraken funding brut', JSON.stringify(rows.slice(-3)), JSON.stringify(t.ticker || t).slice(0, 400));
  const rates = rows.map((x) => +x.relativeFundingRate * 100 * 8); // horaire -> 8 h
  const tk = t.ticker || {};
  return { avg7d: rates.reduce((a, b) => a + b, 0) / rates.length, last: rates.at(-1), oiUsd: +tk.openInterest * +tk.markPrice || null };
});
d.oi = await step('Open interest OKX (historique)', async () => {
  const j = await get('https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-volume?ccy=BTC&period=1D');
  return { source: 'OKX (tous contrats BTC)', series: j.data.map((r) => [day(+r[0]), +r[1]]).reverse().slice(-60) };
});
d.longshort = await step('Long/short OKX', async () => {
  const j = await get('https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=1D');
  return { series: j.data.map((r) => [day(+r[0]), +r[1]]).reverse().slice(-60) };
});

// Positions à levier encore ouvertes : OI horaire et journalier du perpétuel BTC-USDT d'OKX
// (prix d'entrée estimés, voir scripts/positions.mjs) et ratio long/short des gros comptes
d.positions = await step('Positions OKX', async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Pages de 100 lignes, de la plus récente à la plus ancienne (OKX : 5 requêtes / 2 s)
  const paged = async (q, max) => {
    const out = []; let end = '';
    while (out.length < max) {
      const j = await get(`https://www.okx.com/api/v5/rubik/stat/${q}&limit=100${end ? `&end=${end}` : ''}`);
      const rows = (j.data || []).filter((r) => !end || +r[0] < +end);
      if (!rows.length) break;
      out.push(...rows); end = rows.at(-1)[0];
      await sleep(450);
    }
    return out.map((r) => r.map(Number)).sort((a, b) => a[0] - b[0]);
  };
  const oiq = 'contracts/open-interest-history?instId=BTC-USDT-SWAP';
  const daily = await paged(`${oiq}&period=1D`, 400);
  const hourly = await paged(`${oiq}&period=1H`, 24 * 60);
  if (process.env.DEBUG_SOURCES) console.log('OI OKX', daily.length, 'jours', hourly.length, 'heures', JSON.stringify(daily[0]), JSON.stringify(hourly.at(-1)));
  const { buildPositions } = await import('./positions.mjs');
  const p = buildPositions(daily, hourly);
  // Historique de l'OI en BTC (enlève l'effet du prix) et en $
  p.oi = daily.map((r) => [day(r[0]), Math.round(r[2]), Math.round(r[3] / 1e6)]);
  if (hourly.length) p.oi.push([day(hourly.at(-1)[0]), Math.round(hourly.at(-1)[2]), Math.round(hourly.at(-1)[3] / 1e6)]);
  p.oi = p.oi.filter((x, i, a) => i === a.length - 1 || x[0] !== a[i + 1][0]);
  p.oiHourly = hourly.slice(-24 * 30).map((r) => [r[0], Math.round(r[2])]);
  p.ratio = await get('https://www.okx.com/api/v5/rubik/stat/contracts/long-short-position-ratio-contract-top-trader?instId=BTC-USDT-SWAP&period=1D&limit=90')
    .then((j) => j.data.map((r) => [day(+r[0]), +r[1]]).reverse()).catch((e) => { console.error('ratio gros comptes', e.message); return null; });
  p.source = 'OKX, perpétuel BTC-USDT';
  if (process.env.DEBUG_SOURCES) console.log('positions', JSON.stringify({ ...p, entries: p.entries.length, oi: p.oi.slice(-3), oiHourly: p.oiHourly.length, ratio: p.ratio?.slice(-3) }));
  return p;
});

// Dominance : valeur du jour, historique construit par le job
d.dominance = await step('Dominance CoinPaprika', async () => {
  const j = await get('https://api.coinpaprika.com/v1/global');
  const v = +j.bitcoin_dominance_percentage;
  hist.dominance = [...(hist.dominance || []).filter((x) => x[0] !== today), [today, v]].slice(-400);
  return { value: v, series: hist.dominance };
});

// Flux ETF : SoSoValue (clé gratuite). Farside retiré : il refuse les serveurs de GitHub (HTTP 403).
d.etf = process.env.SOSOVALUE_API_KEY ? await step('ETF SoSoValue', async () => {
  const j = await get('https://openapi.sosovalue.com/openapi/v1/etfs/summary-history?symbol=BTC&country_code=US&limit=30', { headers: { 'x-soso-api-key': process.env.SOSOVALUE_API_KEY } });
  const list = j.data?.list || j.data || [];
  return { source: 'SoSoValue', days: list.map((x) => [x.date, +x.total_net_inflow / 1e6]).reverse() };
}) : null;

d.mvrv = await step('MVRV Coin Metrics', async () => {
  const j = await get('https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=CapMVRVCur&frequency=1d&page_size=400&paging_from=end');
  const s = j.data.map((x) => [x.time.slice(0, 10), +x.CapMVRVCur]);
  return { value: s.at(-1)[1], date: s.at(-1)[0], series: s };
});

d.dollar = keepPrev('Dollar FRED', await step('Dollar FRED', async () => ({ series: await fredCsv('DTWEXBGS', 200) })), prev.dollar);
d.us10y = keepPrev('Taux 10 ans FRED', await step('Taux 10 ans FRED', async () => ({ series: await fredCsv('DGS10', 120) })), prev.us10y);
d.m2 = keepPrev('M2 FRED', await step('M2 FRED', async () => ({ series: await fredCsv('M2SL', 1500) })), prev.m2);
// Liquidité macro (FRED) : taux directeur de la Fed (fourchette), bilan de la Fed,
// liquidité nette = bilan - compte du Trésor (TGA) - reverse repo (RRP), en milliards de dollars.
// Taux : on ne garde que les dates de changement (et le dernier jour) pour alléger data.json.
d.fedrate = keepPrev('Taux Fed FRED', await step('Taux Fed FRED', async () => {
  const hi = await fredCsv('DFEDTARU', 1100), lo = await fredCsv('DFEDTARL', 1100);
  const loAt = new Map(lo);
  return { series: hi.filter((x, i) => !i || i === hi.length - 1 || x[1] !== hi[i - 1][1]).map(([dt, v]) => [dt, v, loAt.get(dt) ?? v - 0.25]) };
}), prev.fedrate);
d.fedbs = keepPrev('Bilan Fed FRED', await step('Bilan Fed FRED', async () => {
  const walcl = await fredCsv('WALCL', 1100), tga = await fredCsv('WTREGEN', 1100), rrp = await fredCsv('RRPONTSYD', 1100);
  const at = (s, dt) => { let b = null; for (const [x, v] of s) { if (x <= dt) b = v; else break; } return b; };
  // WALCL et WTREGEN en millions de $ (chaque mercredi), RRPONTSYD en milliards de $ (chaque jour)
  return {
    balance: walcl.map(([dt, v]) => [dt, Math.round(v / 1000)]),
    net: walcl.map(([dt, v]) => { const t = at(tga, dt), r = at(rrp, dt); return t == null || r == null ? null : [dt, Math.round((v - t) / 1000 - r)]; }).filter(Boolean),
  };
}), prev.fedbs);
d.stables = await step('Stablecoins DefiLlama', async () => {
  const j = await get('https://stablecoins.llama.fi/stablecoincharts/all');
  return { series: j.slice(-120).map((x) => [day(+x.date * 1000), +x.totalCirculatingUSD.peggedUSD]) };
});

// Hashrate seul (mempool) retiré le 16/12/2026 : doublon des Hash Ribbons (bloc Planchers).
d.premium = await step('Prime Coinbase', async () => {
  const [cb, okx] = await Promise.all([
    get('https://api.exchange.coinbase.com/products/BTC-USD/ticker'),
    get('https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT'),
  ]);
  return { pct: (+cb.price / +okx.data[0].last - 1) * 100 };
});
// DVOL (Deribit) retiré le 16/12/2026 : Deribit n'est pas agréé MiCA. Volatilité 30 j calculée sur les prix Kraken (score.js).

// Planchers historiques : prix réalisé (prix / MVRV), coût de production des mineurs, Puell Multiple, Hash Ribbons.
// Coin Metrics Community (gratuit, sans clé). Chaque groupe de métriques est lu à part : si l'une n'est pas
// dans l'offre gratuite, les autres passent quand même. Secours hashrate : mempool.space (3 ans).
const cm = async (metrics, start) => {
  const j = await get(`https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=${metrics}&frequency=1d&start_time=${start}&page_size=10000`);
  return j.data.map((x) => ({ ...x, time: x.time.slice(0, 10) }));
};
const FLOOR_FROM = day(Date.now() - 3 * 365 * 864e5);
const LONG_FROM = '2014-06-01';
// Hypothèses du coût de production : efficacité des machines (J/TH, interpolée entre ces dates) et prix de l'électricité.
// Deux profils : le mineur moyen (tout le parc, vieilles machines comprises) et les mineurs les plus efficaces
// (machines de la dernière génération, électricité très bon marché). Réglables ici ; elles sont affichées sur la page.
// Repères machines : S5 2015 ≈ 510 J/TH, S7 2016 ≈ 250, S9 2017 ≈ 98, S17 2019 ≈ 45, S19 Pro 2020 ≈ 30, S19 XP 2022 ≈ 21,5, S21 2024 ≈ 17,5.
const COST = {
  kwh: 0.05, // $/kWh : tarif industriel moyen retenu par JPMorgan et la plupart des modèles publics
  elecShare: 0.7, // l'électricité ≈ 70 % du coût complet (machines, locaux, personnel en plus)
  eff: [['2014-07-01', 1000], ['2015-01-01', 700], ['2016-01-01', 400], ['2017-01-01', 200], ['2018-01-01', 120], ['2019-01-01', 95], ['2020-01-01', 65],
    ['2021-01-01', 45], ['2022-01-01', 38], ['2023-01-01', 32], ['2024-01-01', 28], ['2025-01-01', 24], ['2026-01-01', 21], ['2027-01-01', 19]],
  bestKwh: 0.04, // $/kWh : électricité des mineurs les mieux placés (hydro, gaz torché, contrats longs)
  bestEff: [['2014-07-01', 700], ['2015-01-01', 510], ['2016-01-01', 250], ['2017-01-01', 100], ['2018-01-01', 98], ['2019-01-01', 70], ['2020-01-01', 45],
    ['2021-01-01', 30], ['2022-01-01', 26], ['2023-01-01', 22], ['2024-01-01', 19], ['2025-01-01', 17.5], ['2026-01-01', 17], ['2027-01-01', 15]],
};
const interp = (e) => (dt) => {
  const t = Date.parse(dt);
  if (t <= Date.parse(e[0][0])) return e[0][1];
  for (let i = 1; i < e.length; i++) {
    const [d0, v0] = e[i - 1], [d1, v1] = e[i];
    if (t <= Date.parse(d1)) return v0 + ((v1 - v0) * (t - Date.parse(d0))) / (Date.parse(d1) - Date.parse(d0));
  }
  return e.at(-1)[1];
};
const effAt = interp(COST.eff), bestEffAt = interp(COST.bestEff);
// Récompense de bloc (BTC) : divisée par deux à chaque halving
const subsidyAt = (dt) => (dt < '2012-11-28' ? 50 : dt < '2016-07-09' ? 25 : dt < '2020-05-11' ? 12.5 : dt < '2024-04-20' ? 6.25 : dt < '2028-04-01' ? 3.125 : 1.5625);
// Coût électrique d'un BTC : hashrate (TH/s) × J/TH = W ; × 24 h / 1000 = kWh par jour ; × $/kWh ; ÷ BTC minés par jour
const elecCost = (dt, hTH, eff, kwh) => Math.round(((hTH * eff * 24) / 1000) * kwh / (144 * subsidyAt(dt)));
const smaS = (vals, n) => vals.map((_, i) => (i + 1 >= n ? vals.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n : null));
let realizedAll = null, wmaAll = null;
d.floors = await step('Planchers (prix réalisé)', async () => {
  const rows = (await cm('PriceUSD,CapMVRVCur', '2011-01-01')).filter((x) => +x.PriceUSD > 0 && +x.CapMVRVCur > 0);
  const all = rows.map((x) => [x.time, +x.PriceUSD, +x.PriceUSD / +x.CapMVRVCur]);
  realizedAll = all;
  // MM 200 semaines (1 400 jours) : plancher touché ou approché à chaque bas de cycle
  let sum = 0; const wma = new Map();
  all.forEach(([dt, p], i) => { sum += p; if (i >= 1400) sum -= all[i - 1400][1]; if (i >= 1399) wma.set(dt, Math.round(sum / 1400)); });
  wmaAll = wma;
  d.wma200 = wma.size ? { value: [...wma.values()].at(-1), date: all.at(-1)[0], source: 'Coin Metrics' } : null;
  // Passages sous le prix réalisé depuis 2011 (deux passages à moins de 30 jours d'écart = un seul épisode)
  const ep = [];
  for (const [dt, p, rp] of all) {
    const r = p / rp - 1;
    if (r < 0) {
      const cur = ep.at(-1);
      if (cur && (cur.open || Date.parse(dt) - Date.parse(cur.end) <= 30 * 864e5)) {
        cur.open = true; cur.end = dt; cur.days++;
        if (r < cur.low) Object.assign(cur, { low: r, lowDate: dt, lowPrice: p });
      } else ep.push({ start: dt, end: dt, days: 1, low: r, lowDate: dt, lowPrice: p, open: true });
    } else if (ep.length) ep.at(-1).open = false;
  }
  const lastDt = all.at(-1)[0];
  return {
    source: 'Coin Metrics Community',
    series: all.filter((x) => x[0] >= FLOOR_FROM).map(([dt, p, rp]) => [dt, Math.round(p), Math.round(rp)]),
    episodes: ep.filter((e) => e.days >= 5 || e.end === lastDt).map((e) => ({
      start: e.start, end: e.end, ongoing: e.end === lastDt, days: Math.round((Date.parse(e.end) - Date.parse(e.start)) / 864e5) + 1,
      daysBelow: e.days, lowPct: Math.round(e.low * 1000) / 10, lowDate: e.lowDate, lowPrice: Math.round(e.lowPrice),
    })),
  };
});
// Hashrate quotidien depuis 2014 : Coin Metrics, sinon mempool.space (3 ans seulement). Ramené en TH/s.
const hashDaily = await step('Hashrate Coin Metrics', async () => {
  const rows = (await cm('HashRate', '2014-01-01')).filter((x) => +x.HashRate > 0).map((x) => [x.time, +x.HashRate]);
  if (rows.length < 400) throw new Error('historique trop court');
  return { source: 'Coin Metrics', rows };
}) || await step('Hashrate mempool 3 ans', async () => {
  const j = await get('https://mempool.space/api/v1/mining/hashrate/3y');
  return { source: 'mempool.space', rows: j.hashrates.map((x) => [day(x.timestamp * 1000), x.avgHashrate]) };
});
if (hashDaily) {
  // Unité selon l'ordre de grandeur (le réseau est autour de 10^9 TH/s en 2026)
  const k = 10 ** (3 * Math.round(Math.log10(9e8 / hashDaily.rows.at(-1)[1]) / 3));
  const rows = hashDaily.rows.map(([dt, v]) => [dt, v * k]);
  const vals = rows.map((x) => x[1]), m7 = smaS(vals, 7), m30 = smaS(vals, 30), m60 = smaS(vals, 60);
  const price = new Map((realizedAll || []).map((x) => [x[0], x[1]]));
  const costs = new Map(rows.map(([dt], i) => [dt, m7[i] == null ? null : [elecCost(dt, m7[i], effAt(dt), COST.kwh), elecCost(dt, m7[i], bestEffAt(dt), COST.bestKwh)]]));
  d.miners = {
    source: hashDaily.source,
    assumptions: { kwh: COST.kwh, elecShare: COST.elecShare, eff: Math.round(effAt(today) * 10) / 10, effTable: COST.eff,
      bestKwh: COST.bestKwh, bestEff: Math.round(bestEffAt(today) * 10) / 10, bestEffTable: COST.bestEff },
    // [date, MM30 EH/s, MM60 EH/s, coût électrique mineur moyen $/BTC, prix, coût électrique mineurs les plus efficaces $/BTC]
    series: rows.map(([dt], i) => {
      if (dt < FLOOR_FROM || m60[i] == null) return null;
      const [avg, best] = costs.get(dt);
      return [dt, Math.round(m30[i] / 1e6 * 10) / 10, Math.round(m60[i] / 1e6 * 10) / 10, avg, price.get(dt) ?? null, best];
    }).filter(Boolean),
  };
  // Vision longue (depuis mi-2014, échelle log) : [date, prix, prix réalisé, coût moyen, coût efficaces, MM 200 semaines].
  // Avant les 3 dernières années : un point par semaine, le jour le plus bas (pour ne pas lisser les bottoms).
  if (realizedAll) {
    const pts = realizedAll.filter((x) => x[0] >= LONG_FROM && costs.get(x[0])).map(([dt, p, rp]) => [dt, Math.round(p), Math.round(rp), ...costs.get(dt), wmaAll?.get(dt) ?? null]);
    const weeks = new Map();
    for (const x of pts) {
      if (x[0] >= FLOOR_FROM) continue;
      const w = Math.floor(Date.parse(x[0]) / (7 * 864e5));
      if (!weeks.has(w) || x[1] < weeks.get(w)[1]) weeks.set(w, x);
    }
    d.floors.long = [...weeks.values(), ...pts.filter((x) => x[0] >= FLOOR_FROM)];
    // Test sur le passé : quel plancher a le mieux signalé les bottoms absolus des bears 2015, 2018 et 2022 ?
    // Pour chaque bear, on prend la clôture la plus basse, et on mesure l'écart entre ce prix et chaque plancher ce jour-là.
    const BEARS = [['2015', '2014-12-01', '2015-09-30'], ['2018', '2018-11-01', '2019-02-28'], ['2022', '2022-06-01', '2023-01-31']];
    const FLOORS = [['realized', 'Prix réalisé', (x) => x[2]], ['avg', 'Coût électrique, mineur moyen', (x) => x[3]],
      ['full', 'Coût complet, mineur moyen', (x) => x[3] / COST.elecShare], ['best', 'Coût électrique, mineurs les plus efficaces', (x) => x[4]], ['wma', 'MM 200 semaines', (x) => x[5]]];
    const bottoms = BEARS.map(([name, a, b]) => {
      const w = pts.filter((x) => x[0] >= a && x[0] <= b);
      return w.length ? { name, ...w.reduce((m, x) => (x[1] < m.x[1] ? { x } : m), { x: w[0] }) } : null;
    }).filter(Boolean);
    const since = pts.filter((x) => x[0] >= '2015-01-01');
    const res = FLOORS.map(([id, name, f]) => {
      const gaps = bottoms.map((b) => Math.round((b.x[1] / f(b.x) - 1) * 1000) / 10);
      return {
        id, name, gaps,
        meanAbs: Math.round((gaps.reduce((t, g) => t + Math.abs(g), 0) / gaps.length) * 10) / 10,
        touched: gaps.filter((g) => g <= 5).length, // prix au plus 5 % au-dessus du plancher au bottom
        daysBelowPct: Math.round((since.filter((x) => x[1] < f(x)).length / since.length) * 1000) / 10,
      };
    });
    const rank = [...res].sort((a, b) => b.touched - a.touched || a.meanAbs - b.meanAbs);
    d.floors.test = { bottoms: bottoms.map((b) => ({ name: b.name, date: b.x[0], price: Math.round(b.x[1]) })), floors: res, best: rank[0].id };
  }
}
// Puell Multiple : émission quotidienne en $ divisée par sa moyenne sur 365 jours (Coin Metrics), secours BGeometrics
d.puell = await step('Puell Coin Metrics', async () => {
  const rows = (await cm('IssTotUSD', day(Date.now() - 4 * 365 * 864e5))).filter((x) => +x.IssTotUSD > 0);
  const vals = rows.map((x) => +x.IssTotUSD), m = smaS(vals, 365);
  const s = rows.map((x, i) => (m[i] && x.time >= FLOOR_FROM ? [x.time, Math.round((vals[i] / m[i]) * 1000) / 1000] : null)).filter(Boolean);
  if (!s.length) throw new Error('historique trop court');
  return { source: 'Coin Metrics', value: s.at(-1)[1], date: s.at(-1)[0], series: s };
});

// BGeometrics : gratuit sans clé mais 15 appels par jour -> une lecture par jour
if (prev.bgeo?.date === today && !process.env.FORCE_BGEO) d.bgeo = prev.bgeo;
else d.bgeo = await step('BGeometrics', async () => {
  const out = { date: today };
  for (const [k, path] of [['nupl', 'nupl'], ['mvrvz', 'mvrv-zscore'], ['puell', 'puell-multiple'], ['sopr', 'sopr'], ['sth', 'sth-realized-price']]) {
    // Une métrique en échec ne bloque pas les autres
    const j = await get(`https://bitcoin-data.com/v1/${path}/last`).catch((e) => { console.error(`✗ BGeometrics ${path}: ${e.message}`); return null; });
    if (process.env.DEBUG_SOURCES) console.log('BGeometrics', path, JSON.stringify(j));
    const v = j && Object.entries(j).find(([kk, vv]) => !['d', 'unixTs', 'time'].includes(kk) && !isNaN(+vv));
    out[k] = v ? +v[1] : (prev.bgeo?.[k] ?? null);
    // Offre gratuite : données décalées de 7 jours (« delayed »). On garde la vraie date de la donnée.
    if (v && j.d && (!out.asOf || j.d < out.asOf)) out.asOf = j.d;
  }
  return out;
}) || prev.bgeo || null;

if (!d.puell && d.bgeo?.puell != null) d.puell = { source: 'BGeometrics', value: d.bgeo.puell, date: d.bgeo.date, series: [] };

// Gros détenteurs : Strategy (MSTR) et l'ETF IBIT de BlackRock
const soso = (path) => get(`https://openapi.sosovalue.com/openapi/v1${path}`, { headers: { 'x-soso-api-key': process.env.SOSOVALUE_API_KEY } })
  .then((j) => { const list = j.data?.list || j.data || j; if (!Array.isArray(list)) throw new Error('réponse inattendue'); return list; });
const num = (x) => +String(x ?? '').replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1');

// Strategy : historique complet des achats (date, BTC détenus, prix moyen), relu une fois par jour.
// Source 1 : SoSoValue (clé), source 2 : tableau de strategy.com/purchases.
function strategyFromPurchases(rows) {
  // rows : [date, btcAcq, coutUsd, btcTotal] du plus ancien au plus récent -> [date, BTC détenus, prix moyen]
  let cost = 0, held = 0;
  return rows.map(([dt, acq, usd, total]) => {
    if (acq >= 0) cost += usd; else cost += held ? (cost / held) * acq : 0;
    held = total || held + acq;
    return [dt, Math.round(held), held ? Math.round(cost / held) : null];
  });
}
if (prev.holders?.mstr?.fetched === today && prev.holders.mstr.v === 2) d.mstrRaw = prev.holders.mstr;
else {
  const fromSoso = process.env.SOSOVALUE_API_KEY ? await step('Strategy SoSoValue', async () => {
  const all = [];
  let end = null;
  // Pages successives en remontant le temps, jusqu'au premier achat (BTC détenus = BTC achetés)
  for (let i = 0; i < 10; i++) {
    const page = await soso(`/btc-treasuries/MSTR/purchase-history?limit=100${end ? `&end_date=${end}` : ''}`);
    const fresh = page.filter((x) => !all.some((y) => y.date === x.date));
    all.push(...fresh);
    if (!fresh.length) break;
    const first = fresh.reduce((a, x) => (Date.parse(x.date) < Date.parse(a.date) ? x : a));
    if (+first.btc_holding <= +first.btc_acq) break;
    end = day(Date.parse(first.date) - 864e5);
  }
  all.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  // Historique incomplet : le prix moyen recalculé serait faux -> on ne garde que les BTC détenus
  const complete = all.length && +all[0].btc_holding <= +all[0].btc_acq * 1.01;
  const computed = strategyFromPurchases(all.map((x) => [day(Date.parse(x.date)), +x.btc_acq, +x.acq_cost, +x.btc_holding]));
  // avg_btc_cost = coût moyen cumulé publié ; à défaut, recalculé à partir des achats
  return { source: 'SoSoValue', fetched: today, v: 2, complete, series: computed.map(([dt, h, c], i) => [dt, h, Math.round(+all[i].avg_btc_cost) || (complete ? c : null)]) };
}) : null;
  // Historique SoSoValue incomplet (prix moyen inconnu) : on tente le tableau complet de strategy.com
  const fromSite = fromSoso?.complete ? null : await step('Strategy strategy.com', async () => {
  const html = await get('https://www.strategy.com/purchases', { text: true, headers: { 'User-Agent': 'Mozilla/5.0 (dashboard-btc, usage personnel)' } });
  const rows = [];
  for (const tr of html.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim());
    const dm = cells.find((c) => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(c));
    if (!dm) continue;
    const i = cells.indexOf(dm);
    // Colonnes après la date : BTC acquis, prix moyen, coût (M$), BTC détenus
    const [acq, , costM, total] = cells.slice(i + 1, i + 5).map(num);
    const [mo, dd, yy] = dm.split('/');
    if ([acq, costM, total].some((v) => isNaN(v))) continue;
    rows.push([`${yy}-${mo.padStart(2, '0')}-${dd.padStart(2, '0')}`, acq, costM * 1e6, total]);
  }
  if (rows.length < 20) throw new Error('tableau introuvable (page chargée en JavaScript ?)');
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return { source: 'strategy.com', fetched: today, v: 2, series: strategyFromPurchases(rows) };
  });
  d.mstrRaw = fromSite || fromSoso || prev.holders?.mstr || null;
}

// IBIT : BTC détenus (fichier quotidien d'iShares), coût moyen estimé = flux nets cumulés / BTC détenus (SoSoValue)
hist.ibit = hist.ibit || [];
const ibitBtc = await step('IBIT iShares', async () => {
  const csv = await get('https://www.ishares.com/us/products/333011/ibit/latest-holdings.csv', { text: true, headers: { 'User-Agent': 'Mozilla/5.0 (dashboard-btc, usage personnel)' } });
  const lines = csv.split(/\r?\n/);
  const asOf = lines.find((l) => /holdings as of/i.test(l));
  const hi = lines.findIndex((l) => /quantity/i.test(l) && /ticker/i.test(l));
  if (hi < 0) throw new Error('format du fichier changé');
  const split = (l) => [...l.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map((m) => (m[2] ?? m[1]).trim()).slice(0, -1);
  const head = split(lines[hi]).map((h) => h.toLowerCase());
  const row = lines.slice(hi + 1).map(split).find((c) => /^(btc|bitcoin)$/i.test(c[0]) || /bitcoin/i.test(c[1] || ''));
  const btc = row && num(row[head.indexOf('quantity')]);
  if (!btc) throw new Error('ligne bitcoin introuvable');
  const dt = asOf ? Date.parse(asOf.replace(/^.*as of\s*,?\s*"?/i, '').replace(/".*$/, '')) : NaN;
  return { date: isNaN(dt) ? today : day(dt), btc };
});
if (ibitBtc) {
  const old = hist.ibit.find((x) => x[0] === ibitBtc.date);
  hist.ibit = [...hist.ibit.filter((x) => x[0] !== ibitBtc.date), [ibitBtc.date, ibitBtc.btc, old?.[2] ?? null]];
}
if (process.env.SOSOVALUE_API_KEY && prev.holders?.ibitFlowsFetched !== today) {
  await step('IBIT SoSoValue', async () => {
    const closes = new Map(d.price?.closes || []);
    for (const x of await soso('/etfs/IBIT/history')) {
      if (x.cum_inflow == null || x.net_assets == null || !closes.get(x.date)) continue;
      const btc = +x.net_assets / closes.get(x.date), cost = Math.round(+x.cum_inflow / btc);
      const old = hist.ibit.find((y) => y[0] === x.date);
      hist.ibit = [...hist.ibit.filter((y) => y[0] !== x.date), [x.date, old?.[1] ?? Math.round(btc), cost]];
    }
  });
}
hist.ibit = hist.ibit.sort((a, b) => a[0].localeCompare(b[0])).slice(-800);
d.holders = {
  mstr: d.mstrRaw,
  ibit: hist.ibit.length ? { source: process.env.SOSOVALUE_API_KEY ? 'iShares + SoSoValue' : 'iShares', series: hist.ibit } : null,
  ibitFlowsFetched: process.env.SOSOVALUE_API_KEY && !errors.some((e) => e.source === 'IBIT SoSoValue') ? today : prev.holders?.ibitFlowsFetched,
};
delete d.mstrRaw;

// Zones de liquidité : murs d'ordres dans les carnets de Kraken, Coinbase, OKX et Binance.
// Les prix sont regroupés par tranches (0,25 % du prix) ; un « mur » est une tranche bien plus chargée que la normale.
// Chaque passage garde une photo des murs : un mur vu à plusieurs passages de suite est un mur durable
// (ordres maintenus ou renouvelés au même prix : version simple de la détection d'icebergs).
const books = {};
const side = (rows, f = (r) => [+r[0], +r[1]]) => rows.map(f).filter(([p, q]) => p > 0 && q > 0);
books.Kraken = await step('Carnet Kraken', async () => {
  const j = await get('https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=500');
  const b = Object.values(j.result)[0];
  return { bids: side(b.bids), asks: side(b.asks) };
});
books.Coinbase = await step('Carnet Coinbase', async () => {
  const j = await get('https://api.exchange.coinbase.com/products/BTC-USD/book?level=2');
  return { bids: side(j.bids), asks: side(j.asks) };
});
books.OKX = await step('Carnet OKX', async () => {
  const j = await get('https://www.okx.com/api/v5/market/books-full?instId=BTC-USDT&sz=5000')
    .catch(() => get('https://www.okx.com/api/v5/market/books?instId=BTC-USDT&sz=400'));
  return { bids: side(j.data[0].bids), asks: side(j.data[0].asks) };
});
books.Binance = await step('Carnet Binance', async () => {
  const j = await get('https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT&limit=5000');
  return { bids: side(j.bids), asks: side(j.asks) };
});
hist.walls = hist.walls || [];
d.book = await step('Zones de liquidité', async () => {
  const ok = Object.entries(books).filter(([, b]) => b && b.bids.length && b.asks.length);
  if (!ok.length) throw new Error('aucun carnet lu');
  const mid = d.price?.last || (ok[0][1].bids[0][0] + ok[0][1].asks[0][0]) / 2;
  const raw = mid * 0.0025, mag = 10 ** Math.floor(Math.log10(raw));
  const bin = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((x) => x >= raw);
  const range = 0.15;
  // Chaque plateforme ne publie qu'une partie de son carnet (Kraken et OKX : quelques % autour du prix) :
  // une tranche est comparée, plateforme par plateforme, à la tranche médiane de cette plateforme,
  // en ne comptant que les plateformes dont le carnet couvre ce prix.
  const bins = new Map(); // "côté:prix" -> { side, price, btc, ex: {nom: BTC} }
  const cover = {}, per = {};
  for (const [name, b] of ok) {
    const lo = Math.max(Math.min(...b.bids.map((r) => r[0])), mid * (1 - range));
    const hi = Math.min(Math.max(...b.asks.map((r) => r[0])), mid * (1 + range));
    cover[name] = { bas: Math.round((lo / mid - 1) * 1000) / 10, haut: Math.round((hi / mid - 1) * 1000) / 10, lo, hi };
    const own = new Map();
    for (const [s, rows] of [['bid', b.bids], ['ask', b.asks]]) {
      for (const [p, q] of rows) {
        if (p < lo || p > hi) continue;
        const k = Math.round(p / bin) * bin, key = `${s}:${k}`;
        own.set(key, (own.get(key) || 0) + q);
        const x = bins.get(key) || { side: s, price: k, btc: 0, ex: {} };
        x.btc += q; x.ex[name] = (x.ex[name] || 0) + q;
        bins.set(key, x);
      }
    }
    const v = [...own.values()].sort((x, y) => x - y);
    per[name] = v[Math.floor(v.length / 2)] || 1;
  }
  const all = [...bins.values()].map((x) => {
    const covering = ok.map(([n]) => n).filter((n) => x.price >= cover[n].lo && x.price <= cover[n].hi);
    return { ...x, ratio: covering.reduce((t, n) => t + (x.ex[n] || 0) / per[n], 0) / (covering.length || 1) };
  });
  for (const c of Object.values(cover)) { delete c.lo; delete c.hi; }
  const med = all.map((x) => x.btc).sort((a, b) => a - b)[Math.floor(all.length / 2)] || 1;
  // Murs : au moins 3 fois une tranche normale, hors écart immédiat autour du prix, les 6 plus forts de chaque côté
  const pick = (s) => all.filter((x) => x.side === s && x.ratio >= 3 && Math.abs(x.price / mid - 1) >= 0.005)
    .sort((a, b) => b.ratio - a.ratio).slice(0, 6);
  const walls = [...pick('bid'), ...pick('ask')];
  const snap = [new Date().toISOString(), walls.map((w) => [w.side, w.price, Math.round(w.btc)])];
  hist.walls = [...hist.walls, snap].slice(-12); // 12 passages = environ 24 h
  const seen = (w) => hist.walls.filter(([, ws]) => ws.some(([s, p]) => s === w.side && Math.abs(p - w.price) <= bin)).length;
  return {
    at: snap[0], mid: Math.round(mid), bin, median: Math.round(med * 10) / 10, cover, passages: hist.walls.length,
    walls: walls.map((w) => ({
      side: w.side, price: w.price, btc: Math.round(w.btc * 10) / 10, usd: Math.round(w.btc * w.price),
      pct: Math.round((w.price / mid - 1) * 1000) / 10, ratio: Math.round(w.ratio * 10) / 10, seen: seen(w),
      ex: Object.fromEntries(Object.entries(w.ex).map(([k, v]) => [k, Math.round(v * 10) / 10])),
    })).sort((a, b) => b.price - a.price),
  };
});

// GEX : exposition gamma des teneurs de marché, à partir des options BTC (open interest + volatilité implicite).
// Deribit (non agréé MiCA) : exception accordée par Bruno le 16/12/2026, lecture seule et uniquement pour le GEX,
// car il détient l'essentiel des options BTC. OKX (agréé MiCA) complète. Hors jauges : repère de volatilité.
const opts = {};
opts.Deribit = await step('Options Deribit', async () => {
  const j = await get('https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option');
  return j.result.map((x) => ({ ...parseOption(x.instrument_name), oi: +x.open_interest, iv: +x.mark_iv / 100, und: +x.underlying_price, ex: 'Deribit' }));
});
opts.OKX = await step('Options OKX', async () => {
  const [sum, oi] = await Promise.all([
    get('https://www.okx.com/api/v5/public/opt-summary?uly=BTC-USD'),
    get('https://www.okx.com/api/v5/public/open-interest?instType=OPTION&uly=BTC-USD'),
  ]);
  const iv = new Map(sum.data.map((x) => [x.instId, +x.markVol]));
  return oi.data.map((x) => ({ ...parseOption(x.instId), oi: +x.oiCcy, iv: iv.get(x.instId), ex: 'OKX' }));
});
// Bybit (agréé MiCA) refuse les serveurs de GitHub (HTTP 403, testé le 16/12/2026) : non lu.
d.gex = await step('GEX', async () => {
  const rows = Object.values(opts).filter(Boolean).flat().filter((r) => r.strike);
  if (!rows.length) throw new Error('aucune option lue');
  const S = d.price?.last || rows.find((r) => r.und)?.und;
  const g = computeGex(rows, S);
  if (!g) throw new Error('aucune option exploitable');
  if (process.env.DEBUG_SOURCES) console.log('GEX', JSON.stringify(g), Object.fromEntries(Object.entries(opts).map(([k, v]) => [k, v?.length ?? 'erreur'])));
  // Historique : dernière valeur de chaque jour, pour situer le GEX du jour (percentile sur 90 jours)
  hist.gex = [...(hist.gex || []).filter((x) => x[0] !== today), [today, g.total]].slice(-400);
  const past = hist.gex.slice(-90).map((x) => x[1]);
  return { ...g, at: new Date().toISOString(), sources: Object.keys(opts).filter((k) => opts[k]?.length),
    pct: past.length >= 20 ? Math.round(past.filter((v) => v <= g.total).length / past.length * 100) : null, days: past.length };
});

// Score calculé avec les réglages par défaut (pour l'historique et les alertes de l'étape 4)
const ev = evaluate(d);
d.score = { total: ev.total, label: ev.label, opp: ev.opp, oppLabel: ev.oppLabel, blocks: Object.fromEntries(ev.blocks.map((b) => [b.id, b.score])) };
hist.score = [...(hist.score || []).filter((x) => x[0] !== today), [today, ev.total]].slice(-400);
hist.opp = [...(hist.opp || []).filter((x) => x[0] !== today), [today, ev.opp]].slice(-400);
d.scoreHistory = hist.score;
d.oppHistory = hist.opp;
// Prévision à 90 j avec le dernier modèle entraîné (site/model.json)
const model = await readFile(new URL('../site/model.json', import.meta.url), 'utf8').then(JSON.parse).catch(() => null);
const pr = predict(d, model);
if (pr) {
  d.pred = { p: Math.round(pr.p * 100), horizon: model.horizon };
  hist.pred = [...(hist.pred || []).filter((x) => x[0] !== today), [today, d.pred.p]].slice(-400);
  d.predHistory = hist.pred;
}
d.errors = errors;

await writeFile(OUT, JSON.stringify(d));
await writeFile(HIST, JSON.stringify(hist));
console.log(`Score ${ev.total} (${ev.label}), ${errors.length} source(s) en erreur`);
