// Job planifié (GitHub Actions) : lit les API gratuites et écrit site/data.json.
// Node 20+, sans dépendance. Usage : node scripts/fetch-data.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { evaluate, predict } from '../site/score.js';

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
const fredCsv = async (id, days) => {
  const start = day(Date.now() - days * 864e5);
  const txt = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${start}`, { text: true });
  return txt.trim().split('\n').slice(1).map((l) => l.split(',')).filter(([, v]) => v && v !== '.' && !isNaN(+v)).map(([d, v]) => [d, +v]);
};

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
d.oi = await step('Open interest OKX (historique)', async () => {
  const j = await get('https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-volume?ccy=BTC&period=1D');
  return { source: 'OKX (tous contrats BTC)', series: j.data.map((r) => [day(+r[0]), +r[1]]).reverse().slice(-60) };
});
d.longshort = await step('Long/short OKX', async () => {
  const j = await get('https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=BTC&period=1D');
  return { series: j.data.map((r) => [day(+r[0]), +r[1]]).reverse().slice(-60) };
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

d.dollar = await step('Dollar FRED', async () => ({ series: await fredCsv('DTWEXBGS', 200) }));
d.us10y = await step('Taux 10 ans FRED', async () => ({ series: await fredCsv('DGS10', 120) }));
d.m2 = await step('M2 FRED', async () => ({ series: await fredCsv('M2SL', 1500) }));
// Liquidité macro (FRED) : taux directeur de la Fed (fourchette), bilan de la Fed,
// liquidité nette = bilan - compte du Trésor (TGA) - reverse repo (RRP), en milliards de dollars.
// Taux : on ne garde que les dates de changement (et le dernier jour) pour alléger data.json.
d.fedrate = await step('Taux Fed FRED', async () => {
  const [hi, lo] = await Promise.all([fredCsv('DFEDTARU', 1100), fredCsv('DFEDTARL', 1100)]);
  const loAt = new Map(lo);
  return { series: hi.filter((x, i) => !i || i === hi.length - 1 || x[1] !== hi[i - 1][1]).map(([dt, v]) => [dt, v, loAt.get(dt) ?? v - 0.25]) };
});
d.fedbs = await step('Bilan Fed FRED', async () => {
  const [walcl, tga, rrp] = await Promise.all([fredCsv('WALCL', 1100), fredCsv('WTREGEN', 1100), fredCsv('RRPONTSYD', 1100)]);
  const at = (s, dt) => { let b = null; for (const [x, v] of s) { if (x <= dt) b = v; else break; } return b; };
  // WALCL et WTREGEN en millions de $ (chaque mercredi), RRPONTSYD en milliards de $ (chaque jour)
  return {
    balance: walcl.map(([dt, v]) => [dt, Math.round(v / 1000)]),
    net: walcl.map(([dt, v]) => { const t = at(tga, dt), r = at(rrp, dt); return t == null || r == null ? null : [dt, Math.round((v - t) / 1000 - r)]; }).filter(Boolean),
  };
});
d.stables = await step('Stablecoins DefiLlama', async () => {
  const j = await get('https://stablecoins.llama.fi/stablecoincharts/all');
  return { series: j.slice(-120).map((x) => [day(+x.date * 1000), +x.totalCirculatingUSD.peggedUSD]) };
});

d.hashrate = await step('Hashrate mempool', async () => {
  const j = await get('https://mempool.space/api/v1/mining/hashrate/3m');
  return { series: j.hashrates.map((x) => [day(x.timestamp * 1000), x.avgHashrate]), difficulty: j.currentDifficulty };
});
d.premium = await step('Prime Coinbase', async () => {
  const [cb, okx] = await Promise.all([
    get('https://api.exchange.coinbase.com/products/BTC-USD/ticker'),
    get('https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT'),
  ]);
  return { pct: (+cb.price / +okx.data[0].last - 1) * 100 };
});
d.dvol = await step('DVOL Deribit', async () => {
  const j = await get(`https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=BTC&resolution=1D&start_timestamp=${Date.now() - 10 * 864e5}&end_timestamp=${Date.now()}`);
  return { value: j.result.data.at(-1)[4] };
});

// BGeometrics : gratuit sans clé mais 15 appels par jour -> une lecture par jour
if (prev.bgeo?.date === today) d.bgeo = prev.bgeo;
else d.bgeo = await step('BGeometrics', async () => {
  const out = { date: today };
  for (const [k, path] of [['nupl', 'nupl'], ['mvrvz', 'mvrv-zscore'], ['puell', 'puell-multiple'], ['sopr', 'sopr']]) {
    let j = await get(`https://bitcoin-data.com/v1/${path}/last`).catch(() => null);
    if (!j) j = await get(`https://bitcoin-data.com/v1/${path}`).then((a) => a.at(-1));
    const v = Object.entries(j).find(([kk, vv]) => !['d', 'unixTs', 'time'].includes(kk) && !isNaN(+vv));
    out[k] = v ? +v[1] : null;
  }
  return out;
}) || prev.bgeo || null;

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
