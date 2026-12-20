// Chargement des historiques gratuits (partagé par backtest.mjs et predict.mjs).
// Prix et MVRV : Coin Metrics (depuis 2011) ; Fear & Greed (depuis 2018) ; FRED ; stablecoins DefiLlama.
const UA = { 'User-Agent': 'dashboard-btc/1.0 (personal, non-commercial)' };
export const day = (t) => new Date(t).toISOString().slice(0, 10);

async function get(url, text) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return text ? r.text() : r.json();
}
// FRED : pause et nouveaux essais (403 fréquents depuis GitHub depuis le 19/12/2026) ;
// API officielle si le secret FRED_API_KEY existe.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fredRows = async (id) => {
  const key = process.env.FRED_API_KEY;
  if (key) {
    const j = await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&api_key=${key}&file_type=json&observation_start=2010-01-01`);
    return j.observations.map((o) => [o.date, o.value]);
  }
  const txt = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=2010-01-01`, true);
  return txt.trim().split('\n').slice(1).map((l) => l.split(','));
};
const fredCsv = async (id, lagDays = 0) => {
  for (let k = 0; ; k++) {
    await sleep(1500);
    try {
      return (await fredRows(id))
        .filter(([, v]) => v && v !== '.' && !isNaN(+v))
        .map(([d, v]) => [day(Date.parse(d) + lagDays * 864e5), +v]);
    } catch (e) {
      if (k >= 3) throw new Error(String(e.message).replace(/api_key=[^&]+/, 'api_key=***'));
      await sleep([5000, 15000, 30000][k]);
    }
  }
};

// Dernier index d'une série datée <= date (recherche dichotomique)
const upto = (s, d) => { let lo = 0, hi = s.length - 1, k = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= d) { k = m; lo = m + 1; } else hi = m - 1; } return k; };
const win = (s, d, n) => { const k = upto(s, d); return k < 0 ? [] : s.slice(Math.max(0, k - n + 1), k + 1); };

export async function loadHistory() {
  let cm = [], url = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=PriceUSD,CapMVRVCur,IssTotUSD&frequency=1d&start_time=2010-07-18&page_size=10000';
  while (url) { const j = await get(url); cm = cm.concat(j.data); url = j.next_page_url; }
  // Prix depuis 2010 (pour la MM 200 semaines), MVRV et émission en $ (Puell) quand ils existent
  const px = cm.filter((x) => +x.PriceUSD > 0).map((x) => [x.time.slice(0, 10), +x.PriceUSD]);
  const iss = cm.filter((x) => +x.IssTotUSD > 0).map((x) => [x.time.slice(0, 10), +x.IssTotUSD]);
  cm = cm.filter((x) => x.PriceUSD && x.CapMVRVCur).map((x) => ({ d: x.time.slice(0, 10), p: +x.PriceUSD, mvrv: +x.CapMVRVCur }));
  const fngJ = await get('https://api.alternative.me/fng/?limit=0');
  const fng = new Map(fngJ.data.map((x) => [day(+x.timestamp * 1000), +x.value]));
  const dollar = await fredCsv('DTWEXBGS', 3);
  const us10y = await fredCsv('DGS10', 1);
  const m2 = await fredCsv('M2SL', 45); // M2 est publié environ 6 semaines après le mois : décalé pour ne pas « voir le futur »
  const st = await get('https://stablecoins.llama.fi/stablecoincharts/all');
  const stables = st.map((x) => [day(+x.date * 1000), +x.totalCirculatingUSD?.peggedUSD || 0]).filter((x) => x[1] > 0);
  // Liquidité macro (mêmes séries que le job quotidien), décalées de leur délai de publication
  const fedHi = await fredCsv('DFEDTARU', 1).catch(() => []);
  const walcl = await fredCsv('WALCL', 1).catch(() => []), tga = await fredCsv('WTREGEN', 1).catch(() => []), rrp = await fredCsv('RRPONTSYD', 1).catch(() => []);
  const atS = (s, dt) => { const k = upto(s, dt); return k < 0 ? null : s[k][1]; };
  const fedbs = walcl.map(([dt, v]) => [dt, Math.round(v / 1000)]);
  const fednet = walcl.map(([dt, v]) => { const t = atS(tga, dt); return t == null ? null : [dt, Math.round((v - t) / 1000 - (atS(rrp, dt) ?? 0))]; }).filter(Boolean);
  // MM 200 semaines (1 400 jours) et Puell (émission / moyenne 365 j), calculées une fois
  const wma = new Map(), puell = new Map();
  { let sum = 0; px.forEach(([dt, v], i) => { sum += v; if (i >= 1400) sum -= px[i - 1400][1]; if (i >= 1399) wma.set(dt, sum / 1400); }); }
  { let sum = 0; iss.forEach(([dt, v], i) => { sum += v; if (i >= 365) sum -= iss[i - 365][1]; if (i >= 364) puell.set(dt, v / (sum / 365)); }); }
  const closes = cm.map((x) => [x.d, x.p]);
  // Données telles qu'on les aurait vues le jour i (rien après ce jour), au même format que data.json
  const dataAt = (i) => {
    const t = cm[i].d;
    return {
      price: { closes: closes.slice(Math.max(0, i - 399), i + 1), last: cm[i].p },
      mvrv: { value: cm[i].mvrv },
      fng: fng.has(t) ? { value: fng.get(t) } : null,
      dollar: { series: win(dollar, t, 200) },
      us10y: { series: win(us10y, t, 120) },
      m2: { series: win(m2, t, 30) },
      stables: { series: win(stables, t, 120) },
      fedrate: { series: win(fedHi, t, 400).map(([dt, v]) => [dt, v, v - 0.25]) },
      fedbs: { balance: win(fedbs, t, 30), net: win(fednet, t, 30) },
      wma200: wma.has(t) ? { value: wma.get(t) } : null,
      puell: puell.has(t) ? { value: puell.get(t) } : null,
      floors: { series: [[t, cm[i].p, cm[i].p / cm[i].mvrv]] },
    };
  };
  const fwd = (i, n) => (cm[i + n] ? cm[i + n].p / cm[i].p - 1 : null);
  return { cm, dataAt, fwd };
}
