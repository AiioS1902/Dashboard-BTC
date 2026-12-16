// GEX (exposition gamma des teneurs de marché) à partir des options BTC.
// Chaque plateforme fournit, pour chaque option : prix d'exercice, échéance, call/put, open interest (en BTC)
// et volatilité implicite. Le gamma est recalculé ici avec Black-Scholes, de la même façon pour toutes.
//
// Convention habituelle (SpotGamma, Glassnode...) : les clients achètent surtout des puts (protection) et vendent
// des calls (rendement), donc les teneurs de marché sont acheteurs de calls (gamma +) et vendeurs de puts (gamma −).
// GEX d'un prix d'exercice = gamma × open interest × prix² × 1 % × (+1 call, −1 put)
// = dollars de BTC que les teneurs de marché doivent acheter (+) ou vendre (−) pour se couvrir quand le prix monte de 1 %.
// GEX > 0 : ils vendent la hausse et achètent la baisse (amortisseur). GEX < 0 : ils suivent le mouvement (accélérateur).

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
// Échéances à 08:00 UTC sur Deribit, OKX et Bybit (format des noms)
export function parseExpiry(s) {
  let m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(s); // 27DEC26
  if (m) return Date.UTC(2000 + +m[3], MONTHS[m[2]], +m[1], 8);
  m = /^(\d{2})(\d{2})(\d{2})$/.exec(s); // 261227
  if (m) return Date.UTC(2000 + +m[1], +m[2] - 1, +m[3], 8);
  return null;
}
// « BTC-27DEC26-45000-C », « BTC-USD-261227-45000-C », « BTC-27DEC26-45000-C-USDT »
export function parseOption(name) {
  const p = name.split('-');
  const i = p.findIndex((x) => x === 'C' || x === 'P');
  if (i < 2) return null;
  const strike = +p[i - 1], expiry = parseExpiry(p[i - 2]);
  if (!strike || !expiry) return null;
  return { strike, expiry, type: p[i] };
}

const pdf = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
// Gamma Black-Scholes (sans taux d'intérêt), par BTC d'option
export function bsGamma(S, K, T, iv) {
  if (!(S > 0 && K > 0 && T > 0 && iv > 0)) return 0;
  const v = iv * Math.sqrt(T);
  const d1 = (Math.log(S / K) + v * v / 2) / v;
  return pdf(d1) / (S * v);
}

const YEAR = 365 * 864e5;
// GEX total si le prix était S (volatilités implicites inchangées)
function totalAt(rows, S, now) {
  let t = 0;
  for (const r of rows) t += (r.type === 'C' ? 1 : -1) * bsGamma(S, r.strike, Math.max((r.expiry - now) / YEAR, 1 / 8760), r.iv) * r.oi * S * S * 0.01;
  return t;
}

// rows : [{ strike, expiry, type, oi (BTC), iv (décimal), ex }] ; S : prix actuel
export function computeGex(rows, S, now = Date.now(), opt = {}) {
  const maxDays = opt.maxDays ?? 90; // au-delà, le gamma est trop faible pour compter à court terme
  rows = rows.filter((r) => r.oi > 0 && r.iv > 0 && r.expiry > now && r.expiry - now <= maxDays * 864e5);
  if (!rows.length) return null;
  const T = (r) => Math.max((r.expiry - now) / YEAR, 1 / 8760);
  const byStrike = new Map();
  let calls = 0, puts = 0;
  for (const r of rows) {
    const g = bsGamma(S, r.strike, T(r), r.iv) * r.oi * S * S * 0.01;
    const x = byStrike.get(r.strike) || { strike: r.strike, call: 0, put: 0, oiC: 0, oiP: 0 };
    if (r.type === 'C') { x.call += g; x.oiC += r.oi; calls += g; } else { x.put -= g; x.oiP += r.oi; puts -= g; }
    byStrike.set(r.strike, x);
  }
  const strikes = [...byStrike.values()].map((x) => ({ ...x, net: x.call + x.put })).sort((a, b) => a.strike - b.strike);
  const total = calls + puts;

  // Seuil de bascule (« zero gamma ») : prix où le GEX total changerait de signe, cherché de −30 % à +30 %
  const grid = [];
  for (let k = -60; k <= 60; k++) { const s = S * (1 + k * 0.005); grid.push([s, totalAt(rows, s, now)]); }
  const flips = [];
  for (let i = 1; i < grid.length; i++) {
    const [s0, g0] = grid[i - 1], [s1, g1] = grid[i];
    if (g0 === 0 || Math.sign(g0) !== Math.sign(g1)) flips.push(s0 + (s1 - s0) * (g0 / (g0 - g1)));
  }
  const flip = flips.sort((a, b) => Math.abs(a - S) - Math.abs(b - S))[0] ?? null;

  // Murs : prix d'exercice au gamma net le plus fort de chaque signe, à ±20 % du prix
  const near = strikes.filter((x) => Math.abs(x.strike / S - 1) <= 0.2);
  const callWall = near.filter((x) => x.net > 0).sort((a, b) => b.net - a.net)[0]?.strike ?? null;
  const putWall = near.filter((x) => x.net < 0).sort((a, b) => a.net - b.net)[0]?.strike ?? null;
  // Niveaux marquants : prix d'exercice dont le |GEX| dépasse 30 % du plus fort, en dessous et au-dessus du prix
  const maxAbs = Math.max(...near.map((x) => Math.abs(x.net)), 1);
  const big = near.filter((x) => Math.abs(x.net) >= 0.3 * maxAbs);
  const below = big.filter((x) => x.strike < S).sort((a, b) => b.strike - a.strike).map((x) => x.strike);
  const above = big.filter((x) => x.strike > S).sort((a, b) => a.strike - b.strike).map((x) => x.strike);
  // Cible en cas de cassure : le plus gros niveau au-delà du premier niveau clé (là où les couvertures se calment)
  const target = (side) => {
    const first = side < 0 ? below[0] : above[0];
    if (first == null) return null;
    return near.filter((x) => (side < 0 ? x.strike < first : x.strike > first)).sort((a, b) => Math.abs(b.net) - Math.abs(a.net))[0]?.strike ?? null;
  };

  // Max pain de la prochaine grosse échéance (celle qui a le plus d'open interest dans les 35 jours)
  const exp = new Map();
  for (const r of rows) if (r.expiry - now <= 35 * 864e5) exp.set(r.expiry, (exp.get(r.expiry) || 0) + r.oi);
  const mainExp = [...exp.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  let maxPain = null;
  if (mainExp) {
    const er = rows.filter((r) => r.expiry === mainExp);
    const ks = [...new Set(er.map((r) => r.strike))];
    const pain = (P) => er.reduce((t, r) => t + r.oi * (r.type === 'C' ? Math.max(0, P - r.strike) : Math.max(0, r.strike - P)), 0);
    maxPain = ks.map((k) => [k, pain(k)]).sort((a, b) => a[1] - b[1])[0][0];
  }
  // Part du gamma qui disparaît à la prochaine échéance (souvent vendredi 08:00 UTC)
  const nextExp = Math.min(...rows.map((r) => r.expiry));
  const absAll = rows.reduce((t, r) => t + bsGamma(S, r.strike, T(r), r.iv) * r.oi, 0) || 1;
  const absNext = rows.filter((r) => r.expiry === nextExp).reduce((t, r) => t + bsGamma(S, r.strike, T(r), r.iv) * r.oi, 0);

  const oiBy = {};
  for (const r of rows) oiBy[r.ex] = (oiBy[r.ex] || 0) + r.oi;
  const R = (x) => Math.round(x);
  return {
    spot: R(S), total: R(total), calls: R(calls), puts: R(puts), flip: flip && R(flip), callWall, putWall,
    below: below.slice(0, 3), above: above.slice(0, 3), downTarget: target(-1), upTarget: target(1),
    maxPain, maxPainDate: mainExp ? new Date(mainExp).toISOString() : null,
    nextExpiry: new Date(nextExp).toISOString(), nextShare: Math.round(absNext / absAll * 100),
    oiBtc: Object.fromEntries(Object.entries(oiBy).map(([k, v]) => [k, R(v)])),
    // Prix d'exercice à ±35 % du prix, pour le graphique et le tableau
    strikes: strikes.filter((x) => Math.abs(x.strike / S - 1) <= 0.35).map((x) => [x.strike, R(x.net), R(x.call), R(x.put), R(x.oiC), R(x.oiP)]),
  };
}
