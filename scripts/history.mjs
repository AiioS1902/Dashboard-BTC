// Chargement des historiques gratuits (partagé par backtest.mjs et predict.mjs).
// Prix et MVRV : Coin Metrics (depuis 2011) ; Fear & Greed (depuis 2018) ; FRED ; stablecoins DefiLlama.
const UA = { 'User-Agent': 'dashboard-btc/1.0 (personal, non-commercial)' };
export const day = (t) => new Date(t).toISOString().slice(0, 10);

async function get(url, text) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return text ? r.text() : r.json();
}
const fredCsv = async (id, lagDays = 0) => {
  const txt = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=2010-01-01`, true);
  return txt.trim().split('\n').slice(1).map((l) => l.split(','))
    .filter(([, v]) => v && v !== '.' && !isNaN(+v))
    .map(([d, v]) => [day(Date.parse(d) + lagDays * 864e5), +v]);
};

// Dernier index d'une série datée <= date (recherche dichotomique)
const upto = (s, d) => { let lo = 0, hi = s.length - 1, k = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (s[m][0] <= d) { k = m; lo = m + 1; } else hi = m - 1; } return k; };
const win = (s, d, n) => { const k = upto(s, d); return k < 0 ? [] : s.slice(Math.max(0, k - n + 1), k + 1); };

export async function loadHistory() {
  let cm = [], url = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=PriceUSD,CapMVRVCur&frequency=1d&start_time=2011-01-01&page_size=10000';
  while (url) { const j = await get(url); cm = cm.concat(j.data); url = j.next_page_url; }
  cm = cm.filter((x) => x.PriceUSD && x.CapMVRVCur).map((x) => ({ d: x.time.slice(0, 10), p: +x.PriceUSD, mvrv: +x.CapMVRVCur }));
  const fngJ = await get('https://api.alternative.me/fng/?limit=0');
  const fng = new Map(fngJ.data.map((x) => [day(+x.timestamp * 1000), +x.value]));
  const dollar = await fredCsv('DTWEXBGS', 3);
  const us10y = await fredCsv('DGS10', 1);
  const m2 = await fredCsv('M2SL', 45); // M2 est publié environ 6 semaines après le mois : décalé pour ne pas « voir le futur »
  const st = await get('https://stablecoins.llama.fi/stablecoincharts/all');
  const stables = st.map((x) => [day(+x.date * 1000), +x.totalCirculatingUSD?.peggedUSD || 0]).filter((x) => x[1] > 0);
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
    };
  };
  const fwd = (i, n) => (cm[i + n] ? cm[i + n].p / cm[i].p - 1 : null);
  return { cm, dataAt, fwd };
}
