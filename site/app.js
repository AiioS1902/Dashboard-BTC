import { BLOCKS, DEFAULTS, evaluate, dcaReading, money, dcaPlan, keyLevels, orderLevels, predict, liquidityRegime, floorsReading, freshness, reservePlan, positionsWindow, leverageReading } from './score.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 0) => Number(x).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
// Signal d'un indicateur : -1 à +1 (les indicateurs d'opportunité sont gradués, pas seulement -1 / 0 / +1)
const sig = (s, opp) => (s == null ? ['sx', 'Sans donnée']
  : s >= 0.5 ? ['s1', opp ? 'Favorable' : 'Haussier'] : s >= 0.15 ? ['s1', opp ? 'Plutôt favorable' : 'Plutôt haussier']
  : s <= -0.5 ? ['s-1', opp ? 'Défavorable' : 'Baissier'] : s <= -0.15 ? ['s-1', opp ? 'Plutôt défavorable' : 'Plutôt baissier'] : ['s0', 'Neutre']);
const signed = (x) => (x == null ? '–' : (x > 0 ? '+' : '') + x);
const signedTxt = signed;
let backtest = null, model = null, alerts = null;
// v2 (16/12/2026) : nouveaux poids de la jauge Tendance ; les anciens réglages enregistrés sont ignorés
const KEY = 'tendance-btc-reglages-v2';
const BUDGET_KEY = 'tendance-btc-budget';

let data = null;
let floorRange = 'long';
let posWin = 168;
let cfg = loadCfg();
let budget = (() => { try { return JSON.parse(localStorage.getItem(BUDGET_KEY)) || {}; } catch (e) { return {}; } })();
// Date de la donnée d'une carte, avec « en retard » si elle a plus d'ancienneté que d'habitude
const dfr = (dt) => new Date(dt + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
function freshTxt(f, building) {
  if (!f) return '';
  const st = f.dead ? ' <span class="stale">· trop ancienne : ne compte plus dans la jauge</span>' : f.late ? ' <span class="late">· en retard</span>' : '';
  return `<p class="note">Donnée du ${dfr(f.date)}${f.lag ? ` (${esc(f.lag)})` : ''}${st}</p>`;
}

function loadCfg() {
  try { const c = JSON.parse(localStorage.getItem(KEY)); if (c && c.ind) return c; } catch (e) { /* stockage indisponible */ }
  return structuredClone(DEFAULTS);
}

// Binance Futures refuse les serveurs américains : lecture depuis le navigateur, si elle passe
async function addBinance(d) {
  try {
    const t = (u) => fetch(u, { signal: AbortSignal.timeout(6000) }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    const [h, oi, px] = await Promise.all([
      t('https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=21'),
      t('https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT'),
      t('https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT'),
    ]);
    const rates = h.map((x) => +x.fundingRate * 100);
    d.funding = { ...(d.funding || {}), Binance: { avg7d: rates.reduce((a, b) => a + b, 0) / rates.length, last: +px.lastFundingRate * 100, oiUsd: +oi.openInterest * +px.markPrice } };
    d.binanceStatus = 'lu depuis ce navigateur';
  } catch (e) {
    d.binanceStatus = 'indisponible depuis ce navigateur (réseau ou blocage)';
  }
}

function render() {
  const ev = evaluate(data, cfg);
  const upd = new Date(data.updated);
  // Fraîcheur : le job tourne toutes les 2 h ; au-delà de 24 h la collecte est sans doute en panne
  const ageH = (Date.now() - upd) / 36e5, nErr = (data.errors || []).length;
  $('meta').innerHTML = `${data.price?.last ? fr(data.price.last) + ' $ · ' : ''}<span class="${ageH > 24 ? 'stale' : ageH > 6 ? 'late' : ''}">mis à jour le ${upd.toLocaleDateString('fr-FR')} à ${upd.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>${nErr ? ` · <a href="#srcs">${nErr} source${nErr > 1 ? 's' : ''} en erreur</a>` : ''}`;
  $('stalebox').hidden = ageH <= 24;
  $('stalebox').textContent = ageH > 24 ? `Attention : données vieilles de ${ageH > 48 ? fr(ageH / 24) + ' jours' : fr(ageH) + ' heures'}. La mise à jour automatique (toutes les 2 h) semble en panne : les jauges ne reflètent pas le marché actuel.` : '';
  const oppHigh = cfg.oppHigh ?? DEFAULTS.oppHigh, oppLow = cfg.oppLow ?? DEFAULTS.oppLow;
  $('title').textContent = `Tendance ${ev.label.toLowerCase()}, opportunité d'achat ${ev.oppLabel.toLowerCase()}`;
  $('dca').textContent = dcaReading(ev);
  $('score').textContent = signed(ev.total);
  $('label').textContent = ev.label;
  $('label').className = sig(ev.total > cfg.bullAt ? 1 : ev.total < cfg.bearAt ? -1 : 0)[0];
  $('needle').style.left = `${((ev.total ?? 0) + 100) / 2}%`;
  $('coverage').textContent = `${ev.used} indicateurs sur ${ev.weighted} ont répondu ; le score se recalcule sur ceux disponibles. Au-dessus de +${cfg.bullAt} haussier, sous ${cfg.bearAt} baissier.`;
  $('oscore').textContent = signed(ev.opp);
  $('olabel').textContent = ev.oppLabel;
  $('olabel').className = sig(ev.opp >= oppHigh ? 1 : ev.opp <= oppLow ? -1 : 0)[0];
  $('oneedle').style.left = `${((ev.opp ?? 0) + 100) / 2}%`;
  $('ocoverage').textContent = `${ev.oppCount.used} indicateurs sur ${ev.oppCount.weighted} ont répondu. À partir de +${oppHigh} opportunité forte, à ${oppLow} ou moins faible (marché cher).`;
  const wBlock = (id) => ev.rows.filter((r) => r.block === id).reduce((a, r) => a + r.w, 0);
  $('blocks').innerHTML = ev.blocks.filter((b) => b.gauge).map((b) => `<div class="blk"><h3>${esc(b.name)} · poids ${wBlock(b.id)}</h3>
    <div class="n">${b.score == null ? '–' : (b.score > 0 ? '+' : '') + b.score}</div>
    <div class="bar"><b></b><i style="left:calc(${((b.score ?? 0) + 100) / 2}% - 1px)"></i></div><p>${esc(b.dca)}</p></div>`).join('');

  $('inds').innerHTML = BLOCKS.map((b) => `<h3 style="margin:22px 0 0;font-size:17px">${esc(b.name)}</h3><div class="grid">${ev.rows.filter((r) => r.block === b.id).map((r) => {
    const [cls, txt] = r.building && !r.fresh?.dead ? ['sx', 'En construction'] : sig(r.s, b.gauge === 'opp' || b.id === 'cycle');
    return `<div class="ind"><div class="top"><h4>${esc(r.name)}</h4><span class="chip ${cls}">${txt}</span></div>
      <div class="v">${esc(r.v)}</div><p>${esc(r.about || '')}</p><p>${esc(r.why)}</p>${r.alert ? `<p class="alert">${esc(r.alert)}</p>` : ''}${freshTxt(r.fresh)}<p>Poids ${r.w}${r.w && r.building ? ' (pas compté pour l\'instant)' : ''}</p></div>`;
  }).join('')}</div>`).join('');

  renderPlan(ev);
  renderPrediction();
  renderHistory();
  renderEtf(ev);
  renderSettings(ev);
  $('sources').innerHTML = `<table><tr><th>Source</th><th>État</th></tr>${[
    ...(data.errors || []).map((e) => [e.source, `Erreur : ${e.message}`]),
    ['Binance Futures', data.binanceStatus || 'non lu'],
    ['Prix', data.price?.source || '–'], ['Flux ETF', data.etf?.source || '–'], ['Open interest', data.oi?.source || '–'],
    ['Strategy', data.holders?.mstr ? `${data.holders.mstr.source}, relu le ${data.holders.mstr.fetched}` : '–'], ['IBIT', data.holders?.ibit?.source || '–'],
    ['Liquidité Fed', data.fedbs?.net?.length ? `FRED, dernier point ${data.fedbs.net.at(-1)[0]} (publié chaque jeudi)` : '–'],
    ['Planchers', [data.floors && `prix réalisé : ${data.floors.source}`, data.miners && `hashrate : ${data.miners.source}`, data.puell && `Puell : ${data.puell.source}`].filter(Boolean).join(' · ') || '–'],
    ['Funding', Object.keys(data.funding || {}).join(', ') || '–'],
    ['BGeometrics', data.bgeo?.date ? `lu le ${data.bgeo.date} (1 lecture par jour), données du ${data.bgeo.asOf || '?'} : l'offre gratuite a 7 jours de décalage` : '–'],
    ['MM 200 semaines', data.wma200 ? `${data.wma200.source}, au ${data.wma200.date}` : '–'],
  ].map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</table>`;
  drawPrice();
  renderLiquidity();
  renderFloors();
  renderLeverage();
  renderBook();
  renderGex();
  renderAlerts();
  renderHolders();
}

// Liquidité macro : régime (expansion / contraction), cartes et graphiques FRED
function renderLiquidity() {
  const rg = liquidityRegime(data, cfg);
  const [cls] = sig(rg.s);
  const say = {
    Expansion: "La liquidité arrive : vent de fond porteur pour le bitcoin. <b>DCA normal ou renforcé selon la jauge Opportunité.</b>",
    Contraction: "La liquidité se retire : vent de fond contraire, les bears peuvent durer plus longtemps. <b>Garder un DCA régulier et étager les ordres plus bas plutôt qu'attendre le pivot de la Fed.</b>",
    Mixte: "Signaux partagés entre taux, bilan et masse monétaire : pas de vent de fond net. <b>DCA normal.</b>",
    Indisponible: 'Données FRED pas encore relevées : elles le seront au prochain passage du job.',
  }[rg.label];
  $('regime').className = `regime ${cls}`;
  $('regime').innerHTML = `<div><div class="label">Régime de liquidité</div><strong>${esc(rg.label)}</strong></div><p>${say}<br><small>${rg.n} signaux sur 4 : ${rg.rows.map((r) => `${esc(r.name.replace(/ \(.*\)/, ''))} ${r.s === 1 ? '▲' : r.s === -1 ? '▼' : r.s === 0 ? '=' : '?'}`).join(' · ')}. Expansion si la somme est d'au moins +2, contraction si elle est d'au plus −2.</small></p>`;
  $('liq').innerHTML = rg.rows.map((r) => {
    const [c, txt] = r.s === 1 ? ['s1', 'Expansion'] : r.s === -1 ? ['s-1', 'Contraction'] : sig(r.s);
    return `<div class="ind"><div class="top"><h4>${esc(r.name)}</h4><span class="chip ${c}">${txt}</span></div>
      <div class="v">${esc(r.v)}</div><p>${esc(r.about)}</p><p>${esc(r.why)}</p>${freshTxt(r.s == null ? null : freshness(r.id, data))}<p>Poids dans la tendance : ${r.w}${r.w ? '' : ' (affiché seulement, activable dans les réglages)'}</p></div>`;
  }).join('');
  const from = Date.now() - 3 * 365 * 864e5;
  // Taux en escalier : on répète l'ancienne valeur la veille de chaque changement
  const rs = data.fedrate?.series || [];
  const rate = rs.flatMap((x, i) => (i && x[1] !== rs[i - 1][1] ? [[new Date(Date.parse(x[0]) - 864e5).toISOString().slice(0, 10), rs[i - 1][1]], [x[0], x[1]]] : [[x[0], x[1]]]));
  const m2 = data.m2?.series || [];
  const m2y = m2.map(([dt, v]) => { const o = m2.find((y) => y[0] === `${+dt.slice(0, 4) - 1}${dt.slice(4)}`); return o ? [dt, (v / o[1] - 1) * 100] : null; }).filter(Boolean);
  const pc = (v, full) => `${fr(v, full ? 2 : 1)} %`;
  lineChart('ratesvg', 'ratetip', [
    { name: 'Taux Fed', color: 'var(--acc)', pts: rate },
    { name: 'M2 sur un an', color: 'var(--ma200)', pts: m2y },
  ], pc, from);
  const tn = (v, full) => `${fr(v / 1000, full ? 2 : 1)} T$`;
  lineChart('bssvg', 'bstip', [
    { name: 'Bilan', color: 'var(--ink)', pts: data.fedbs?.balance },
    { name: 'Liquidité nette', color: 'var(--bull)', pts: data.fedbs?.net },
  ], tn, from);
}

// Planchers historiques : prix réalisé, coût de production, Puell, Hash Ribbons
function renderFloors() {
  const fl = floorsReading(data);
  const say = {
    'Zone de plancher': `Le bitcoin est dans une zone qui a marqué tous les bas de cycle passés. <b>Bon moment pour garder ou renforcer le DCA</b>, sans chercher le point le plus bas : par le passé, le prix a pu rester dans cette zone plusieurs mois et descendre encore de 25 à 45 %.`,
    "Proche d'un plancher": `Un repère sur ${fl.of} est touché : le marché se rapproche des niveaux de bas de cycle. <b>DCA normal, ordres limites étagés vers ces planchers.</b>`,
    'Loin des planchers': 'Aucun repère de bas de cycle n\'est touché : le prix est au-dessus des niveaux où le bitcoin a fait ses bottoms. <b>DCA normal.</b>',
    Indisponible: 'Données pas encore relevées : elles le seront au prochain passage du job.',
  }[fl.label];
  // Repère qui a le mieux marqué les bottoms passés (test du job) et son niveau aujourd'hui
  const tb = data.floors?.test, tf = tb?.floors?.find((f) => f.id === tb.best), last = data.floors?.long?.at(-1), px = data.price?.last;
  const bestNow = !tb || !last ? null : { realized: last[2], avg: last[3], full: last[3] && last[3] / (data.miners?.assumptions?.elecShare || 0.7), best: last[4], wma: last[5] }[tb.best];
  const bestTxt = tf && bestNow && px ? `<br>Meilleur repère sur les bottoms de ${tb.bottoms.map((b) => b.name).join(', ')} : <b>${esc(tf.name.toLowerCase())}</b>, aujourd'hui vers ${fr(bestNow)} $ (${bestNow > px ? '+' : ''}${fr((bestNow / px - 1) * 100, 0)} % par rapport au prix actuel).` : '';
  $('floorsum').className = `regime ${fl.s == null ? 'sx' : fl.s >= 1 ? 's1' : 's0'}`;
  $('floorsum').innerHTML = `<div><div class="label">Planchers historiques</div><strong>${esc(fl.label)}</strong></div><p>${say}<br><small>${fl.n} repère${fl.n > 1 ? 's' : ''} touché${fl.n > 1 ? 's' : ''} sur ${fl.of} : ${fl.rows.map((r) => `${esc(r.name.replace(/ des mineurs/, ''))} ${r.s == null ? '?' : r.touched ? '●' : '○'}`).join(' · ')}.${bestTxt}</small></p>`;
  $('floors').innerHTML = fl.rows.map((r) => {
    const cls = r.s == null ? 'sx' : r.s >= 0.5 ? 's1' : r.s < 0 ? 's-1' : 's0';
    return `<div class="ind"><div class="top"><h4>${esc(r.name)}</h4><span class="chip ${cls}">${esc(r.chip)}</span></div>
      <div class="v">${esc(r.v)}</div>${r.sub ? `<p>${esc(r.sub)}</p>` : ''}<p>${esc(r.why)}</p>${r.about ? `<p>${esc(r.about)}</p>` : ''}<p>Poids dans les jauges : 0 (affiché seulement)</p></div>`;
  }).join('');
  const from = Date.now() - 3 * 365 * 864e5;
  const ms = data.miners?.series || [], share = data.miners?.assumptions?.elecShare || 0.7;
  const long = data.floors?.long || (data.floors?.series || []).map((x) => [x[0], x[1], x[2], ms.find((m) => m[0] === x[0])?.[3], ms.find((m) => m[0] === x[0])?.[5]]);
  const test = data.floors?.test, best = test?.best;
  const kfmt = (v, full) => (full ? `${fr(v)} $` : v >= 1000 ? `${fr(v / 1000)} k` : `${fr(v)} $`);
  const w = (id) => (id === best ? 3.5 : 1.75);
  const isLong = floorRange === 'long';
  lineChart('floorsvg', 'floortip', [
    { name: 'Prix', color: 'var(--ink)', pts: long.map((x) => [x[0], x[1]]) },
    { name: 'Réalisé', color: 'var(--real)', pts: long.map((x) => [x[0], x[2]]), width: w('realized') },
    { name: 'Mineur moyen', color: 'var(--acc)', pts: long.map((x) => [x[0], x[3]]), width: w('avg') },
    { name: 'Complet', color: 'var(--ma200)', pts: long.map((x) => [x[0], x[3] && Math.round(x[3] / share)]), dash: true, width: w('full') },
    { name: 'Plus efficaces', color: 'var(--ibit)', pts: long.map((x) => [x[0], x[4]]), width: w('best') },
    { name: 'MM 200 sem.', color: 'var(--ma50)', pts: long.map((x) => [x[0], x[5]]), width: w('wma') },
  ], kfmt, isLong ? 0 : from, isLong ? { log: true } : null);
  for (const b of document.querySelectorAll('[data-frange]')) b.classList.toggle('primary', b.dataset.frange === floorRange);
  const B = test?.floors?.find((f) => f.id === best);
  $('floortest').innerHTML = !test ? '' : `<p class="note"><b>Test sur le passé :</b> le repère qui a le mieux marqué les bottoms absolus de ${test.bottoms.map((b) => b.name).join(', ')} est <b>${esc(B.name.toLowerCase())}</b> (trait épais). Au plus bas de chaque bear, le prix en était à ${B.gaps.map((g, i) => `${g > 0 ? '+' : ''}${fr(g, 0)} % en ${test.bottoms[i].name}`).join(', ')}, soit un écart moyen de ${fr(B.meanAbs, 0)} %.</p>
    <div class="scroll"><table><tr><th>Plancher</th>${test.bottoms.map((b) => `<th>Bottom ${b.name}<br><small>${fr(b.price)} $ le ${new Date(b.date + 'T12:00').toLocaleDateString('fr-FR')}</small></th>`).join('')}<th>Écart moyen</th><th>Jours sous le plancher depuis 2015</th></tr>
    ${test.floors.map((f) => `<tr${f.id === best ? ' class="best"' : ''}><td>${f.id === best ? '<b>' + esc(f.name) + '</b>' : esc(f.name)}</td>${f.gaps.map((g) => `<td class="nw">${g > 0 ? '+' : ''}${fr(g, 0)} %</td>`).join('')}<td class="nw">${fr(f.meanAbs, 0)} %</td><td class="nw">${fr(f.daysBelowPct, 0)} %</td></tr>`).join('')}</table></div>
    <p class="note">Lecture : « −30 % » = au bottom, le prix était 30 % sous ce plancher ; « +20 % » = il s'est arrêté 20 % au-dessus sans le toucher. Le meilleur repère est celui que le prix a touché à chaque bottom avec le plus petit écart. La dernière colonne montre s'il est rare (bon signal) ou souvent franchi. Les coûts de production reposent sur nos hypothèses (voir plus bas) : ce test est indicatif, pas une preuve.</p>`;
  lineChart('ribsvg', 'ribtip', [
    { name: 'MM30', color: 'var(--acc)', pts: ms.map((x) => [x[0], x[1]]) },
    { name: 'MM60', color: 'var(--ma200)', pts: ms.map((x) => [x[0], x[2]]) },
  ], (v) => `${fr(v)} EH/s`, from);
  const ep = data.floors?.episodes || [];
  $('floorhist').innerHTML = ep.length ? `<div class="scroll"><table><tr><th>Période</th><th>Durée</th><th>Plus bas sous le prix réalisé</th></tr>${ep.slice().reverse().map((e) => `<tr><td>${new Date(e.start + 'T12:00').toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })} → ${e.ongoing ? '<b>en cours</b>' : new Date(e.end + 'T12:00').toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}</td><td class="nw">${e.days < 60 ? fr(e.days) + ' j' : fr(e.days / 30.4) + ' mois'}</td><td class="nw">${fr(e.lowPct, 0)} % (${fr(e.lowPrice)} $ le ${new Date(e.lowDate + 'T12:00').toLocaleDateString('fr-FR')})</td></tr>`).join('')}</table></div>
    <p class="note">Calculé chaque jour à partir de l'historique complet de Coin Metrics (prix ÷ MVRV). Deux passages à moins de 30 jours d'écart comptent pour un seul ; les passages de moins de 5 jours sont ignorés.</p>` : '<p class="note">Historique pas encore relevé.</p>';
  const a = data.miners?.assumptions;
  $('floorhyp').innerHTML = a ? `<p class="note">Le coût de production n'est pas publié : c'est une estimation, et les études donnent des chiffres différents (en 2026 : environ 78 k$ pour JPMorgan en juin, 88 k$ pour Checkonchain en mars). Calcul utilisé ici :</p>
    <ul class="note"><li>Électricité consommée par jour = hashrate du réseau (moyenne 7 jours, ${esc(data.miners.source)}) × efficacité moyenne du parc de machines × 24 h.</li>
    <li>Efficacité moyenne retenue aujourd'hui : <b>${fr(a.eff, 1)} J/TH</b> (machines récentes : 10 à 17 J/TH, anciennes S19 : environ 30 J/TH). Évolution supposée : ${a.effTable.map(([dt, v]) => `${dt.slice(0, 4)} ${v}`).join(', ')} J/TH.</li>
    <li>Prix de l'électricité : <b>${fr(a.kwh, 2)} $/kWh</b> (tarif industriel moyen, hypothèse de JPMorgan).</li>
    <li>BTC minés par jour : 144 blocs × récompense (3,125 BTC depuis avril 2024) ; les frais, environ 1 à 2 % des revenus, sont ignorés.</li>
    <li>Coût complet ≈ électricité ÷ ${fr(a.elecShare, 1)} (machines, locaux et personnel en plus).</li>
    ${a.bestEff ? `<li><b>Mineurs les plus efficaces</b> : machines de dernière génération (<b>${fr(a.bestEff, 1)} J/TH</b> aujourd'hui ; ${a.bestEffTable.map(([dt, v]) => `${dt.slice(0, 4)} ${fr(v, 1)}`).join(', ')} J/TH) et électricité à <b>${fr(a.bestKwh, 2)} $/kWh</b> (hydroélectricité, gaz torché, contrats longs). C'est le prix sous lequel presque plus personne ne gagne d'argent.</li>` : ''}</ul>
    <p class="note">Hypothèses modifiables dans scripts/fetch-data.mjs (bloc COST).</p>` : '';
}

// Positions à levier : lecture du jour (purgé ou non), profil des prix d'entrée, historique de l'OI
function renderLeverage() {
  const p = data.positions;
  if (!p?.entries) { $('levsum').className = 'regime sx'; $('levsum').innerHTML = '<p>Positions pas encore relevées : elles le seront au prochain passage du job.</p>'; $('possvg').innerHTML = ''; return; }
  const lv = leverageReading(data);
  const [cls] = sig(lv.s);
  const say = {
    'Capitulation du levier': "Les paris à levier ont été massivement liquidés, le prix a chuté et les vendeurs à découvert paient : c'est le profil des grands bas (mars 2020, juin et novembre 2022). <b>Bon moment pour renforcer le DCA</b>, même si le prix peut encore faire un dernier creux.",
    'Levier purgé': "Une grande partie des paris à levier a été fermée ou liquidée : le marché est plus sain, il reste moins de positions fragiles à faire sauter. <b>Contexte favorable au DCA</b>, un bottom devient possible (pas garanti).",
    'Purge partielle': "Le levier a commencé à baisser mais le nettoyage n'est pas complet : une nouvelle vague de liquidations reste possible. <b>DCA normal, ordres limites étagés plus bas.</b>",
    'Purge légère': "Le levier a un peu reculé, sans vrai nettoyage : la majorité des paris est toujours là. <b>DCA normal, ordres limites étagés plus bas.</b>",
    'Levier encore élevé': "Beaucoup de paris à levier sont toujours ouverts : une baisse peut encore déclencher des ventes forcées en cascade. Ce n'est pas encore une capitulation. <b>DCA normal, sans renforcer ; garder de la réserve pour une purge.</b>",
    Indisponible: 'Historique pas encore assez long.',
  }[lv.label];
  const sp = (x) => `${x > 0 ? '+' : ''}${fr(x, 0)}`;
  const ratio = p.ratio?.at(-1)?.[1];
  const ratioTxt = ratio ? ` Gros comptes OKX : ${fr(ratio, 2)} BTC en long pour 1 en short (${ratio > 1.2 ? 'ils penchent à la hausse' : ratio < 0.83 ? 'ils penchent à la baisse' : 'équilibré'}).` : '';
  $('levsum').className = `regime ${cls}`;
  $('levsum').innerHTML = `<div><div class="label">Levier du marché</div><strong>${esc(lv.label)}</strong></div><p>${say}<br><small>${lv.rows.map((r) => `${esc(r.name)} : <b>${esc(r.v)}</b> ${r.s > 0 ? '▲' : r.s < 0 ? '▼' : '='} ${esc(r.why)}`).join('<br>')}${lv.rows.length ? `<br>Open interest en BTC : ${sp(lv.ch7)} % sur 7 j, ${sp(lv.ch30)} % sur 30 j (prix ${sp(lv.px30)} % sur 30 j).${ratioTxt}` : ''}</small></p>`;
  for (const b of document.querySelectorAll('[data-pwin]')) b.classList.toggle('primary', +b.dataset.pwin === posWin);
  drawPositions();
  const kb = (v, full) => (full ? `${fr(v)} BTC` : `${fr(v / 1000)} k`);
  lineChart('oisvg', 'oitip', [{ name: 'OI', color: 'var(--acc)', pts: (p.oi || []).map((x) => [x[0], x[1]]) }], kb, Date.now() - 365 * 864e5);
  $('posmeth').innerHTML = `<ul class="note">
    <li>Aucune plateforme ne publie gratuitement le prix d'entrée de chaque position. On l'estime avec l'historique de l'open interest (nombre de BTC engagés) du perpétuel BTC-USDT d'OKX, relevé chaque heure sur 60 jours et chaque jour avant (depuis le ${dfr(p.from)}).</li>
    <li>Quand l'open interest monte, de nouveaux contrats sont ouverts au prix du moment. Chaque contrat a un acheteur (long) et un vendeur (short) entrés au <b>même prix</b> : c'est pourquoi une seule barre par tranche. Au-dessus du prix actuel, le long est en perte (vert vif) ; en dessous, c'est le short (rouge vif).</li>
    <li>Quand l'open interest baisse, des contrats sont fermés ou liquidés, sans qu'on sache lesquels : on retire la même proportion de chaque tranche. Dans la réalité, les positions en perte sont fermées plus souvent (liquidations), donc les zones vives sont sans doute un peu surestimées.</li>
    <li>${fr(p.before)} BTC sur ${fr(p.oiBtc)} (${fr((p.before / p.oiBtc) * 100, 0)} %) ont été ouverts avant le début de l'historique : leur prix d'entrée est inconnu et ils ne sont pas dans le profil.</li>
    <li>OKX est l'une des trois plus grosses plateformes de perpétuels BTC : son profil donne une bonne idée du marché, pas un chiffre exact. Binance n'est pas lisible depuis les serveurs de mise à jour, Hyperliquid ne publie pas d'historique d'open interest.</li>
    <li>Les repères de la lecture du jour (−12 % et −25 % depuis le plus haut à 90 j, funding à 0) sont des ordres de grandeur tirés des purges passées, pas des seuils testés : c'est pour cela que ce bloc ne compte pas dans les jauges.</li></ul>
    <p class="note">Relevé du ${new Date(p.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}, prix OKX ${fr(p.price)} $. Source : ${esc(p.source)}.</p>`;
}

function drawPositions() {
  const svg = $('possvg'), tip = $('postip'), p = data.positions;
  const w = positionsWindow(data, posWin || null);
  const lab = { 24: '24 h', 72: '3 jours', 168: '7 jours', 720: '30 jours', 0: 'le début du suivi' }[posWin];
  if (!w?.btc) { svg.innerHTML = '<text x="16" y="40" fill="var(--mute)" font-size="14">Aucune position ouverte sur cette période encore ouverte</text>'; $('pwinsum').innerHTML = ''; return; }
  $('pwinsum').innerHTML = `<p class="note" style="padding:0 var(--sp-2)">Ouvertes depuis ${lab} et encore ouvertes : <b>${fr(w.btc)} BTC</b> (${fr(w.usd / 1e6)} M$), soit ${fr(w.share, 0)} % des paris en cours sur OKX. Prix d'entrée moyen <b>${fr(w.avg)} $</b> (prix actuel ${fr(w.price)} $). <b>Longs en perte : ${fr(w.longsLoss, 0)} %</b> · <b>shorts en perte : ${fr(w.shortsLoss, 0)} %</b>.</p>`;
  // Tranches : 0,5 % à 99,5 % des BTC (les entrées extrêmes isolées écraseraient le graphique)
  const sorted = w.rows.slice().sort((a, b) => a[1] - b[1]);
  const q = (f) => { let acc = 0; for (const e of sorted) { acc += e[2]; if (acc >= f * w.btc) return e[1]; } return sorted.at(-1)[1]; };
  let lo = Math.min(q(0.005), w.price), hi = Math.max(q(0.995), w.price);
  const step = [50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000].find((s) => (hi - lo) / s <= 45) || 20000;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step + (hi % step === 0 ? step : 0);
  const n = Math.max(1, Math.round((hi - lo) / step));
  const bins = Array.from({ length: n }, (_, i) => ({ p0: lo + i * step, btc: 0, usd: 0 }));
  let out = 0;
  for (const [, px, qty] of w.rows) { const i = Math.floor((px - lo) / step); if (i < 0 || i >= n) { out += qty; continue; } bins[i].btc += qty; bins[i].usd += qty * px; }
  const W = svg.clientWidth || 600, H = 420, L = 64, R = 16, T = 8, B = 24;
  const max = Math.max(...bins.map((b) => b.usd)) || 1;
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B), X = (v) => L + (v / max) * (W - L - R);
  const bh = Math.max(1, (H - T - B) / n - 1);
  let g = '';
  const lstep = step * Math.ceil(n / 12);
  for (let v = Math.ceil(lo / lstep) * lstep; v <= hi; v += lstep) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${Y(v) + 4}" font-size="12" fill="var(--mute)" text-anchor="end">${fr(v)}</text>`;
  const usdStep = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => max / 1e6 / s <= 4) || 2000;
  for (let v = usdStep; v * 1e6 <= max; v += usdStep) g += `<text x="${X(v * 1e6)}" y="${H - 6}" font-size="12" fill="var(--mute)" text-anchor="middle">${fr(v)} M$</text><line x1="${X(v * 1e6)}" x2="${X(v * 1e6)}" y1="${T}" y2="${H - B}" stroke="var(--line)" stroke-dasharray="2 4"/>`;
  for (const b of bins) {
    if (!b.usd) continue;
    const mid = b.p0 + step / 2, up = b.p0 >= w.price, dn = b.p0 + step <= w.price;
    const col = up ? 'var(--bull)' : dn ? 'var(--bear)' : 'var(--mute)';
    g += `<rect x="${L}" y="${Y(b.p0 + step) + 0.5}" width="${Math.max(1, X(b.usd) - L)}" height="${bh}" fill="${col}" opacity="0.85" rx="1"/>`;
  }
  const yp = Y(w.price);
  g += `<line x1="${L}" x2="${W - R}" y1="${yp}" y2="${yp}" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${W - R}" y="${yp - 5}" font-size="12" fill="var(--ink)" text-anchor="end">Prix ${fr(w.price)} $</text>`;
  if (w.avg >= lo && w.avg <= hi) g += `<path d="M${L - 2},${Y(w.avg)} l-6,-5 v10 z" fill="var(--acc)"><title>Prix d'entrée moyen ${fr(w.avg)} $</title></path>`;
  g += `<rect x="0" y="0" width="${W}" height="${H}" fill="transparent" class="hit"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = g;
  const hit = svg.querySelector('.hit');
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), y = ((ev.touches?.[0] || ev).clientY - r.top) * (H / r.height);
    const v = lo + (1 - (y - T) / (H - T - B)) * (hi - lo), b = bins[Math.floor((v - lo) / step)];
    if (!b) { tip.style.display = 'none'; return; }
    const who = b.p0 >= w.price ? 'les longs sont en perte, les shorts en gain' : b.p0 + step <= w.price ? 'les shorts sont en perte, les longs en gain' : 'au niveau du prix';
    tip.style.display = 'block';
    tip.textContent = `${fr(b.p0)} – ${fr(b.p0 + step)} $ : ${b.btc ? `${fr(b.btc, b.btc < 10 ? 1 : 0)} BTC (${fr(b.usd / 1e6, 1)} M$) encore ouverts` : 'rien'} · ${who}`;
    tip.style.left = `${Math.min(Math.max(8, r.width / 2 - tip.offsetWidth / 2), r.width - tip.offsetWidth)}px`; tip.style.top = `${Math.max(4, (y / H) * r.height - 44)}px`;
  };
  hit.addEventListener('pointermove', move); hit.addEventListener('touchmove', move, { passive: true });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
  if (out > 0.02 * w.btc) $('pwinsum').insertAdjacentHTML('beforeend', `<p class="note" style="padding:0 var(--sp-2)">${fr(out)} BTC entrés à des prix extrêmes sont hors du graphique.</p>`);
}

// Zones de liquidité : murs d'ordres des carnets, relevés à chaque passage du job
const exNames = (ex) => Object.entries(ex).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${fr(v, v < 10 ? 1 : 0)}`).join(', ');
function renderBook() {
  const b = data.book;
  if (!b?.walls) { $('book').innerHTML = '<p class="note">Carnets d\'ordres pas encore relevés : ils le seront au prochain passage du job.</p>'; return; }
  const at = new Date(b.at);
  $('book').innerHTML = `<p class="note">Relevé du ${at.toLocaleDateString('fr-FR')} à ${at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}, prix ${fr(b.mid)} $. Ordres regroupés par tranches de ${fr(b.bin)} $ ; un mur contient au moins 3 fois une tranche normale (×, comparé plateforme par plateforme, car Kraken, OKX et Binance ne publient que quelques % de carnet autour du prix). « Durable » = vu à au moins 6 des ${b.passages} derniers relevés (environ 12 h sur 24 h).</p>
    <div class="scroll"><table><tr><th>Côté</th><th>Prix</th><th>Écart</th><th>Taille</th><th>Durée</th><th>Plateformes (BTC)</th></tr>${b.walls.map((w) => `<tr>
      <td class="${w.side === 'bid' ? 's1' : 's-1'}">${w.side === 'bid' ? 'Achat (support)' : 'Vente (résistance)'}</td><td class="nw">${fr(w.price)} $</td><td class="nw">${w.pct > 0 ? '+' : ''}${fr(w.pct, 1)} %</td>
      <td class="nw">${fr(w.btc)} BTC<br><small class="note">${fr(w.usd / 1e6, 1)} M$ · ×${fr(w.ratio, 1)}</small></td><td>${w.seen >= 6 ? '<b>Durable</b>' : 'Récent'}<br><small class="note">${w.seen} relevé${w.seen > 1 ? 's' : ''} / ${b.passages}</small></td><td><small>${esc(exNames(w.ex))}</small></td></tr>`).join('')}</table></div>
    <p class="note">Limites de la version gratuite : une photo toutes les 2 h, donc les ordres posés puis retirés entre deux photos (spoofing) passent inaperçus, et un mur peut disparaître avant que le prix l'atteigne. Profondeur lue : ${Object.entries(b.cover || {}).map(([k, c]) => `${k} ${fr(c.bas, 1)} % / +${fr(c.haut, 1)} %`).join(' · ')} (au-delà de ±15 % non compté).</p>`;
}

// GEX : exposition gamma des teneurs de marché (options Deribit et OKX), relevée à chaque passage du job
const musd = (v, full) => { const a = Math.abs(v); if (a < 500) return '0 $'; return `${v < 0 ? '−' : v > 0 && full ? '+' : ''}${a >= 1e9 ? fr(a / 1e9, 1) + ' Md' : a >= 1e6 ? fr(a / 1e6, a >= 1e7 ? 0 : 1) + ' M' : fr(a / 1e3) + ' k'} $`; };
const kusd = (v) => `${fr(v)} $`;
function gexReading(g) {
  const neg = g.total < 0, S = g.spot;
  const under = g.flip && S < g.flip, over = g.flip && S > g.flip;
  const lines = [];
  lines.push(neg
    ? `Les teneurs de marché sont en <b>gamma négatif</b> (${musd(g.total)}) : pour rester couverts, ils doivent <b>vendre quand le prix baisse et acheter quand il monte</b>. Ils amplifient donc les mouvements : une cassure peut aller vite et loin.`
    : `Les teneurs de marché sont en <b>gamma positif</b> (${musd(g.total, true)}) : pour rester couverts, ils <b>achètent les baisses et vendent les hausses</b>. Ils freinent les mouvements : le prix a tendance à rester dans une fourchette.`);
  if (g.flip) lines.push(`Seuil de bascule vers ${kusd(g.flip)} : ${under ? `le prix (${kusd(S)}) est <b>en dessous</b>, dans la zone où les mouvements s'accélèrent ; repasser au-dessus calmerait le marché.` : over ? `le prix (${kusd(S)}) est <b>au-dessus</b>, dans la zone amortie ; passer en dessous rendrait le marché plus nerveux.` : ''}`);
  // Niveaux clés : gros prix d'exercice les plus proches sous le prix, puis le suivant (cible possible en cas de cassure)
  const dn = g.below || [], up = g.above || [];
  const dT = g.downTarget, uT = g.upTarget;
  if (dn[0]) lines.push(`À la baisse, niveau clé : <b>${kusd(dn[0])}</b>. ${dT ? `S'il casse${neg ? ', les couvertures peuvent pousser vite' : ', le prochain gros niveau est'} vers <b>${kusd(dT)}</b> (plus gros paquet d'options en dessous).` : neg ? "S'il casse, pas d'autre gros niveau d'options juste en dessous : la baisse a moins de freins." : ''}`);
  if (up[0]) lines.push(`À la hausse, niveau clé : <b>${kusd(up[0])}</b>${uT ? `, puis ${kusd(uT)} s'il est franchi` : ''}.`);
  lines.push(neg
    ? `<b>Pour ton DCA :</b> garde ton rythme, et étage tes ordres limites plus bas${dT || g.putWall ? `, vers ${kusd(dT || g.putWall)}` : ''} : en gamma négatif, les mèches vers ces niveaux sont plus probables. Évite d'acheter d'un coup sur un rebond brutal.`
    : `<b>Pour ton DCA :</b> rien à changer ; peu de mèches attendues, des ordres limites proches du prix ont plus de chances d'être exécutés${g.putWall ? ` (support d'options vers ${kusd(g.putWall)})` : ''}.`);
  return lines;
}
function renderGex() {
  const g = data.gex;
  if (!g?.strikes) { $('gexsum').className = 'regime sx'; $('gexsum').innerHTML = '<div><div class="label">GEX</div><strong>Indisponible</strong></div><p>Options pas encore relevées : elles le seront au prochain passage du job.</p>'; $('gexsvg').innerHTML = ''; return; }
  const neg = g.total < 0, at = new Date(g.at);
  const pc = g.pct == null ? `historique en construction (${g.days} jour${g.days > 1 ? 's' : ''} sur 20 nécessaires)` : `plus bas que ${100 - g.pct} % des 90 derniers jours`;
  $('gexsum').className = `regime ${neg ? 's-1' : 's1'}`;
  $('gexsum').innerHTML = `<div><div class="label">GEX total</div><strong>${musd(g.total, true)}</strong><br><span class="chip ${neg ? 's-1' : 's1'}">${neg ? 'Accélérateur' : 'Amortisseur'}</span></div><p>${gexReading(g).join('<br>')}<br><small>Situation : ${esc(pc)}.</small></p>`;
  // Graphique en barres : GEX net par prix d'exercice, à ±20 % du prix
  const svg = $('gexsvg'), tip = $('gextip');
  // Regroupés par tranches rondes (environ 30 barres sur ±20 %), car les prix d'exercice sont espacés irrégulièrement
  const bin = [250, 500, 1000, 2000, 2500, 5000, 10000].find((b) => b >= g.spot * 0.4 / 32) || 10000;
  const bins = new Map();
  for (const x of g.strikes) {
    if (Math.abs(x[0] / g.spot - 1) > 0.2) continue;
    const k = Math.round(x[0] / bin) * bin, y = bins.get(k) || [k, 0, 0, 0, 0, 0];
    for (let i = 1; i < 6; i++) y[i] += x[i];
    bins.set(k, y);
  }
  const rows = [...bins.values()].sort((a, b) => a[0] - b[0]);
  const W = svg.clientWidth || 600, H = 300, L = 8, R = 70, T = 14, B = 24;
  let lo = Math.min(0, ...rows.map((x) => x[1])), hi = Math.max(0, ...rows.map((x) => x[1]));
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const k0 = g.spot * 0.8, k1 = g.spot * 1.2;
  const X = (k) => L + (k - k0) / (k1 - k0) * (W - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const bw = Math.max(2, Math.min(28, (X(k0 + bin) - X(k0)) * 0.7));
  let out = '';
  const gstep = 10 ** Math.floor(Math.log10((hi - lo) / 4)), gg = Math.ceil((hi - lo) / 4 / gstep) * gstep;
  for (let v = Math.ceil(lo / gg) * gg; v <= hi; v += gg) out += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"${v === 0 ? ' stroke-width="1.5"' : ''}/><text x="${W - R + 6}" y="${Y(v) + 4}" font-size="12" fill="var(--mute)">${musd(v)}</text>`;
  // Labels X : un montant rond tous les ~60 px
  const lstep = [500, 1000, 2000, 2500, 5000, 10000, 20000].find((s) => X(k0 + s) - X(k0) >= 56) || 20000;
  for (let k = Math.ceil(k0 / lstep) * lstep; k <= k1; k += lstep) out += `<text x="${X(k)}" y="${H - 6}" font-size="12" fill="var(--mute)" text-anchor="middle">${fr(k / 1000, k % 1000 ? 1 : 0)} k</text>`;
  for (const [k, v] of rows) out += `<rect x="${(X(k) - bw / 2).toFixed(1)}" y="${Math.min(Y(v), Y(0)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, Math.abs(Y(v) - Y(0))).toFixed(1)}" rx="2" fill="var(--${v < 0 ? 'bear' : 'bull'})" data-k="${k}"/>`;
  const vline = (k, color, dash, lab) => (k && k > k0 && k < k1 ? `<line x1="${X(k)}" x2="${X(k)}" y1="${T}" y2="${H - B}" stroke="${color}" stroke-width="1.5"${dash ? ` stroke-dasharray="${dash}"` : ''}><title>${lab} : ${fr(k)} $</title></line>` : '');
  out += vline(g.maxPain, 'var(--ma200)', '2 3', 'Max pain') + vline(g.flip, 'var(--acc)', '6 4', 'Seuil de bascule') + vline(g.spot, 'var(--ink)', '', 'Prix actuel');
  out += `<rect x="0" y="0" width="${W}" height="${H}" fill="transparent" class="hit"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = out;
  const hit = svg.querySelector('.hit');
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), x = ((ev.touches?.[0] || ev).clientX - r.left) * (W / r.width);
    const k = k0 + (x - L) / (W - L - R) * (k1 - k0);
    const row = rows.reduce((b, y) => (!b || Math.abs(y[0] - k) < Math.abs(b[0] - k) ? y : b), null);
    if (!row) return;
    tip.style.display = 'block'; tip.style.whiteSpace = 'normal'; tip.style.maxWidth = `${Math.min(340, r.width - 16)}px`;
    tip.innerHTML = `Prix d'exercice ${bin > 500 ? `${fr(row[0] - bin / 2)} à ${fr(row[0] + bin / 2)}` : fr(row[0])} $<br>GEX net ${musd(row[1], true)}<br>Calls ${musd(row[2], true)} · Puts ${musd(row[3], true)}<br>Open interest : ${fr(row[4])} BTC en calls, ${fr(row[5])} BTC en puts`;
    const px = (X(row[0]) / W) * r.width; tip.style.left = `${Math.max(8, Math.min(px - tip.offsetWidth / 2, r.width - tip.offsetWidth - 8))}px`; tip.style.top = '36px';
  };
  hit.addEventListener('pointermove', move); hit.addEventListener('touchmove', move, { passive: true });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
  const dt = (iso, h) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', ...(h ? { hour: '2-digit', minute: '2-digit' } : {}) });
  $('gexnote').innerHTML = `Relevé du ${at.toLocaleDateString('fr-FR')} à ${at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}, prix ${fr(g.spot)} $, options à moins de 90 jours. Open interest lu : ${Object.entries(g.oiBtc).map(([k, v]) => `${esc(k)} ${fr(v)} BTC`).join(' · ')}.`
    + `${g.maxPain ? ` Max pain de l'échéance du ${dt(g.maxPainDate)} : <b>${fr(g.maxPain)} $</b> (${g.maxPain > g.spot ? '+' : ''}${fr((g.maxPain / g.spot - 1) * 100, 1)} % du prix)${Math.abs(g.maxPain / g.spot - 1) > 0.15 ? " : très loin du prix, car beaucoup de ces options ont été achetées quand le bitcoin cotait ailleurs ; ce repère compte peu aujourd'hui" : ''}.` : ''}`
    + ` Prochaine échéance : ${dt(g.nextExpiry, true)} ; elle porte ${g.nextShare} % du gamma, qui disparaît à ce moment-là (le paysage peut alors changer).`;
  $('gexhelp').innerHTML = `<ul class="note">
    <li><b>Qui sont les teneurs de marché ?</b> Les professionnels qui vendent les options aux autres sur Deribit et OKX. Ils ne veulent pas parier sur le prix : ils se couvrent en achetant ou vendant des BTC au fil des mouvements. Ce sont ces achats et ventes forcés que le GEX mesure.</li>
    <li><b>Ce que dit le chiffre :</b> le montant de BTC (en dollars) qu'ils doivent acheter ou vendre si le prix bouge de 1 %. −50 M$ veut dire : si le prix baisse de 1 %, ils doivent vendre environ 50 M$ de BTC, ce qui pousse encore à la baisse.</li>
    <li><b>GEX positif (barres vertes) = amortisseur.</b> Ils achètent quand ça baisse et vendent quand ça monte : le prix est souvent « aimanté » par les gros prix d'exercice et reste dans une fourchette. Volatilité plutôt faible.</li>
    <li><b>GEX négatif (barres rouges) = accélérateur.</b> Ils vendent quand ça baisse et achètent quand ça monte : les mouvements s'auto-entretiennent. Si un niveau important casse, le prix peut aller vite jusqu'au gros niveau suivant (ton exemple : casser 44 000 $ peut ouvrir la route vers 40 000 $ s'il y a là un gros paquet de puts). Volatilité plutôt forte, dans les deux sens : les rebonds aussi peuvent être brutaux.</li>
    <li><b>Seuil de bascule :</b> le prix où le GEX total changerait de signe. Au-dessus, marché plutôt calme ; en dessous, plutôt nerveux.</li>
    <li><b>Max pain :</b> le prix où les acheteurs d'options perdraient le plus à l'échéance. Le prix s'en rapproche parfois juste avant l'échéance, mais ce n'est pas une cible garantie.</li>
    <li><b>Limites :</b> on suppose que les teneurs de marché ont acheté les calls et vendu les puts (c'est le cas le plus courant, mais pas toujours). Les options des ETF (IBIT), du CME, de Bybit et de Binance ne sont pas comptées (Deribit et OKX en détiennent l'essentiel parmi les plateformes crypto). Le paysage change à chaque échéance (chaque vendredi à 9 h, heure de Paris, et surtout en fin de mois). Le GEX dit <b>comment</b> le prix risque de bouger, pas <b>dans quel sens</b>.</li>
  </ul>`;
  $('gextable').innerHTML = `<table><tr><th>Prix d'exercice</th><th>Écart</th><th>GEX net</th><th>Calls</th><th>Puts</th><th>Open interest (BTC)</th></tr>${g.strikes.filter((x) => x[4] + x[5] >= 1).map((x) => `<tr><td class="nw">${fr(x[0])} $</td><td class="nw">${x[0] > g.spot ? '+' : ''}${fr((x[0] / g.spot - 1) * 100, 1)} %</td><td class="nw ${x[1] < 0 ? 's-1' : 's1'}">${musd(x[1], true)}</td><td class="nw">${musd(x[2], true)}</td><td class="nw">${musd(x[3], true)}</td><td class="nw">${fr(x[4])} C · ${fr(x[5])} P</td></tr>`).join('')}</table>`;
}

// Dernières alertes notées par le job (envoyées sur Telegram si les secrets sont configurés)
function renderAlerts() {
  const log = alerts?.log || [];
  $('alertlog').innerHTML = `${alerts?.telegramOk ? '<p class="note">Telegram connecté : chaque alerte est envoyée sur ton téléphone.</p>' : '<p class="note">Telegram pas encore connecté : les alertes sont seulement listées ici.</p>'}
    ${log.length ? `<div class="scroll"><table><tr><th>Date</th><th>Alerte</th></tr>${log.slice(0, 15).map((x) => `<tr><td>${new Date(x.at).toLocaleString('fr-FR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${esc(x.text)}</td></tr>`).join('')}</table></div>` : '<p class="note">Aucune alerte pour l\'instant.</p>'}
    <p class="note">Alertes suivies : changement de zone d'une jauge, flux ETF d'au moins 500 M$ sur un jour, Fear &amp; Greed sous 10, MVRV au-dessus de 3,5, funding extrême, vente de Strategy ou achat de plus de 10 000 BTC, baisse d'IBIT d'au moins 1 % sur un jour, prix à moins de 2 % d'un mur durable, décision de taux de la Fed, changement du régime de liquidité macro, prix qui passe sous le prix réalisé ou repasse au-dessus, prix sous le coût de production des mineurs, début et fin de capitulation des mineurs (Hash Ribbons), source de données en panne depuis plus de 24 h et son retour. Seuils réglables dans scripts/alerts-config.json ; une seule alerte tant que la situation ne change pas.</p>`;
}

// Aide au DCA : multiplicateur de la semaine et trois niveaux d'ordres limites
const xTxt = (x) => fr(x, x % 1 ? 2 : 0).replace(/(,\d)0$/, '$1');
function renderPlan(ev) {
  const plan = dcaPlan(ev, cfg), orders = orderLevels(data), p = data.price?.last;
  const fl = floorsReading(data);
  // Confirmation par les planchers historiques (ils ne comptent pas dans la jauge : même famille que le MVRV)
  const conf = fl.label === 'Indisponible' ? '' : `<p>Planchers historiques : ${fl.n} repère${fl.n > 1 ? 's' : ''} touché${fl.n > 1 ? 's' : ''} sur ${fl.of}${plan && plan.x > 1 ? (fl.n >= 2 ? ' : ils confirment la zone d\'achat.' : ' : pas encore de confirmation par les planchers, garde une partie de ta réserve.') : '.'}</p>`;
  const rp = plan ? reservePlan(plan.x, budget, data) : null;
  const cur = (v) => `${fr(v)} €`;
  const res = !plan ? '' : !rp
    ? `<p><b>Ta réserve :</b> indique ton DCA habituel et ta réserve pour savoir combien de temps tu peux tenir ce rythme.</p>`
    : plan.x <= 1 ? `<p><b>Ta réserve :</b> rien à puiser cette semaine (${cur(rp.amount)} au rythme ×${xTxt(plan.x)}).</p>`
    : `<p><b>Ta réserve :</b> ×${xTxt(plan.x)} = ${cur(rp.amount * plan.x)} cette semaine, dont ${cur(rp.extra)} pris sur la réserve. À ce rythme, ta réserve de ${cur(rp.reserve)} tient <b>${fr(rp.weeks)} semaines</b>.
      ${rp.weeks < rp.left ? `Le plus long passage sous le prix réalisé depuis 2013 a duré ${fr(rp.longest / 30.4)} mois${rp.ongoing ? ' (il en resterait environ ' + fr(rp.left / 4.35) + ' si celui-ci dure autant)' : ''} : pour tenir jusque-là, vise plutôt <b>×${xTxt(rp.xUse)}</b>.` : 'Elle tient plus longtemps que le plus long passage sous le prix réalisé depuis 2013 : rythme tenable.'}</p>`;
  $('plan').innerHTML = !plan ? '' : `<div><h3>DCA de la semaine</h3><div class="x">×${xTxt(plan.x)}</div>
    <p>ton montant habituel : ${esc(plan.why)} (opportunité ${signedTxt(ev.opp)}).</p>${conf}${res}
    <p class="budget"><label>DCA habituel par semaine (€) <input type="number" min="0" step="10" id="bAmount" value="${esc(budget.amount ?? '')}"></label>
    <label>Réserve disponible (€) <input type="number" min="0" step="100" id="bReserve" value="${esc(budget.reserve ?? '')}"></label>
    <small>Gardés dans ce navigateur seulement.</small></p>
    <p>Règle : ×2 à partir de +80, ×1,5 à partir de +50, ×1 entre −50 et +50, ×0,75 jusqu'à −80, ×0,5 en dessous.</p></div>
    <div><h3>Ordres d'achat limites étagés</h3><ol>${orders.map((o) => `<li><b>${fr(o.v)} $</b> (${fr(o.pct, 1)} %) · ${esc(o.name)}</li>`).join('')}</ol>
    <p>Supports sous le prix actuel (${p ? fr(p) : '–'} $), complétés par les creux habituels à 30 jours pour la volatilité du moment (voir la carte Volatilité 30 j). Par exemple : un tiers de ton budget d'ordres sur chaque niveau. La jauge Tendance ne dit pas jusqu'où le prix va baisser : la volatilité le dit mieux.</p></div>`;
  for (const id of ['bAmount', 'bReserve']) $(id).addEventListener('change', () => {
    budget = { amount: +$('bAmount').value || null, reserve: $('bReserve').value === '' ? null : +$('bReserve').value };
    try { localStorage.setItem(BUDGET_KEY, JSON.stringify(budget)); } catch (e) { /* pas de stockage */ }
    renderPlan(ev);
  });
  const { levels } = keyLevels(data);
  $('levels').innerHTML = `<table><tr><th>Niveau</th><th>Prix</th><th>Écart</th><th>Ce que c'est</th></tr>${levels.map((l) => `<tr><td>${esc(l.name)}</td><td>${fr(l.v)} $</td><td>${p ? (l.v > p ? '+' : '') + fr((l.v / p - 1) * 100, 1) + ' %' : '–'}</td><td>${esc(l.about)}</td></tr>`).join('')}</table>
    <p class="note">Au-dessus du prix : résistances (beaucoup d'acteurs y retrouveraient leur mise). En dessous : supports.</p>`;
}

// Jauge de prévision : modèle entraîné par le job (model.json), appliqué aux données du jour
function renderPrediction() {
  const pr = predict(data, model);
  if (!pr) { $('pscore').textContent = '–'; $('plabel').textContent = ''; $('pcoverage').textContent = "Le modèle n'a pas encore été entraîné : il le sera au prochain passage du job."; return; }
  const pc = Math.round(pr.p * 100);
  $('pscore').textContent = `${pc} %`;
  // Test 2017-2026 : seules les prévisions de 60 % ou plus se sont vérifiées (≈ 72 % de hausses). Sous 60 %, le résultat
  // est proche du hasard ou instable selon les années : la page dit alors « Pas de signal » au lieu d'afficher une pente.
  const nb = model.validation?.global?.parNiveau?.find((b) => b.name === 'Plus de 60 %');
  $('plabel').textContent = pc >= 60 ? 'Plutôt haussière' : 'Pas de signal';
  $('plabel').className = pc >= 60 ? 's1' : 'sx';
  $('pneedle').style.left = `${pc}%`;
  const v = model.validation?.global;
  $('pcoverage').textContent = v ? `${pc >= 60 ? `Quand le modèle a dit 60 % ou plus, le prix était plus haut 90 jours après dans ${nb?.hausseObservee != null ? fr(nb.hausseObservee, 0) : '–'} % des cas.` : `Sous 60 %, le modèle ne s'est pas montré fiable sur le passé : ce chiffre ne doit pas guider tes achats.`} Testé sans tricher sur ${model.validation.periode} (chaque année prédite avec un modèle qui ne la connaissait pas).` : '';
  const levels = (v?.parNiveau || []).map((b) => `<tr><td>${esc(b.name)}</td><td>${fr(b.jours)}</td><td>${b.hausseObservee == null ? '–' : fr(b.hausseObservee, 0) + ' %'}</td><td>${b.rendementMoyen == null ? '–' : (b.rendementMoyen > 0 ? '+' : '') + fr(b.rendementMoyen, 1) + ' %'}</td></tr>`).join('');
  $('pwhy').innerHTML = `<p class="note">Ce qui pèse le plus aujourd'hui (vers la hausse ▲ ou la baisse ▼) :</p>
    <ul>${pr.parts.slice(0, 5).map((x) => `<li>${x.ctb >= 0 ? '▲' : '▼'} ${esc(x.name)}${x.missing ? ' (donnée absente)' : ''}</li>`).join('')}</ul>
    <p class="note">Ce qui s'est passé ensuite, selon le niveau de la prévision (test ${esc(model.validation?.periode || '')}) :</p>
    <div class="scroll"><table><tr><th>Prévision</th><th>Jours</th><th>Hausse à 90 j</th><th>Rendement moyen à 90 j</th></tr>${levels}</table></div>
    <p class="note">AUC ${v?.auc ?? '–'} (0,5 = hasard, 1 = parfait). Le passé ne garantit pas l'avenir : à utiliser comme un indice parmi d'autres.</p>`;
}

// Historique des deux jauges : passé recalculé par le backtest, puis valeurs relevées par le job
function renderHistory() {
  const live = data.scoreHistory || [], liveO = data.oppHistory || [];
  const first = live[0]?.[0] || '9999';
  const past = (backtest?.serie || []).filter((x) => x[0] < first);
  // Moyenne glissante sur 7 jours : lisse le bruit quotidien (Fear & Greed surtout)
  const smooth = (s) => s.filter((x) => x[1] != null).map((x, i, a) => { const w = a.slice(Math.max(0, i - 6), i + 1); return [x[0], Math.round(w.reduce((t, y) => t + y[1], 0) / w.length)]; });
  const dir = smooth([...past.map((x) => [x[0], x[1]]), ...live]), opp = smooth([...past.map((x) => [x[0], x[2]]), ...liveO]);
  $('histnote').textContent = past.length
    ? `Avant le ${new Date(first + 'T12:00').toLocaleDateString('fr-FR')} : jauges recalculées par le test sur le passé, avec les seuls indicateurs dont l'historique est gratuit (sans ETF, funding, open interest ni dominance). Ensuite : valeurs relevées chaque jour. Courbes lissées sur 7 jours.`
    : "Valeurs relevées chaque jour depuis la mise en ligne. Le passé recalculé s'affichera après le premier test sur le passé.";
  lineChart('hsvg', 'htip', [
    { name: 'Tendance', color: 'var(--ink)', pts: dir },
    { name: 'Opportunité', color: 'var(--acc)', pts: opp },
  ], (v) => (v > 0 ? '+' : '') + fr(v), Date.now() - 3 * 365 * 864e5, { lo: -100, hi: 100, grid: 50 });
}

function renderEtf(ev) {
  const days = (data.etf?.days || []).slice(-15);
  const max = Math.max(1, ...days.map((x) => Math.abs(x[1])));
  const sum5 = days.slice(-5).reduce((a, x) => a + x[1], 0);
  $('etfnote').textContent = days.length ? `Flux net quotidien en millions de dollars, source ${data.etf.source}. Somme des 5 derniers jours : ${money(sum5)}.` : 'Flux ETF indisponibles.';
  $('etf').innerHTML = days.map(([d, v]) => {
    const h = (Math.abs(v) / max) * 100, lab = new Date(d + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'numeric' });
    return `<div title="${esc(lab)} : ${esc(money(v))}"><span class="up">${v > 0 ? `<i style="height:${h}%"></i>` : ''}</span><span class="dn">${v < 0 ? `<i style="height:${h}%"></i>` : ''}</span><small>${esc(lab)}</small></div>`;
  }).join('');
}

function renderSettings(ev) {
  $('wtable').innerHTML = `<tr><th>Indicateur</th><th>Bloc</th><th>Poids</th></tr>` + ev.rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(BLOCKS.find((b) => b.id === r.block).name)}</td><td><input type="number" min="0" max="100" step="1" data-w="${r.id}" value="${r.w}" aria-label="Poids ${esc(r.name)}"></td></tr>`).join('');
  $('bullAt').value = cfg.bullAt; $('bearAt').value = cfg.bearAt;
}

$('save').addEventListener('click', () => {
  for (const el of document.querySelectorAll('[data-w]')) cfg.ind[el.dataset.w] = { ...(cfg.ind[el.dataset.w] || {}), w: Math.max(0, +el.value || 0) };
  cfg.bullAt = +$('bullAt').value; cfg.bearAt = +$('bearAt').value;
  try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { /* pas de stockage : réglages pour cette visite */ }
  render();
});
$('reset').addEventListener('click', () => { cfg = structuredClone(DEFAULTS); try { localStorage.removeItem(KEY); } catch (e) { /* rien */ } render(); });

// Graphique prix + MM50 + MM200
function drawPrice() {
  const svg = $('psvg'), tip = $('ptip');
  const all = data.price?.closes || [];
  if (all.length < 2) { svg.innerHTML = ''; return; }
  const ma = (n) => all.map((_, i) => (i + 1 >= n ? all.slice(i + 1 - n, i + 1).reduce((a, x) => a + x[1], 0) / n : null));
  const m50 = ma(50), m200 = ma(200), k = Math.max(0, all.length - 365);
  // Niveaux clés : prix réalisé (prix / MVRV), prix moyens de Strategy et d'IBIT (dernier connu à chaque date)
  const mv = new Map(data.mvrv?.series || []);
  const stepAt = (s, idx) => { let j = -1; return (dt) => { if (!s) return null; while (j + 1 < s.length && s[j + 1][0] <= dt) j++; return j >= 0 ? s[j][idx] : null; }; };
  const mstrAt = stepAt(data.holders?.mstr?.series, 2), ibitAt = stepAt(data.holders?.ibit?.series?.filter((x) => x[2]), 2);
  const pts = all.slice(k).map((x, i) => ({ d: x[0], p: x[1], a: m50[k + i], b: m200[k + i], r: mv.get(x[0]) ? x[1] / mv.get(x[0]) : null, s: mstrAt(x[0]), i: ibitAt(x[0]) }));
  const W = svg.clientWidth || 600, H = 300, L = 8, R = 62, T = 10, B = 24;
  const vals = pts.flatMap((x) => [x.p, x.a, x.b, x.r, x.s, x.i]).filter((v) => v != null);
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const X = (i) => L + (i / (pts.length - 1)) * (W - L - R), Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const path = (key) => pts.map((x, i) => (x[key] == null ? null : `${X(i).toFixed(1)},${Y(x[key]).toFixed(1)}`)).filter(Boolean).map((s, i) => (i ? 'L' : 'M') + s).join('');
  const step = 10 ** Math.floor(Math.log10((hi - lo) / 4)); const g = Math.ceil((hi - lo) / 4 / step) * step;
  let grid = '';
  for (let v = Math.ceil(lo / g) * g; v < hi; v += g) grid += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${W - R + 6}" y="${Y(v) + 4}" font-size="12" fill="var(--mute)">${fr(v / 1000)} k</text>`;
  const months = pts.map((x, i) => [x.d, i]).filter(([d], i) => i && d.slice(8) === '01' && +d.slice(5, 7) % 3 === 1);
  grid += months.map(([d, i]) => `<text x="${X(i)}" y="${H - 6}" font-size="12" fill="var(--mute)" text-anchor="middle">${new Date(d + 'T12:00').toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' })}</text>`).join('');
  let cross = null;
  for (let i = 1; i < all.length; i++) if (m50[i - 1] && m200[i - 1] && m50[i] && m200[i] && Math.sign(m50[i] - m200[i]) !== Math.sign(m50[i - 1] - m200[i - 1])) cross = { d: all[i][0], gold: m50[i] > m200[i], i: i - k };
  $('cross').textContent = cross ? `Dernier croisement : ${cross.gold ? 'golden cross (MM50 passe au-dessus de la MM200)' : 'death cross (MM50 passe sous la MM200)'} le ${new Date(cross.d + 'T12:00').toLocaleDateString('fr-FR')}.` : (m200.at(-1) ? `Pas de croisement MM50 / MM200 sur la période : MM50 ${m50.at(-1) > m200.at(-1) ? 'au-dessus' : 'en dessous'} de la MM200.` : '');
  if (cross && cross.i >= 0) grid += `<line x1="${X(cross.i)}" x2="${X(cross.i)}" y1="${T}" y2="${H - B}" stroke="var(--acc)" stroke-width="1.5"/><text x="${X(cross.i) + 4}" y="${T + 12}" font-size="12" fill="var(--acc)">${cross.gold ? 'golden cross' : 'death cross'}</text>`;
  // Murs d'ordres actuels : traits sur la droite du graphique (épaisseur selon la taille, plein si durable)
  const wx = X(Math.max(0, pts.length - 1 - 45));
  const walls = (data.book?.walls || []).filter((w) => w.price > lo && w.price < hi).map((w) => `<line x1="${wx}" x2="${W - R}" y1="${Y(w.price)}" y2="${Y(w.price)}" stroke="var(--${w.side === 'bid' ? 'bull' : 'bear'})" stroke-width="${Math.min(7, 1.5 + w.ratio / 3).toFixed(1)}" stroke-opacity="${w.seen >= 6 ? 0.9 : 0.45}"${w.seen >= 6 ? '' : ' stroke-dasharray="4 3"'}><title>${w.side === 'bid' ? 'Mur d\'achat' : 'Mur de vente'} ${fr(w.btc)} BTC à ${fr(w.price)} $</title></line>`).join('');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `${grid}<path d="${path('b')}" fill="none" stroke="var(--ma200)" stroke-width="2"/><path d="${path('a')}" fill="none" stroke="var(--ma50)" stroke-width="2"/><path d="${path('r')}" fill="none" stroke="var(--real)" stroke-width="1.5" stroke-dasharray="5 3"/><path d="${path('s')}" fill="none" stroke="var(--mstr)" stroke-width="1.5" stroke-dasharray="5 3"/><path d="${path('i')}" fill="none" stroke="var(--ibit)" stroke-width="1.5" stroke-dasharray="5 3"/><path d="${path('p')}" fill="none" stroke="var(--ink)" stroke-width="2"/>${walls}<line id="xh" y1="${T}" y2="${H - B}" stroke="var(--mute)" stroke-dasharray="3 3" visibility="hidden"/><circle id="xd" r="4" fill="var(--acc)" stroke="var(--card)" stroke-width="2" visibility="hidden"/><rect x="0" y="0" width="${W}" height="${H}" fill="transparent" id="hit"/>`;
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), x = ((ev.touches?.[0] || ev).clientX - r.left) * (W / r.width);
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((x - L) / (W - L - R)) * (pts.length - 1)))), q = pts[i];
    for (const id of ['xh', 'xd']) svg.querySelector('#' + id).setAttribute('visibility', 'visible');
    svg.querySelector('#xh').setAttribute('x1', X(i)); svg.querySelector('#xh').setAttribute('x2', X(i));
    svg.querySelector('#xd').setAttribute('cx', X(i)); svg.querySelector('#xd').setAttribute('cy', Y(q.p));
    tip.style.display = 'block';
    tip.textContent = `${new Date(q.d + 'T12:00').toLocaleDateString('fr-FR')} · ${fr(q.p)} $ · MM50 ${q.a ? fr(q.a) : '–'} · MM200 ${q.b ? fr(q.b) : '–'}${q.r ? ` · réalisé ${fr(q.r)}` : ''}${q.s ? ` · Strategy ${fr(q.s)}` : ''}${q.i ? ` · IBIT ${fr(q.i)}` : ''}`;
    const px = (X(i) / W) * r.width; tip.style.left = `${Math.min(Math.max(8, px - tip.offsetWidth / 2), r.width - tip.offsetWidth)}px`; tip.style.top = '36px';
  };
  const hit = svg.querySelector('#hit');
  hit.addEventListener('pointermove', move); hit.addEventListener('touchmove', move, { passive: true });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; for (const id of ['xh', 'xd']) svg.querySelector('#' + id).setAttribute('visibility', 'hidden'); });
}
// Graphique générique : plusieurs séries [[date, valeur]] sur un axe de dates commun
function lineChart(svgId, tipId, lines, fmtY, from, fixed) {
  const svg = $(svgId), tip = $(tipId);
  const t = (dt) => Date.parse(dt + 'T12:00Z');
  lines = lines.map((l) => ({ ...l, pts: (l.pts || []).filter((p) => p[1] != null && t(p[0]) >= from) })).filter((l) => l.pts.length);
  if (!lines.length) { svg.innerHTML = `<text x="16" y="40" fill="var(--mute)" font-size="14">Pas encore de données</text>`; return; }
  const W = svg.clientWidth || 600, H = 300, L = 8, R = 70, T = 10, B = 24;
  const t0 = Math.min(...lines.flatMap((l) => l.pts.map((p) => t(p[0])))), t1 = Math.max(...lines.flatMap((l) => l.pts.map((p) => t(p[0]))));
  // Échelle logarithmique en option (fixed.log) : utile pour comparer des prix de 200 $ à 100 000 $
  const lg = fixed?.log ? (v) => Math.log10(Math.max(v, 1e-9)) : (v) => v;
  lines = lines.map((l) => ({ ...l, pts: fixed?.log ? l.pts.filter((p) => p[1] > 0) : l.pts }));
  const vals = lines.flatMap((l) => l.pts.map((p) => lg(p[1])));
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1; lo -= pad; hi += pad;
  if (fixed && !fixed.log) { lo = fixed.lo; hi = fixed.hi; }
  const X = (ms) => L + (t1 > t0 ? (ms - t0) / (t1 - t0) : 0.5) * (W - L - R), Y = (v) => T + (1 - (lg(v) - lo) / (hi - lo)) * (H - T - B);
  let out = '';
  const gridLine = (v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${W - R + 6}" y="${Y(v) + 4}" font-size="12" fill="var(--mute)">${fmtY(v)}</text>`;
  if (fixed?.log) {
    const ticks = [];
    for (let e = Math.floor(lo); e <= Math.ceil(hi); e++) for (const m of [1, 2, 5]) { const v = m * 10 ** e; if (lg(v) >= lo && lg(v) <= hi) ticks.push(v); }
    for (const v of ticks.length > 8 ? ticks.filter((v) => String(v)[0] === '1') : ticks) out += gridLine(v);
  } else {
    const step = 10 ** Math.floor(Math.log10((hi - lo) / 4)); const g = fixed?.grid || Math.ceil((hi - lo) / 4 / step) * step;
    for (let v = Math.ceil(lo / g) * g; v <= hi; v += g) out += gridLine(v);
  }
  // Labels de l'axe X : pas de 1, 2, 3, 6 ou 12 mois selon la largeur, pour qu'ils ne se chevauchent pas
  const perMonth = (W - L - R) / Math.max(1, (t1 - t0) / (30.44 * 864e5));
  const mstep = [1, 2, 3, 6, 12].find((k) => k * perMonth >= 64) || 12;
  for (let m = new Date(t0); m.getTime() <= t1; m.setUTCMonth(m.getUTCMonth() + 1, 1)) {
    if (m.getTime() < t0 || m.getUTCMonth() % mstep) continue;
    const x = X(m.getTime());
    if (x < L + 22 || x > W - R - 10) continue;
    const lab = mstep >= 12 ? String(m.getUTCFullYear()) : m.toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' });
    out += `<text x="${x}" y="${H - 6}" font-size="12" fill="var(--mute)" text-anchor="middle">${lab}</text>`;
  }
  for (const l of lines) {
    const d = l.pts.map((p, i) => `${i ? 'L' : 'M'}${X(t(p[0])).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
    out += `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="${l.width || 2}"${l.dash ? ' stroke-dasharray="6 4"' : ''}/>`;
    if (l.pts.length === 1) out += `<circle cx="${X(t(l.pts[0][0]))}" cy="${Y(l.pts[0][1])}" r="4" fill="${l.color}"/>`;
  }
  out += `<line class="xh" y1="${T}" y2="${H - B}" stroke="var(--mute)" stroke-dasharray="3 3" visibility="hidden"/><rect x="0" y="0" width="${W}" height="${H}" fill="transparent" class="hit"/>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = out;
  const xh = svg.querySelector('.xh'), hit = svg.querySelector('.hit');
  const near = (pts, ms) => { let b = null; for (const p of pts) if (t(p[0]) <= ms) b = p; return b; };
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), x = ((ev.touches?.[0] || ev).clientX - r.left) * (W / r.width);
    const ms = t0 + ((x - L) / (W - L - R)) * (t1 - t0);
    xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
    const parts = lines.map((l) => { const p = near(l.pts, ms); return p ? `${l.name} ${fmtY(p[1], true)}` : null; }).filter(Boolean);
    tip.style.display = 'block';
    tip.textContent = `${new Date(Math.min(ms, t1)).toLocaleDateString('fr-FR')} · ${parts.join(' · ')}`;
    const px = (x / W) * r.width; tip.style.left = `${Math.min(Math.max(8, px - tip.offsetWidth / 2), r.width - tip.offsetWidth)}px`; tip.style.top = '36px';
  };
  hit.addEventListener('pointermove', move); hit.addEventListener('touchmove', move, { passive: true });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; xh.setAttribute('visibility', 'hidden'); });
}

// Strategy et IBIT : avoirs, prix moyen d'achat, tendance sur 30 jours
function renderHolders() {
  const h = data.holders || {}, price = data.price?.last;
  const closes = data.price?.closes || [];
  const from = Date.now() - 365 * 864e5;
  const ago = (s, days) => { const lim = Date.parse(s.at(-1)[0]) - days * 864e5; let b = null; for (const p of s) if (Date.parse(p[0]) <= lim) b = p; return b; };
  const card = (name, x, about) => {
    const s = x?.series || [];
    if (!s.length) return `<div class="ind"><div class="top"><h4>${esc(name)}</h4><span class="chip sx">Sans donnée</span></div><div class="v">indisponible</div><p>${esc(about)}</p></div>`;
    const [dt, btc, cost] = s.at(-1), old = ago(s, 30);
    const dd = old ? btc - old[1] : null, ddp = old ? (btc / old[1] - 1) * 100 : null;
    const [cls, txt] = ddp == null ? ['sx', 'Historique en cours'] : ddp > 0.5 ? ['s1', 'Accumule'] : ddp < -2 ? ['s-1', 'Vend fortement'] : ddp < -0.5 ? ['s-1', 'Vend'] : ['s0', 'Stable'];
    const gap = cost && price ? (price / cost - 1) * 100 : null;
    return `<div class="ind"><div class="top"><h4>${esc(name)}</h4><span class="chip ${cls}">${txt}</span></div>
      <div class="v">${fr(btc)} BTC</div><p>${esc(about)}</p>
      <p>Au ${new Date(dt + 'T12:00').toLocaleDateString('fr-FR')}${dd != null ? ` · ${dd > 0 ? '+' : ''}${fr(dd)} BTC sur 30 j (${ddp > 0 ? '+' : ''}${fr(ddp, 1)} %)` : ''}</p>
      <p>${cost ? `Prix moyen d'achat ${fr(cost)} $ · prix actuel ${gap >= 0 ? 'au-dessus' : 'en dessous'} de ${fr(Math.abs(gap), 1)} %${gap < 0 ? ' (en perte latente)' : ''}` : "Prix moyen d'achat indisponible pour l'instant (historique des achats incomplet)"}</p>
      ${ddp != null && ddp < -2 ? `<p class="alert">Vente importante : ${fr(dd)} BTC en 30 jours</p>` : ''}<p>Source : ${esc(x.source)}</p></div>`;
  };
  $('holders').innerHTML = card('Strategy (MSTR)', h.mstr, "Société cotée de Michael Saylor, premier détenteur d'entreprise ; avoirs publiés à chaque achat (formulaire 8-K).")
    + card('IBIT (BlackRock)', h.ibit, "Premier ETF bitcoin au comptant. Son prix moyen est estimé : flux nets cumulés divisés par les BTC détenus, c'est-à-dire le coût moyen des investisseurs de l'ETF.");
  // Prix moyen de Strategy : en escalier, prolongé jusqu'au dernier jour de prix
  const mstr = h.mstr?.series || [], ibit = h.ibit?.series || [];
  const stepLine = (s, idx) => { if (!s.length) return []; const out = []; let k = -1; for (const [dt] of closes) { while (k + 1 < s.length && s[k + 1][0] <= dt) k++; if (k >= 0 && s[k][idx] != null) out.push([dt, s[k][idx]]); } return out; };
  const kfmt = (v) => `${fr(v / 1000)} k`;
  lineChart('hcost', 'hcosttip', [
    { name: 'Prix', color: 'var(--ink)', pts: closes },
    { name: 'Strategy', color: 'var(--mstr)', pts: stepLine(mstr, 2) },
    { name: 'IBIT', color: 'var(--ibit)', pts: ibit.map((p) => [p[0], p[2]]) },
  ], (v, full) => (full ? `${fr(v)} $` : kfmt(v)), from);
  lineChart('hbtc', 'hbtctip', [
    { name: 'Strategy', color: 'var(--mstr)', pts: stepLine(mstr, 1) },
    { name: 'IBIT', color: 'var(--ibit)', pts: ibit.map((p) => [p[0], p[1]]) },
  ], (v, full) => (full ? `${fr(v)} BTC` : kfmt(v)), from);
  $('holdersnote').textContent = "Strategy : historique complet de ses achats. IBIT : nombre de BTC relevé chaque jour sur le site d'iShares (l'historique se construit depuis la mise en ligne) ; prix moyen estimé avec les flux nets cumulés publiés par SoSoValue. Une baisse rapide des BTC détenus signale des ventes ou des retraits massifs.";
}

document.addEventListener('click', (e) => { const b = e.target.closest('[data-pwin]'); if (b && data) { posWin = +b.dataset.pwin; renderLeverage(); } });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-frange]'); if (b && data) { floorRange = b.dataset.frange; renderFloors(); } });
const ro = new ResizeObserver(() => { if (!data) return; drawPrice(); renderHolders(); renderHistory(); renderLiquidity(); renderFloors(); renderLeverage(); renderGex(); }); ro.observe($('psvg'));

(async () => {
  if (window.SAMPLE_DATA) {
    data = window.SAMPLE_DATA;
    $('sample').hidden = false;
    $('sample').textContent = data.sampleNote || '';
  } else {
    try { data = await fetch('data.json', { cache: 'no-store' }).then((r) => r.json()); }
    catch (e) { $('title').textContent = 'Données indisponibles'; $('meta').textContent = 'data.json introuvable : le job de mise à jour a-t-il tourné ?'; return; }
    [backtest, model, alerts] = await Promise.all(['backtest.json', 'model.json', 'alerts.json'].map((f) => fetch(f, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
    render();
    await addBinance(data);
  }
  render();
})();
