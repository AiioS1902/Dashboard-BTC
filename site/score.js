// Calcul du score de tendance BTC.
// Partagé entre la page (navigateur) et le job GitHub Actions (Node).
// Deux jauges distinctes :
// - la tendance du marché (blocs Tendance + Macro) : +1 le marché monte, -1 il baisse ;
// - l'opportunité d'achat DCA (bloc Opportunité) : +1 bon marché / peur, -1 cher / euphorie.
// Les deux ne se compensent plus : un marché qui chute et devient bon marché donne
// « tendance baissière » ET « opportunité forte ».

export const BLOCKS = [
  { id: 'trend', gauge: 'dir', name: 'Tendance', dca: "Le marché monte ou baisse en ce moment : sert à placer les ordres spot, pas à prévoir l'avenir" },
  { id: 'macro', gauge: 'dir', name: 'Macro et liquidité', dca: 'Le vent de fond, lent' },
  { id: 'value', gauge: 'opp', name: "Opportunité d'achat", dca: "Le prix est cher ou bon marché, la foule a peur ou est euphorique : renforcer le DCA quand c'est favorable" },
  { id: 'cycle', name: 'Cycle on-chain (affiché seulement)', dca: "Même famille que le MVRV : ils confirment la lecture du cycle sans compter une deuxième fois dans la jauge Opportunité" },
  { id: 'context', name: 'Contexte (hors score par défaut)', dca: 'Indicateurs complémentaires, poids 0 tant que tu ne les actives pas' },
];

// Seuils et poids par défaut (doc des sources, validés le 11/12/2026). Modifiables dans la page.
export const DEFAULTS = {
  bullAt: 30, bearAt: -30,
  oppHigh: 50, oppLow: -50,
  // Aide au DCA : multiplicateur du montant habituel selon la jauge Opportunité (premier seuil atteint)
  dca: [{ min: 80, x: 2 }, { min: 50, x: 1.5 }, { min: -50, x: 1 }, { min: -80, x: 0.75 }, { min: -101, x: 0.5 }],
  ind: {
    // Jauge Tendance revue le 16/12/2026 (scripts/recherche.mjs) : la pente de la MM200 et le dollar tiennent le mieux
    // sur 2014-2026 ; taux 10 ans, M2 et régime de liquidité n'apportent rien (voire l'inverse) et passent à 0.
    ma:        { w: 20 },
    momentum:  { w: 15, move: 10 },
    slope:     { w: 15, move: 1 },
    etf:       { w: 10, bull: 1000, bear: -1000, alertDay: 500 },
    funding:   { w: 10, bull: 0, mid: 0.01, bear: 0.03 }, // 0,01 % / 8 h = niveau normal
    oi:        { w: 0,  move: 2 },
    dominance: { w: 5,  move: 0.5 },
    mvrv:      { w: 25, bull: 1, mid: 1.6, bear: 3 }, // backtest 12/12/2026 : MVRV = meilleur indicateur d'opportunité ; 1,6 ≈ niveau médian depuis 2018
    fng:       { w: 10, bull: 10, mid: 50, bear: 101 }, // étude du 13/12/2026 : seul le niveau < 10 précède un rebond (30 j : 76 % de hausses) ; l'avidité n'annonce pas de baisse fiable
    dollar:    { w: 10 },
    us10y:     { w: 0,  bull: 0.1, bear: 0.25 },
    stables:   { w: 5,  move: 0.5 },
    m2:        { w: 0 },
    fedrate:   { w: 0 },                       // bloc Liquidité macro (13/12) : affiché, hors score tant que non activé
    fedbs:     { w: 0,  move: 1 },
    netliq:    { w: 0,  move: 2 },
    longshort: { w: 0,  bull: 0.8, bear: 2 },
    premium:   { w: 0,  move: 0.05 },
    vol:       { w: 0 },
    halving:   { w: 0 },
    nupl:      { w: 0,  bull: 0, bear: 0.75 },
    mvrvz:     { w: 0,  bull: 0, bear: 7 },
    sopr:      { w: 0,  bull: 0.97, bear: 1.05 },
    sth:       { w: 0 },
    mayer:     { w: 0,  bull: 0.8, bear: 2.4 },
  },
};

const last = (s) => (s && s.length ? s[s.length - 1][1] : null);
const sma = (arr, n) => arr.length >= n ? arr.slice(-n).reduce((a, b) => a + b, 0) / n : null;
// Valeur d'une série [[date, v]] environ `days` jours avant le dernier point
function ago(series, days) {
  if (!series || series.length < 2) return null;
  const t = new Date(series[series.length - 1][0]).getTime() - days * 864e5;
  let best = null;
  for (const [d, v] of series) { if (new Date(d).getTime() <= t) best = v; else break; }
  return best;
}
const n = (x) => String(x).replace('.', ',');
const pct = (a, b) => (a != null && b ? (a / b - 1) * 100 : null);
const sign = (x) => (x > 0 ? '+' : '');
const fmt = (x, d = 1) => x == null || Number.isNaN(x) ? '–' : Number(x).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
// Signal gradué entre -1 et +1 : +1 au seuil favorable (bull), 0 au niveau normal (mid), -1 au seuil défavorable (bear).
// Utilisé par les indicateurs d'opportunité : un MVRV de 1,1 est presque aussi favorable qu'un MVRV de 0,9,
// au lieu de basculer brutalement de 0 à +1 au passage du seuil.
export function grade(v, bull, bear, mid = (bull + bear) / 2) {
  const r = bull < bear
    ? (v <= bull ? 1 : v >= bear ? -1 : v <= mid ? (mid - v) / (mid - bull) : -(v - mid) / (bear - mid))
    : (v >= bull ? 1 : v <= bear ? -1 : v >= mid ? (v - mid) / (bull - mid) : -(mid - v) / (mid - bear));
  return Math.round(r * 100) / 100;
}
// Creux habituels du prix dans les 30 jours (médian, 1 fois sur 4, 1 fois sur 10), selon la volatilité du moment.
// Mesurés sur 2014-2026 par scripts/recherche.mjs (16/12/2026), par tiers de volatilité.
export const dipsFor = (v) => (v == null ? [5, 10, 15] : v < 45 ? [4, 11, 22] : v < 70 ? [8, 16, 25] : [8, 18, 27]);
// Volatilité 30 j annualisée, en %
function vol30(d) {
  const c = (d.price?.closes || []).map((x) => x[1]).slice(-31);
  if (c.length < 31) return null;
  const r = c.slice(1).map((v, i) => Math.log(v / c[i]));
  return Math.sqrt(r.reduce((a, x) => a + x * x, 0) / r.length) * Math.sqrt(365) * 100;
}
const strength = (s) => (Math.abs(s) >= 0.95 ? 'pleinement' : Math.abs(s) >= 0.5 ? 'nettement' : Math.abs(s) >= 0.15 ? 'un peu' : null);

export const money = (m) => `${sign(m)}${fmt(m, 0)} M$`;

// Moyenne du funding (en % par 8 h) des plateformes disponibles, pondérée par l'open interest
export function blendFunding(f) {
  const src = Object.entries(f || {}).filter(([, v]) => v && v.avg7d != null);
  if (!src.length) return null;
  const wsum = src.reduce((a, [, v]) => a + (v.oiUsd || 1), 0);
  return { avg7d: src.reduce((a, [, v]) => a + v.avg7d * (v.oiUsd || 1), 0) / wsum, names: src.map(([k]) => k) };
}

// Chaque fonction renvoie { s: -1|0|1, v: texte valeur, why: règle appliquée } ou null si donnée absente
const RULES = {
  ma: { block: 'trend', name: 'Prix vs moyennes 50/200 j', about: 'Compare le prix à sa moyenne des 50 derniers jours (MM50, court terme) et des 200 derniers jours (MM200, long terme).', f(d) {
    const c = (d.price?.closes || []).map((x) => x[1]);
    const p = d.price?.last ?? c[c.length - 1], m50 = sma(c, 50), m200 = sma(c, 200);
    if (p == null || m200 == null) return null;
    const s = p > m200 && m50 > m200 ? 1 : p < m200 && m50 < m200 ? -1 : 0;
    const why = s === 1 ? 'Le prix et la MM50 sont au-dessus de la MM200 : la tendance de fond monte (haussier).'
      : s === -1 ? 'Le prix et la MM50 sont sous la MM200 : la tendance de fond baisse (baissier).'
      : 'Signaux mélangés entre le prix, la MM50 et la MM200 : pas de tendance claire (neutre).';
    return { s, v: `${fmt(p, 0)} $`, why: `MM50 ${fmt(m50, 0)} $, MM200 ${fmt(m200, 0)} $. ${why}`, extra: { m50, m200 } };
  } },
  momentum: { block: 'trend', name: 'Variation du prix (90 j)', about: 'Évolution du prix sur 3 mois : mesure la force et le sens du mouvement récent.', f(d, c) {
    const s = d.price?.closes; const dd = pct(last(s), ago(s, 90));
    if (dd == null) return null;
    const sig = dd > c.move ? 1 : dd < -c.move ? -1 : 0;
    return { s: sig, v: `${sign(dd)}${fmt(dd)} %`, why: `${sig === 1 ? 'Le prix a nettement monté' : sig === -1 ? 'Le prix a nettement baissé' : 'Le prix a peu bougé'} en 3 mois. Règle : plus de ${n(c.move)} % de hausse = haussier, plus de ${n(c.move)} % de baisse = baissier, entre les deux = neutre.` };
  } },
  slope: { block: 'trend', name: 'Pente de la MM200 (30 j)', about: "La moyenne des 200 derniers jours monte-t-elle ou baisse-t-elle ? C'est le sens de la tendance de fond, plus stable que le prix seul.", f(d, c) {
    const cl = (d.price?.closes || []).map((x) => x[1]); const a = sma(cl, 200), b = sma(cl.slice(0, -30), 200);
    if (a == null || b == null) return null;
    const dd = (a / b - 1) * 100;
    const sig = dd > c.move ? 1 : dd < -c.move ? -1 : 0;
    return { s: sig, v: `${sign(dd)}${fmt(dd)} %`, why: `La MM200 est passée de ${fmt(b, 0)} $ à ${fmt(a, 0)} $ en 30 jours. ${sig === 1 ? 'Elle monte : tendance de fond haussière.' : sig === -1 ? 'Elle baisse : tendance de fond baissière.' : 'Elle est presque plate : pas de tendance de fond nette (neutre).'} Règle : plus de ${n(c.move)} % en 30 jours.` };
  } },
  etf: { block: 'trend', name: 'Flux ETF spot (5 jours)', about: 'Argent qui entre ou sort des ETF bitcoin américains : la demande des investisseurs institutionnels.', f(d, c) {
    const days = d.etf?.days || [];
    if (days.length < 3) return null;
    const sum = days.slice(-5).reduce((a, x) => a + x[1], 0);
    const big = days.slice(-5).filter((x) => x[1] > c.alertDay);
    const sig = sum > c.bull ? 1 : sum < c.bear ? -1 : 0;
    return { s: sig, v: money(sum),
      why: `Total des 5 derniers jours de bourse : ${sum >= 0 ? 'il est entré' : 'il est sorti'} ${fmt(Math.abs(sum), 0)} M$. ${sig === 1 ? 'Forte demande (haussier).' : sig === -1 ? 'Les investisseurs se retirent (baissier).' : 'Flux trop faibles pour donner un signal (neutre).'} Règle : plus de ${money(c.bull)} = haussier, moins de ${money(c.bear)} = baissier.`,
      alert: big.length ? `Gros inflow : ${big.map((x) => `${money(x[1])} le ${x[0]}`).join(', ')}` : null };
  } },
  funding: { block: 'value', name: 'Funding (moyenne 7 j)', about: "Frais que se paient acheteurs et vendeurs de contrats à levier. Positif : ceux qui parient à la hausse paient, la foule est optimiste. Négatif : ceux qui parient à la baisse paient, la foule est pessimiste.", f(d, c) {
    const b = blendFunding(d.funding);
    if (!b) return null;
    const s = grade(b.avg7d, c.bull, c.bear, c.mid);
    const st = strength(s);
    const read = b.avg7d < c.bull ? 'Négatif : les paris à la baisse dominent, souvent proche d\'un point bas'
      : b.avg7d <= c.mid ? 'Sous le niveau normal : peu de paris à la hausse avec levier'
      : 'Au-dessus du niveau normal : beaucoup de paris à la hausse avec levier, risque de purge';
    return { s, v: `${fmt(b.avg7d, 4)} % / 8 h`,
      why: `${read}${st ? ` (${st === 'pleinement' ? 'pleinement' : st} ${s > 0 ? 'favorable' : 'défavorable'})` : ' (neutre)'}. Repères : ${n(c.mid)} % = normal, 0 % ou moins = favorable, ${n(c.bear)} % ou plus = défavorable. Sources : ${b.names.join(', ')}.` };
  } },
  oi: { block: 'context', name: 'Open interest (7 j)', about: "Nombre total de paris (contrats à terme, souvent avec levier) encore ouverts sur le bitcoin. Il dit si de l'argent neuf arrive sur les produits à levier ou s'il en sort.", f(d, c) {
    const s = d.oi?.series, closes = d.price?.closes;
    if (!s || s.length < 8 || !closes) return null;
    const dOi = pct(last(s), ago(s, 7)), dP = pct(last(closes), ago(closes, 7));
    if (dOi == null || dP == null) return null;
    const sig = dOi > c.move ? (dP > 0 ? 1 : -1) : 0;
    const now = `Sur 7 jours : contrats ${dOi >= 0 ? '+' : ''}${fmt(dOi)} %, prix ${sign(dP)}${fmt(dP)} %.`;
    const read = sig === 1 ? 'Des paris s\'ouvrent et le prix monte : de l\'argent neuf pousse le prix à la hausse (haussier).'
      : sig === -1 ? 'Des paris s\'ouvrent alors que le prix baisse : les vendeurs à découvert renforcent la pression (baissier).'
      : dOi < -c.move ? 'Des paris se ferment : le levier se purge (liquidations ou prises de profit). Le marché se « nettoie », ce n\'est ni haussier ni baissier (neutre).'
      : 'Le nombre de paris bouge peu : pas de signal (neutre).';
    return { s: sig, v: `${sign(dOi)}${fmt(dOi)} %`, why: `${now} ${read}` };
  } },
  dominance: { block: 'trend', name: 'Dominance BTC (30 j)', about: "Part du bitcoin dans la valeur totale des cryptos : monte quand l'argent se concentre sur BTC.", f(d, c) {
    const s = d.dominance?.series, closes = d.price?.closes;
    if (!s || !s.length) return null;
    const v = last(s), old = ago(s, 30) ?? (s.length >= 8 ? s[0][1] : null);
    if (old == null) return { s: 0, building: true, v: `${fmt(v)} %`, why: `Historique en construction (${s.length} jours relevés sur 30 nécessaires) : ne compte pas dans le score en attendant.` };
    const dd = v - old, dP = pct(last(closes), ago(closes, 30));
    return { s: dd > c.move && dP > 0 ? 1 : 0, v: `${fmt(v)} %`, why: `${sign(dd)}${fmt(dd)} pt sur la période. Contexte plutôt que signal : haussier si dominance et prix montent ensemble` };
  } },
  mvrv: { block: 'value', name: 'MVRV', about: "Prix actuel divisé par le prix moyen auquel les bitcoins existants ont été achetés. Sous 1, le détenteur moyen est en perte : historiquement une zone d'achat.", f(d, c) {
    const v = d.mvrv?.value; if (v == null) return null;
    const s = grade(v, c.bull, c.bear, c.mid);
    const read = v < c.bull ? 'Prix sous le coût moyen des détenteurs : zone basse historique'
      : v < c.mid ? 'Prix assez proche du coût moyen des détenteurs : plutôt bon marché'
      : v < c.bear ? 'Prix nettement au-dessus du coût moyen : plutôt cher' : 'Prix très au-dessus du coût moyen : surchauffe';
    return { s, v: fmt(v, 2), why: `${read}. Repères : ${n(c.bull)} ou moins = très favorable, ${n(c.mid)} = normal, ${n(c.bear)} ou plus = très défavorable (l'effet est progressif entre les deux).` };
  } },
  fng: { block: 'value', name: 'Fear & Greed', about: 'Indice de sentiment de 0 (peur extrême) à 100 (avidité extrême), calculé sur volatilité, volumes et réseaux sociaux.', f(d, c) {
    const v = d.fng?.value; if (v == null) return null;
    let s = grade(v, c.bull, c.bear, c.mid); // la peur (valeur basse) est favorable
    if (c.bear > 100) s = Math.max(0, s);
    const read = v < c.bull ? 'Peur extrême : historiquement suivie d\'un rebond dans le mois' : v < c.mid ? 'Peur : la foule hésite, plutôt favorable pour acheter' : 'Optimisme : pas de signal d\'achat';
    return { s, v: `${v} (${d.fng.label || ''})`, why: `${read}. Repères : sous ${n(c.bull)} = très favorable, ${n(c.mid)} = neutre${c.bear > 100 ? ". L'avidité n'est pas un signal de vente fiable (test sur le passé), elle compte donc pour neutre" : `, au-dessus de ${n(c.bear)} = euphorie`}.` };
  } },
  dollar: { block: 'macro', name: 'Dollar (indice large Fed)', about: 'Force du dollar face aux grandes devises : un dollar faible favorise en général les actifs risqués comme le bitcoin.', f(d) {
    const s = (d.dollar?.series || []).map((x) => x[1]); const m = sma(s, 50);
    if (m == null) return null; const v = s[s.length - 1];
    return { s: v < m ? 1 : -1, v: fmt(v, 2), why: `Moyenne 50 j : ${fmt(m, 2)}. ${v < m ? 'Le dollar est sous sa moyenne, il faiblit : favorable au bitcoin (haussier).' : 'Le dollar est au-dessus de sa moyenne, il se renforce : défavorable au bitcoin (baissier).'}` };
  } },
  us10y: { block: 'macro', name: 'Taux US 10 ans (30 j)', about: "Taux d'intérêt des obligations américaines à 10 ans. Ce qui compte ici, c'est le sens : des taux qui baissent rendent les placements « sans risque » moins intéressants, l'argent va plus volontiers vers les actifs risqués comme le bitcoin.", f(d, c) {
    const s = d.us10y?.series; const v = last(s), o = ago(s, 30);
    if (v == null || o == null) return null; const dd = v - o;
    const sig = dd < -c.bull ? 1 : dd > c.bear ? -1 : 0;
    const high = v >= 4, low = v <= 3;
    const lvl = high ? 'Niveau élevé (au-dessus de 4 %) : un frein de fond pour les actifs risqués.' : low ? 'Niveau bas (sous 3 %) : un soutien de fond pour les actifs risqués.' : 'Niveau moyen (entre 3 et 4 %).';
    const dir = sig === 1 ? 'les taux baissent, ce qui soulage le marché (haussier)'
      : sig === -1 ? 'les taux montent nettement, ce qui pèse sur le marché (baissier)' : 'les taux bougent peu (neutre)';
    const but = (high && sig === 1) || (low && sig === -1) ? 'Mais le signal juge la direction, pas le niveau' : 'Le signal juge la direction, pas le niveau';
    return { s: sig, v: `${fmt(v, 2)} %`, why: `${lvl} ${but} : ${sign(dd)}${fmt(dd, 2)} pt en 30 jours, ${dir}. Règle : baisse de plus de ${n(c.bull)} pt = haussier, hausse de plus de ${n(c.bear)} pt = baissier.` };
  } },
  stables: { block: 'macro', name: 'Offre de stablecoins (30 j)', about: 'Total des stablecoins (dollars numériques) en circulation : de la liquidité prête à acheter des cryptos.', f(d, c) {
    const s = d.stables?.series; const dd = pct(last(s), ago(s, 30));
    if (dd == null) return null;
    const sig = dd > c.move ? 1 : dd < -c.move ? -1 : 0;
    return { s: sig, v: `${fmt(last(s) / 1e9, 0)} Md$`, why: `${sign(dd)}${fmt(dd)} % en 30 jours. ${sig === 1 ? 'De la liquidité arrive sur le marché crypto (haussier).' : sig === -1 ? 'De la liquidité quitte le marché crypto (baissier).' : 'Stable : pas de signal (neutre).'} Règle : variation de plus de ±${n(c.move)} %.` };
  } },
  m2: { block: 'macro', name: 'Masse monétaire M2 US (3 mois)', about: "Quantité d'argent en circulation aux États-Unis : sa hausse accompagne souvent celle des actifs risqués.", f(d) {
    const s = d.m2?.series; const dd = pct(last(s), ago(s, 89));
    if (dd == null) return null;
    return { s: dd > 0 ? 1 : dd < 0 ? -1 : 0, v: `${sign(dd)}${fmt(dd)} %`, why: `Variation sur 3 mois, dernier chiffre publié : ${s[s.length - 1][0]}. ${dd > 0 ? "La quantité d'argent augmente (haussier)." : dd < 0 ? "La quantité d'argent diminue (baissier)." : 'Inchangée (neutre).'}` };
  } },
  fedrate: { block: 'macro', name: 'Taux directeur Fed (6 mois)', about: "Taux auquel la Fed prête aux banques : plus il est bas, moins l'argent coûte cher et plus il va vers les actifs risqués.", f(d) {
    const s = d.fedrate?.series; if (!s?.length) return null;
    const [, hi, lo] = s[s.length - 1], o = ago(s, 182) ?? s[0][1], dd = hi - o;
    return { s: dd < 0 ? 1 : dd > 0 ? -1 : 0, v: `${fmt(lo, 2)} – ${fmt(hi, 2)} %`, why: `${dd ? `${sign(dd)}${fmt(dd, 2)} pt sur 6 mois` : 'Inchangé sur 6 mois'}. Baisse = argent moins cher (favorable), hausse = resserrement (défavorable)` };
  } },
  fedbs: { block: 'macro', name: 'Bilan de la Fed (3 mois)', about: "Total des actifs de la Fed : il gonfle quand elle crée de la monnaie (QE), il dégonfle quand elle en retire (QT).", f(d, c) {
    const s = d.fedbs?.balance; const dd = pct(last(s), ago(s, 91));
    if (dd == null) return null;
    return { s: dd > c.move ? 1 : dd < -c.move ? -1 : 0, v: `${fmt(last(s) / 1000, 2)} T$`, why: `${sign(dd)}${fmt(dd)} % sur 3 mois. Hausse de plus de ${n(c.move)} % = expansion, baisse de plus de ${n(c.move)} % = contraction` };
  } },
  netliq: { block: 'macro', name: 'Liquidité nette Fed (3 mois)', about: 'Bilan de la Fed moins le compte du Trésor et le reverse repo : l\'argent réellement disponible dans le système financier.', f(d, c) {
    const s = d.fedbs?.net; const dd = pct(last(s), ago(s, 91));
    if (dd == null) return null;
    return { s: dd > c.move ? 1 : dd < -c.move ? -1 : 0, v: `${fmt(last(s) / 1000, 2)} T$`, why: `${sign(dd)}${fmt(dd)} % sur 3 mois (au ${s[s.length - 1][0]}). Au-delà de ±${n(c.move)} % = liquidité qui arrive ou qui se retire` };
  } },
  longshort: { block: 'context', name: 'Ratio long/short comptes (OKX)', about: "Part des comptes acheteurs face aux vendeurs sur OKX : un excès d'un côté annonce souvent l'inverse.", f(d, c) {
    const v = last(d.longshort?.series); if (v == null) return null;
    return { s: v < c.bull ? 1 : v > c.bear ? -1 : 0, v: fmt(v, 2), why: `Contrarien : au-dessus de ${n(c.bear)} la foule est trop longue` };
  } },
  premium: { block: 'context', name: 'Prime Coinbase', about: 'Écart de prix entre Coinbase (acheteurs américains) et OKX : positif quand les Américains achètent.', f(d, c) {
    const v = d.premium?.pct; if (v == null) return null;
    return { s: v > c.move ? 1 : v < -c.move ? -1 : 0, v: `${sign(v)}${fmt(v, 3)} %`, why: 'Coinbase BTC-USD vs OKX BTC-USDT : demande américaine' };
  } },
  vol: { block: 'context', name: 'Volatilité 30 j', about: "Amplitude des variations du prix sur un mois (calculée sur les prix Kraken, annualisée). Elle dit jusqu'où le prix peut descendre en quelques semaines : utile pour espacer les ordres limites.", f(d) {
    const v = vol30(d); if (v == null) return null;
    const dp = dipsFor(v);
    return { s: 0, v: `${fmt(v, 0)} %`, why: `${v < 45 ? 'Marché calme' : v < 70 ? 'Volatilité normale pour le bitcoin' : 'Marché agité'}. Depuis 2014, à ce niveau, le prix est descendu dans les 30 jours suivants d'environ ${dp[0]} % une fois sur deux, ${dp[1]} % une fois sur quatre et ${dp[2]} % une fois sur dix. Les paliers fixes des ordres limites suivent ces creux. Contexte, sans signal.` };
  } },
  halving: { block: 'context', name: 'Position dans le cycle des halvings', about: "Le halving divise par deux les bitcoins créés chaque jour, environ tous les 4 ans. Aux trois derniers cycles, le bas est arrivé environ 12 mois après le sommet, et 2 ans et demi après le halving.", f(d) {
    const t = d.price?.closes?.length ? Date.parse(d.price.closes.at(-1)[0]) : Date.now();
    const h = HALVINGS.filter((x) => x <= t).at(-1), nx = HALVINGS.find((x) => x > t);
    if (!h) return null;
    const since = Math.round((t - h) / 864e5), to = nx ? Math.round((nx - t) / 864e5) : null;
    return { s: 0, v: `${fmt(since, 0)} j`, why: `${fmt(since, 0)} jours depuis le dernier halving (${new Date(h).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })})${to ? `, prochain dans environ ${fmt(to / 30.4, 0)} mois` : ''}. Aux cycles passés, le bas est arrivé entre 780 et 910 jours après le halving (janvier 2015, décembre 2018, novembre 2022). Contexte seulement : 3 cycles, c'est trop peu pour une règle.` };
  } },
  nupl: { block: 'cycle', name: 'NUPL', about: "Gain ou perte latent de l'ensemble des détenteurs, en part de la valeur totale. Se déduit du MVRV (NUPL = 1 − 1/MVRV).", f(d, c) {
    const v = d.bgeo?.nupl; if (v == null) return null;
    return { s: v < c.bull ? 1 : v > c.bear ? -1 : 0, v: fmt(v, 2), why: `${v < c.bull ? 'Négatif : les détenteurs sont en perte en moyenne, phase de capitulation.' : v > c.bear ? 'Euphorie : les détenteurs sont en très gros gain.' : 'Entre capitulation et euphorie.'} Repères : sous ${n(c.bull)} capitulation, au-dessus de ${n(c.bear)} euphorie.` };
  } },
  mvrvz: { block: 'cycle', name: 'MVRV Z-score', about: "Le MVRV ramené à son historique : repère les extrêmes de cycle. Même information que le MVRV, autre échelle.", f(d, c) {
    const v = d.bgeo?.mvrvz; if (v == null) return null;
    return { s: v < c.bull ? 1 : v > c.bear ? -1 : 0, v: fmt(v, 2), why: `${v < c.bull ? 'Sous 0 : zone des bas de cycle.' : v > c.bear ? 'Zone des sommets de cycle.' : 'Ni bas ni sommet de cycle.'} Repères : sous ${n(c.bull)} bas, au-dessus de ${n(c.bear)} sommet.` };
  } },
  sopr: { block: 'cycle', name: 'SOPR', about: "Les bitcoins vendus ce jour-là l'ont-ils été avec un gain (au-dessus de 1) ou une perte (sous 1) ? Une longue période sous 1 = les vendeurs capitulent.", f(d, c) {
    const v = d.bgeo?.sopr; if (v == null) return null;
    return { s: v < c.bull ? 1 : v > c.bear ? -1 : 0, v: fmt(v, 3), why: `${v < 1 ? `Sous 1 : en moyenne, ceux qui vendent le font à perte (${fmt((1 - v) * 100, 1)} %). C'est ce qu'on voit pendant les capitulations.` : 'Au-dessus de 1 : les vendeurs prennent des bénéfices.'} Repères : sous ${n(c.bull)} capitulation, au-dessus de ${n(c.bear)} prises de bénéfices fortes.` };
  } },
  sth: { block: 'cycle', name: 'Prix réalisé court terme (STH)', about: "Prix d'achat moyen des bitcoins qui ont bougé ces 155 derniers jours : le coût des acheteurs récents. Quand le prix repasse au-dessus, la reprise est souvent confirmée.", f(d) {
    const v = d.bgeo?.sth, p = d.price?.last; if (!v || !p) return null;
    const g = (p / v - 1) * 100;
    return { s: g > 0 ? 1 : -1, v: `${fmt(v, 0)} $`, why: `Le prix est ${fmt(Math.abs(g), 0)} % ${g >= 0 ? 'au-dessus' : 'en dessous'}. ${g >= 0 ? 'Les acheteurs récents sont en gain : ce niveau sert de support.' : 'Les acheteurs récents sont en perte : ce niveau est une résistance. Le repasser à la hausse est un signe classique de fin de bear.'}` };
  } },
  mayer: { block: 'cycle', name: 'Mayer multiple', about: "Prix divisé par sa moyenne des 200 derniers jours. Sous 0,8 le bitcoin est rarement resté longtemps ; au-dessus de 2,4 il était en surchauffe.", f(d, c) {
    const cl = (d.price?.closes || []).map((x) => x[1]); const m = sma(cl, 200), p = d.price?.last ?? cl.at(-1);
    if (!m || !p) return null; const v = p / m;
    return { s: grade(v, c.bull, c.bear, 1.2), v: fmt(v, 2), why: `${v < c.bull ? 'Prix très loin sous sa moyenne 200 j : zone basse historique.' : v < 1 ? 'Prix sous sa moyenne 200 j : plutôt bon marché.' : v < c.bear ? 'Prix au-dessus de sa moyenne 200 j.' : 'Surchauffe.'} Repères : sous ${n(c.bull)} très bas, au-dessus de ${n(c.bear)} surchauffe.` };
  } },
};

// Régime de liquidité macro : direction du taux Fed, du bilan, de la liquidité nette et de M2
export const LIQ_IDS = ['fedrate', 'fedbs', 'netliq', 'm2'];
export function liquidityRegime(data, cfg = DEFAULTS) {
  const rows = LIQ_IDS.map((id) => {
    const c = { ...DEFAULTS.ind[id], ...(cfg.ind?.[id] || {}) };
    let out = null;
    try { out = RULES[id].f(data, c); } catch (e) { out = null; }
    return { id, name: RULES[id].name, about: RULES[id].about, w: Number(c.w) || 0, ...(out || { s: null, v: 'indisponible', why: 'Source sans réponse lors de la dernière mise à jour' }) };
  });
  const ok = rows.filter((r) => r.s != null), sum = ok.reduce((a, r) => a + r.s, 0);
  const label = ok.length < 2 ? 'Indisponible' : sum >= 2 ? 'Expansion' : sum <= -2 ? 'Contraction' : 'Mixte';
  return { rows, sum, n: ok.length, label, s: label === 'Expansion' ? 1 : label === 'Contraction' ? -1 : label === 'Mixte' ? 0 : null };
}

// ---------- Planchers historiques ----------
// Repères touchés à chaque bas de cycle : prix réalisé, coût de production des mineurs, Puell Multiple, Hash Ribbons.
// Affichés seulement : poids 0 dans les deux jauges.
const dfrLong = (dt) => new Date(dt + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const k$ = (v) => `${fmt(v / 1000, 1)} k$`;
const plural = (x, w) => `${fmt(x, 0)} ${w}${x > 1 ? 's' : ''}`;
const duree = (days) => (days < 60 ? plural(days, 'jour') : `${fmt(days / 30.4, 0)} mois`);
export function floorsReading(d) {
  const p = d.price?.last ?? d.floors?.series?.at(-1)?.[1];
  const rows = [];
  // 1. Prix réalisé
  const fs = d.floors?.series || [];
  const rp = fs.at(-1)?.[2];
  if (rp && p) {
    const gap = (p / rp - 1) * 100;
    const ep = d.floors.episodes || [];
    const cur = ep.find((e) => e.ongoing && gap < 0);
    // Grands bas de cycle depuis 2013 (2015, 2018-19, 2022) : passages d'au moins 2 mois ; 2011-2012 = marché trop petit
    const past = ep.filter((e) => !e.ongoing && e.days >= 60 && e.start >= '2013');
    const lows = past.map((e) => -e.lowPct), lens = past.map((e) => e.days);
    const hist = past.length ? `Lors des ${past.length} grands bas de cycle depuis 2013 (${past.map((e) => e.lowDate.slice(0, 4)).join(', ')}), BTC est resté sous ce prix de ${duree(Math.min(...lens))} à ${duree(Math.max(...lens))}, et il est descendu entre ${fmt(Math.min(...lows), 0)} et ${fmt(Math.max(...lows), 0)} % en dessous au plus bas.` : '';
    const now = gap < 0
      ? `BTC (${k$(p)}) est ${fmt(-gap, 1)} % sous le prix réalisé (${k$(rp)}) : le détenteur moyen est en perte.${cur ? ` C'est le cas depuis le ${dfrLong(cur.start)} (${duree(cur.days)}), au plus bas ${fmt(-cur.lowPct, 0)} % dessous le ${dfrLong(cur.lowDate)}.` : ''} ${hist} Ce n'est donc pas un plancher exact, mais une zone où acheter en DCA a toujours bien payé à long terme.`
      : gap < 15
        ? `BTC (${k$(p)}) n'est que ${fmt(gap, 1)} % au-dessus du prix réalisé (${k$(rp)}) : il s'approche de la zone des bas de cycle. ${hist}`
        : `BTC (${k$(p)}) est ${fmt(gap, 0)} % au-dessus du prix réalisé (${k$(rp)}) : loin du plancher, le détenteur moyen est en gain. ${hist}`;
    rows.push({ id: 'realized', name: 'Prix réalisé', touched: gap < 0, s: gap < 0 ? 1 : gap < 15 ? 0.3 : 0,
      chip: gap < 0 ? 'Sous le plancher' : gap < 15 ? 'Proche' : 'Au-dessus', v: `${fmt(rp, 0)} $`, sub: `prix ${gap >= 0 ? '+' : ''}${fmt(gap, 1)} %`,
      about: "Prix moyen auquel chaque bitcoin a bougé pour la dernière fois : le prix de revient moyen du marché (prix ÷ MVRV).", why: now, gap });
  } else rows.push({ id: 'realized', name: 'Prix réalisé', s: null, chip: 'Sans donnée', v: 'indisponible', about: '', why: 'Coin Metrics sans réponse lors de la dernière mise à jour.' });
  // 2. Coût de production des mineurs
  const ms = d.miners?.series || [], a = d.miners?.assumptions;
  const elec = ms.at(-1)?.[3];
  if (elec && p && a) {
    const full = elec / a.elecShare, ge = (p / elec - 1) * 100, gf = (p / full - 1) * 100;
    const best = ms.at(-1)?.[5];
    const hard = best ? (p < best
      ? ` Il est même sous le coût des mineurs les plus efficaces (${k$(best)}) : situation extrême, rarement vue.`
      : ` Les mineurs les plus efficaces produisent encore vers ${k$(best)} (${fmt((1 - best / p) * 100, 0)} % sous le prix actuel) : c'est le plancher « dur », sous lequel presque plus personne ne gagne d'argent.`) : '';
    const st = p < elec ? 2 : p < full ? 1 : 0;
    const now = st === 2
      ? `BTC (${k$(p)}) est sous le seul coût de l'électricité (${k$(elec)}) : beaucoup de mineurs perdent de l'argent sur chaque bitcoin. Les plus fragiles vendent leurs réserves ou éteignent leurs machines. C'est la « capitulation des mineurs », typique des bas de cycle (2015, 2018, 2022).`
      : st === 1
        ? `BTC (${k$(p)}) couvre l'électricité (${k$(elec)}) mais pas le coût complet estimé (${k$(full)}) : les mineurs ne gagnent plus d'argent, la pression se renforce sur les moins efficaces.`
        : `BTC (${k$(p)}) est ${fmt(gf, 0)} % au-dessus du coût complet estimé (${k$(full)}) : les mineurs sont rentables, pas de capitulation en vue.`;
    rows.push({ id: 'cost', name: 'Coût de production des mineurs', touched: st >= 1, s: st === 2 ? 1 : st === 1 ? 0.5 : 0,
      chip: st === 2 ? 'Sous le coût' : st === 1 ? 'Mineurs à perte' : 'Mineurs rentables', v: `${fmt(elec, 0)} $`, sub: `mineur moyen, électricité · complet ≈ ${fmt(full, 0)} $${best ? ` · plus efficaces ≈ ${fmt(best, 0)} $` : ''}`,
      about: `Estimation : hashrate du réseau × ${fmt(a.eff, 0)} J/TH (efficacité moyenne du parc) × ${fmt(a.kwh, 2)} $/kWh, divisé par les BTC minés chaque jour. Coût complet : électricité ≈ ${fmt(a.elecShare * 100, 0)} % du total.`,
      why: now + hard, gap: ge, elec, full, best });
  } else rows.push({ id: 'cost', name: 'Coût de production des mineurs', s: null, chip: 'Sans donnée', v: 'indisponible', about: '', why: 'Hashrate indisponible lors de la dernière mise à jour.' });
  // 3. Puell Multiple
  const pv = d.puell?.value ?? d.bgeo?.puell;
  if (pv != null) {
    const st = pv < 0.5 ? 2 : pv < 0.8 ? 1 : pv > 4 ? -1 : 0;
    const now = st === 2 ? `À ${fmt(pv, 2)}, les mineurs gagnent moitié moins que leur moyenne de l'année : zone de bottom historique (2015, 2018, 2020, 2022).`
      : st === 1 ? `À ${fmt(pv, 2)}, les revenus des mineurs sont nettement sous leur moyenne de l'année : on se rapproche de la zone de bottom (sous 0,5).`
      : st === -1 ? `À ${fmt(pv, 2)}, les mineurs gagnent 4 fois leur moyenne : zone de sommet historique.`
      : `À ${fmt(pv, 2)}, les revenus des mineurs sont dans la normale : pas de signal.`;
    rows.push({ id: 'puell', name: 'Puell Multiple', touched: st === 2, s: st === 2 ? 1 : st === 1 ? 0.5 : st === -1 ? -1 : 0,
      chip: st === 2 ? 'Zone de bottom' : st === 1 ? 'Proche' : st === -1 ? 'Surchauffe' : 'Normal', v: fmt(pv, 2), sub: `source ${d.puell?.source || 'BGeometrics'}`,
      about: 'Revenus quotidiens des mineurs (en $) divisés par leur moyenne sur un an. Sous 0,5 : bas de cycle ; au-dessus de 4 : sommet.', why: now });
  } else rows.push({ id: 'puell', name: 'Puell Multiple', s: null, chip: 'Sans donnée', v: 'indisponible', about: '', why: 'Source sans réponse lors de la dernière mise à jour.' });
  // 4. Hash Ribbons : moyenne 30 j du hashrate contre moyenne 60 j
  if (ms.length > 2) {
    const [, m30, m60] = ms.at(-1);
    let cross = null;
    for (let i = 1; i < ms.length; i++) if (Math.sign(ms[i][1] - ms[i][2]) !== Math.sign(ms[i - 1][1] - ms[i - 1][2])) cross = { dt: ms[i][0], up: ms[i][1] > ms[i][2] };
    const capit = m30 < m60;
    const since = cross ? Math.round((Date.parse(ms.at(-1)[0]) - Date.parse(cross.dt)) / 864e5) : null;
    const buy = !capit && cross?.up && since <= 45;
    const now = capit
      ? `Capitulation des mineurs en cours depuis le ${cross ? dfrLong(cross.dt) : '–'} : la puissance de calcul baisse (moyenne 30 j sous la 60 j), des machines s'éteignent. Le signal d'achat classique arrive quand la moyenne 30 j repasse au-dessus : la page et Telegram te le diront.`
      : buy ? `Fin de capitulation le ${dfrLong(cross.dt)} : la moyenne 30 j est repassée au-dessus de la 60 j. Historiquement l'un des meilleurs moments pour acheter (fin 2018, fin 2022).`
      : `Pas de capitulation : le hashrate progresse normalement (moyenne 30 j au-dessus de la 60 j${cross ? ` depuis le ${dfrLong(cross.dt)}` : ''}).`;
    rows.push({ id: 'ribbons', name: 'Hash Ribbons', touched: capit || buy, s: buy ? 1 : capit ? 0.5 : 0,
      chip: buy ? "Signal d'achat" : capit ? 'Capitulation' : 'Normal', v: `${fmt(m30, 0)} EH/s`, sub: `MM30 vs MM60 ${fmt(m60, 0)} EH/s (${m30 >= m60 ? '+' : ''}${fmt((m30 / m60 - 1) * 100, 1)} %)`,
      about: 'Compare la puissance de calcul des mineurs sur 30 et 60 jours : quand la 30 j passe dessous, des mineurs abandonnent ; quand elle repasse au-dessus, la capitulation est finie.',
      why: now, capit, buy, cross });
  } else rows.push({ id: 'ribbons', name: 'Hash Ribbons', s: null, chip: 'Sans donnée', v: 'indisponible', about: '', why: 'Hashrate indisponible lors de la dernière mise à jour.' });
  // 5. MM 200 semaines : moyenne des 1 400 derniers jours, approchée ou cassée à chaque bas de cycle
  const wv = d.wma200?.value;
  if (wv && p) {
    const g = (p / wv - 1) * 100, st = g < 0 ? 2 : g < 10 ? 1 : 0;
    const now = st === 2
      ? `BTC (${k$(p)}) est ${fmt(-g, 0)} % sous sa moyenne des 200 dernières semaines (${k$(wv)}). C'est rare : en 2015, mars 2020 et 2022 le prix y est passé dessous quelques semaines à quelques mois, et ces périodes ont été d'excellents points d'entrée à long terme.`
      : st === 1 ? `BTC (${k$(p)}) n'est que ${fmt(g, 0)} % au-dessus de sa moyenne des 200 dernières semaines (${k$(wv)}) : il s'approche du plancher qui a tenu, ou presque, à chaque bas de cycle.`
      : `BTC (${k$(p)}) est ${fmt(g, 0)} % au-dessus de sa moyenne des 200 dernières semaines (${k$(wv)}) : loin de ce plancher de long terme.`;
    rows.push({ id: 'wma', name: 'MM 200 semaines', touched: st === 2, s: st === 2 ? 1 : st === 1 ? 0.5 : 0,
      chip: st === 2 ? 'Sous le plancher' : st === 1 ? 'Proche' : 'Au-dessus', v: `${fmt(wv, 0)} $`, sub: `prix ${g >= 0 ? '+' : ''}${fmt(g, 1)} %`,
      about: 'Moyenne du prix sur les 200 dernières semaines (environ 4 ans, soit un cycle complet). Calculée sur les prix Coin Metrics depuis 2010.', why: now, gap: g });
  } else rows.push({ id: 'wma', name: 'MM 200 semaines', s: null, chip: 'Sans donnée', v: 'indisponible', about: '', why: 'Historique de prix Coin Metrics indisponible lors de la dernière mise à jour.' });
  const ok = rows.filter((r) => r.s != null), n = ok.filter((r) => r.touched).length;
  const label = ok.length < 2 ? 'Indisponible' : n >= 2 ? 'Zone de plancher' : n === 1 ? "Proche d'un plancher" : 'Loin des planchers';
  return { rows, n, of: ok.length, label, s: label === 'Zone de plancher' ? 1 : label === "Proche d'un plancher" ? 0.5 : label === 'Indisponible' ? null : 0 };
}

// Date de la donnée de chaque indicateur et retard normal (jours) : au-delà, la carte affiche « en retard » ;
// au-delà de 3 fois ce retard, l'indicateur ne compte plus dans les jauges.
const lastDate = (s) => (s?.length ? s[s.length - 1][0] : null);
const FRESH = {
  ma: [(d) => lastDate(d.price?.closes), 2], momentum: [(d) => lastDate(d.price?.closes), 2], slope: [(d) => lastDate(d.price?.closes), 2],
  mayer: [(d) => lastDate(d.price?.closes), 2], vol: [(d) => lastDate(d.price?.closes), 2],
  etf: [(d) => lastDate(d.etf?.days), 4, 'publié le jour de bourse suivant'],
  oi: [(d) => lastDate(d.oi?.series), 2], dominance: [(d) => lastDate(d.dominance?.series), 2], longshort: [(d) => lastDate(d.longshort?.series), 2],
  mvrv: [(d) => d.mvrv?.date, 3], fng: [(d) => lastDate(d.fng?.series), 2],
  dollar: [(d) => lastDate(d.dollar?.series), 10, 'publié chaque lundi pour la semaine précédente'],
  us10y: [(d) => lastDate(d.us10y?.series), 5], stables: [(d) => lastDate(d.stables?.series), 3],
  m2: [(d) => lastDate(d.m2?.series), 95, 'chiffre mensuel publié environ 4 semaines après la fin du mois'],
  fedrate: [(d) => lastDate(d.fedrate?.series), 5], fedbs: [(d) => lastDate(d.fedbs?.balance), 10, 'publié chaque jeudi'],
  netliq: [(d) => lastDate(d.fedbs?.net), 10, 'publié chaque jeudi'],
  nupl: [(d) => d.bgeo?.asOf, 10, 'offre gratuite de BGeometrics : 7 jours de décalage'], mvrvz: [(d) => d.bgeo?.asOf, 10, 'offre gratuite de BGeometrics : 7 jours de décalage'],
  sopr: [(d) => d.bgeo?.asOf, 10, 'offre gratuite de BGeometrics : 7 jours de décalage'], sth: [(d) => d.bgeo?.asOf, 10, 'offre gratuite de BGeometrics : 7 jours de décalage'],
};
export function freshness(id, data) {
  const f = FRESH[id]; if (!f || !data?.updated) return null;
  const dt = f[0](data); if (!dt) return null;
  const age = Math.floor((Date.parse(data.updated) - Date.parse(dt + 'T00:00Z')) / 864e5);
  return { date: dt, age, late: age > f[1], dead: age > 3 * f[1], lag: f[2] || null };
}

export function evaluate(data, cfg = DEFAULTS) {
  const rows = Object.entries(RULES).map(([id, r]) => {
    const c = { ...DEFAULTS.ind[id], ...(cfg.ind?.[id] || {}) };
    let out = null;
    try { out = r.f(data, c); } catch (e) { out = null; }
    const fresh = out ? freshness(id, data) : null;
    // Donnée trop ancienne : affichée, mais exclue des jauges
    if (fresh?.dead) out = { ...out, building: true };
    return { id, block: r.block, name: r.name, about: r.about, w: Number(c.w) || 0, fresh, ...(out || { s: null, v: 'indisponible', why: 'Source sans réponse lors de la dernière mise à jour' }) };
  });
  const score = (list) => {
    const ok = list.filter((r) => r.s != null && r.w > 0 && !r.building);
    const wsum = ok.reduce((a, r) => a + r.w, 0);
    return wsum ? Math.round((ok.reduce((a, r) => a + r.w * r.s, 0) / wsum) * 100) : null;
  };
  const blocks = BLOCKS.map((b) => ({ ...b, score: score(rows.filter((r) => r.block === b.id)) }));
  const inGauge = (g) => rows.filter((r) => BLOCKS.find((b) => b.id === r.block)?.gauge === g);
  const dirRows = inGauge('dir'), oppRows = inGauge('opp');
  const total = score(dirRows), opp = score(oppRows);
  const bullAt = cfg.bullAt ?? DEFAULTS.bullAt, bearAt = cfg.bearAt ?? DEFAULTS.bearAt;
  const oppHigh = cfg.oppHigh ?? DEFAULTS.oppHigh, oppLow = cfg.oppLow ?? DEFAULTS.oppLow;
  const label = total == null ? 'Indisponible' : total > bullAt ? 'Haussière' : total < bearAt ? 'Baissière' : 'Neutre';
  const oppLabel = opp == null ? 'Indisponible' : opp >= oppHigh ? 'Forte' : opp <= oppLow ? 'Faible' : 'Moyenne';
  const counted = (list) => ({ used: list.filter((r) => r.w > 0 && r.s != null && !r.building).length, weighted: list.filter((r) => r.w > 0).length });
  const { used, weighted } = counted(dirRows);
  return { rows, blocks, total, label, opp, oppLabel, oppCount: counted(oppRows), used, weighted };
}

// Lecture DCA en une phrase, à partir des deux jauges
export function dcaReading(ev) {
  const t = ev.total, v = ev.opp;
  if (t == null || v == null) return 'Données insuffisantes pour une lecture DCA.';
  const cheap = ev.oppLabel === 'Forte', dear = ev.oppLabel === 'Faible', up = ev.label === 'Haussière', down = ev.label === 'Baissière';
  if (cheap && down) return "Prix bas mais tendance encore baissière : zone d'accumulation, DCA régulier, ordres spot étagés sous le prix.";
  if (cheap) return "Prix bas et tendance qui ne baisse plus : contexte favorable pour renforcer le DCA.";
  if (dear && up) return 'Tendance haussière mais marché cher : garder le rythme du DCA sans le renforcer.';
  if (dear) return 'Marché cher et tendance qui faiblit : alléger le rythme du DCA.';
  if (up) return 'Tendance haussière, valorisation moyenne : DCA normal.';
  if (down) return 'Tendance baissière, valorisation moyenne : DCA normal, ordres spot plus bas.';
  return 'Signaux mitigés : DCA normal.';
}


// Multiplicateur du DCA de la semaine, d'après la jauge Opportunité
export function dcaPlan(ev, cfg = DEFAULTS) {
  if (ev.opp == null) return null;
  const rules = cfg.dca || DEFAULTS.dca;
  const r = rules.find((x) => ev.opp >= x.min) || rules.at(-1);
  const why = r.x > 1 ? "opportunité d'achat élevée : renforcer" : r.x < 1 ? 'marché cher : alléger' : 'conditions moyennes : montant habituel';
  return { x: r.x, why };
}

// Réserve pour renforcer le DCA : combien de semaines elle tient au multiplicateur proposé, et le multiplicateur
// qui la ferait durer aussi longtemps que le plus long passage sous le prix réalisé depuis 2013.
export function reservePlan(x, budget, d) {
  const amount = +budget?.amount, reserve = +budget?.reserve;
  if (!(amount > 0) || !(reserve >= 0)) return null;
  const past = (d.floors?.episodes || []).filter((e) => !e.ongoing && e.days >= 60 && e.start >= '2013');
  const longest = past.length ? Math.max(...past.map((e) => e.days)) : 365;
  const cur = (d.floors?.episodes || []).find((e) => e.ongoing);
  const left = Math.max(8, Math.round((longest - (cur?.days || 0)) / 7)); // semaines restantes si le bas dure autant que le plus long passé
  const extra = amount * Math.max(0, x - 1);
  const weeks = extra > 0 ? reserve / extra : Infinity;
  const xMax = Math.floor((1 + reserve / (amount * left)) * 4) / 4;
  return { amount, reserve, x, extra, weeks, left, longest, ongoing: cur?.days || 0, xMax, xUse: Math.max(1, Math.min(x, xMax)) };
}

// Niveaux de prix clés : supports naturels sous lesquels beaucoup d'acteurs sont en perte ou ont acheté
export function keyLevels(d) {
  const c = (d.price?.closes || []).map((x) => x[1]);
  const p = d.price?.last ?? c.at(-1);
  if (!p) return { price: null, levels: [] };
  const out = [];
  const add = (name, v, about) => { if (v && isFinite(v)) out.push({ name, v: Math.round(v), about }); };
  const rp = d.floors?.series?.at(-1)?.[2] ?? (d.mvrv?.value ? p / d.mvrv.value : null);
  add('Prix réalisé', rp, "Prix moyen d'achat de tous les bitcoins en circulation (prix / MVRV)");
  const elec = d.miners?.series?.at(-1)?.[3];
  add('Coût de production (électricité)', elec, "Coût estimé de l'électricité pour miner un bitcoin : en dessous, les mineurs perdent de l'argent");
  add('MM200', sma(c, 200), 'Moyenne des 200 derniers jours');
  add('MM 200 semaines', d.wma200?.value, 'Moyenne des 200 dernières semaines : plancher de long terme des bas de cycle');
  add('Prix réalisé court terme', d.bgeo?.sth, "Prix d'achat moyen des acheteurs des 155 derniers jours (donnée décalée de 7 jours)");
  add('MM50', sma(c, 50), 'Moyenne des 50 derniers jours');
  add('Prix moyen Strategy', d.holders?.mstr?.series?.at(-1)?.[2], 'Coût moyen des BTC de Strategy');
  add('Prix moyen IBIT', d.holders?.ibit?.series?.filter((x) => x[2]).at(-1)?.[2], "Coût moyen estimé des investisseurs de l'ETF IBIT");
  const low = (n) => (c.length ? Math.min(...c.slice(-n)) : null);
  add('Plus bas 30 j', low(30), 'Clôture la plus basse du mois');
  add('Plus bas 90 j', low(90), 'Clôture la plus basse sur 3 mois');
  add('Plus bas 1 an', low(365), "Clôture la plus basse sur un an");
  // Niveaux quasi identiques (ex. plus bas 30 j = plus bas 1 an) : regroupés
  const merged = [];
  for (const l of out.sort((a, b) => b.v - a.v)) {
    const m = merged.find((q) => Math.abs(q.v / l.v - 1) < 0.005);
    if (m) m.name += ' = ' + l.name; else merged.push({ ...l });
  }
  return { price: p, levels: merged };
}

// Trois niveaux pour des ordres d'achat limites étagés sous le prix : supports entre -2 % et -30 %,
// espacés d'au moins 3 %, complétés si besoin par les creux habituels à 30 j pour la volatilité du moment
export function orderLevels(d) {
  const { price: p, levels } = keyLevels(d);
  if (!p) return [];
  const below = levels.filter((l) => l.v < p * 0.98 && l.v > p * 0.7).map((l) => ({ ...l, pct: (l.v / p - 1) * 100 }));
  const pick = [];
  for (const l of below) if (pick.length < 3 && pick.every((q) => Math.abs(q.v / l.v - 1) >= 0.03)) pick.push(l);
  const dips = dipsFor(vol30(d)), names = ['creux médian à 30 j', 'creux 1 fois sur 4', 'creux 1 fois sur 10'];
  dips.forEach((k, i) => {
    if (pick.length >= 3) return;
    const v = Math.round(p * (1 - k / 100));
    if (pick.every((q) => Math.abs(q.v / v - 1) >= 0.03)) pick.push({ name: names[i], v, pct: -k, about: 'Palier selon la volatilité du moment' });
  });
  return pick.sort((a, b) => b.v - a.v);
}

// ---------- Jauge de prévision ----------
// Variables calculées de la même façon dans le job (historique) et dans la page (aujourd'hui).
// Le modèle (régression logistique) est entraîné par scripts/predict.mjs et enregistré dans model.json.
const HALVINGS = ['2012-11-28', '2016-07-09', '2020-05-11', '2024-04-20', '2028-04-15'].map((x) => Date.parse(x));
export const FEATURES = {
  mayer: 'Prix / moyenne 200 j',
  mvrv: 'MVRV',
  mom30: 'Variation 30 j',
  mom90: 'Variation 90 j',
  mom180: 'Variation 180 j',
  drawdown: 'Écart au plus haut 1 an',
  vol30: 'Volatilité 30 j',
  fng: 'Fear & Greed',
  cycleSin: 'Position dans le cycle des halvings (a)',
  cycleCos: 'Position dans le cycle des halvings (b)',
  dollar: 'Dollar vs sa moyenne 50 j',
  us10y: 'Taux 10 ans, variation 30 j',
  m2: 'M2 sur un an',
  stables: 'Stablecoins, variation 30 j',
};
export function predictFeatures(d) {
  const cl = d.price?.closes || [];
  const c = cl.map((x) => x[1]);
  const p = d.price?.last ?? c.at(-1);
  const at = (n) => (c.length > n ? c[c.length - 1 - n] : null);
  const m200 = sma(c, 200);
  const rets = c.slice(-31).map((v, i, a) => (i ? Math.log(v / a[i - 1]) : null)).slice(1);
  const sd = rets.length > 20 ? Math.sqrt(rets.reduce((a, r) => a + r * r, 0) / rets.length) : null;
  const t = cl.length ? Date.parse(cl.at(-1)[0]) : Date.now();
  const h = HALVINGS.filter((x) => x <= t).at(-1);
  const phase = h ? (t - h) / (1461 * 864e5) : null;
  const ds = (d.dollar?.series || []).map((x) => x[1]); const dm = sma(ds, 50);
  const ys = d.us10y?.series; const m2s = d.m2?.series; const st = d.stables?.series;
  const lg = (x) => (x > 0 ? Math.log(x) : null);
  return {
    mayer: p && m200 ? lg(p / m200) : null,
    mvrv: lg(d.mvrv?.value),
    mom30: at(30) ? lg(p / at(30)) : null,
    mom90: at(90) ? lg(p / at(90)) : null,
    mom180: at(180) ? lg(p / at(180)) : null,
    drawdown: c.length > 30 ? lg(p / Math.max(...c.slice(-365))) : null,
    vol30: sd,
    fng: d.fng?.value != null ? d.fng.value / 100 : null,
    cycleSin: phase != null ? Math.sin(2 * Math.PI * phase) : null,
    cycleCos: phase != null ? Math.cos(2 * Math.PI * phase) : null,
    dollar: dm ? ds.at(-1) / dm - 1 : null,
    us10y: ys?.length ? last(ys) - (ago(ys, 30) ?? last(ys)) : null,
    m2: m2s?.length > 12 ? last(m2s) / (ago(m2s, 365) ?? m2s[0][1]) - 1 : null,
    stables: st?.length > 30 ? last(st) / ago(st, 30) - 1 : null,
  };
}
// Probabilité (0-1) que le prix soit plus haut à l'horizon du modèle, et contribution de chaque variable
export function predict(d, model) {
  if (!model?.w) return null;
  const f = predictFeatures(d);
  let z = model.b; const parts = [];
  model.features.forEach((k, i) => {
    const v = f[k]; const zs = v == null || !isFinite(v) ? 0 : (v - model.mean[i]) / (model.std[i] || 1);
    const ctb = model.w[i] * Math.max(-4, Math.min(4, zs));
    z += ctb; parts.push({ k, name: FEATURES[k] || k, ctb, missing: v == null });
  });
  return { p: 1 / (1 + Math.exp(-z)), parts: parts.sort((a, b) => Math.abs(b.ctb) - Math.abs(a.ctb)) };
}

// Positions à levier encore ouvertes (estimées depuis l'OI d'OKX, voir scripts/positions.mjs).
// win : nombre d'heures (positions ouvertes depuis moins de win heures), null = tout l'historique connu.
export function positionsWindow(d, win) {
  const p = d.positions; if (!p?.entries?.length) return null;
  const t0 = win ? Date.parse(p.at) - win * 36e5 : -Infinity;
  const rows = p.entries.filter((e) => e[0] > t0);
  let btc = 0, usd = 0, above = 0, below = 0;
  for (const [, px, q] of rows) { btc += q; usd += q * px; if (px > p.price) above += q; else if (px < p.price) below += q; }
  return { rows, btc, usd, avg: btc ? usd / btc : null, above, below, price: p.price,
    // Un long est en perte s'il est entré au-dessus du prix, un short s'il est entré en dessous
    longsLoss: btc ? (above / btc) * 100 : null, shortsLoss: btc ? (below / btc) * 100 : null, share: p.oiBtc ? (btc / p.oiBtc) * 100 : null };
}

// Lecture du jour : le levier est-il encore élevé, en cours de purge, ou déjà purgé ?
// Repères (non backtestés, affichés seulement, hors jauges) :
//  - recul de l'OI en BTC depuis son plus haut sur 90 jours : −12 % = purge partielle, −25 % = purge forte ;
//  - funding moyen 7 j : 0 ou négatif = les longs ne paient plus pour rester (levier acheteur nettoyé) ;
//  - beaucoup de longs récents (30 j) encore en perte alors que l'OI n'a pas baissé = carburant pour une nouvelle cascade.
export function leverageReading(d) {
  const p = d.positions, oi = p?.oi || [];
  if (oi.length < 30) return { label: 'Indisponible', s: null, rows: [] };
  const lastOi = oi.at(-1)[1], last90 = oi.slice(-91), top = last90.reduce((m, x) => (x[1] > m[1] ? x : m));
  const dd = (lastOi / top[1] - 1) * 100;
  const ago = (n) => oi[Math.max(0, oi.length - 1 - n)];
  const ch7 = (lastOi / ago(7)[1] - 1) * 100, ch30 = (lastOi / ago(30)[1] - 1) * 100;
  const pxOf = (x) => (x[2] * 1e6) / x[1];
  const px30 = (pxOf(oi.at(-1)) / pxOf(ago(30)) - 1) * 100;
  const f = blendFunding(d.funding)?.avg7d;
  const w30 = positionsWindow(d, 720);
  const rows = [];
  let s = 0;
  const ddS = dd <= -25 ? 2 : dd <= -12 ? 1 : dd >= -5 ? -1 : 0; s += ddS;
  rows.push({ name: 'Open interest vs plus haut 90 j', v: `${sign(dd)}${fmt(dd, 0)} %`, s: ddS,
    why: `${fmt(lastOi, 0)} BTC engagés aujourd'hui contre ${fmt(top[1], 0)} BTC le ${new Date(top[0] + 'T12:00').toLocaleDateString('fr-FR')}. ${dd <= -25 ? 'Gros nettoyage : un quart des paris ou plus a été fermé ou liquidé.' : dd <= -12 ? 'Une partie du levier est partie, sans purge complète.' : dd >= -5 ? 'Le levier est resté au plus haut : rien n\'a été nettoyé.' : 'Léger recul du levier.'}` });
  if (f != null) {
    const fs = f <= 0 ? 1 : f >= 0.01 ? -1 : 0; s += fs;
    rows.push({ name: 'Funding moyen 7 j', v: `${fmt(f, 4)} % / 8 h`, s: fs,
      why: f <= 0 ? 'Les vendeurs à découvert paient : les acheteurs à levier ont été chassés, ce qui accompagne souvent les bas.' : f >= 0.01 ? 'Les acheteurs à levier paient cher pour rester : ils sont nombreux et fragiles.' : 'Niveau normal : ni excès d\'acheteurs, ni capitulation.' });
  }
  if (w30?.btc) {
    const ls = w30.longsLoss >= 50 && dd > -12 ? -1 : 0; s += ls;
    rows.push({ name: 'Longs ouverts depuis 30 j en perte', v: `${fmt(w30.longsLoss, 0)} %`, s: ls,
      why: ls ? 'Beaucoup d\'acheteurs récents sont coincés et l\'OI n\'a pas baissé : s\'ils sont liquidés, la baisse peut s\'accélérer.' : w30.longsLoss >= 50 ? 'Beaucoup d\'acheteurs récents sont en perte, mais une partie du levier est déjà sortie.' : 'La plupart des acheteurs récents sont en gain : peu de ventes forcées à craindre.' });
  }
  const capit = dd <= -25 && px30 <= -20 && f != null && f < 0;
  const label = capit ? 'Capitulation du levier' : ddS === 2 && s >= 2 ? 'Levier purgé' : s < 0 ? 'Levier encore élevé' : ddS >= 1 ? 'Purge partielle' : 'Purge légère';
  return { label, s: capit || label === 'Levier purgé' ? 1 : s < 0 ? -1 : 0, score: s, rows, dd, ch7, ch30, px30, top, lastOi, f };
}
