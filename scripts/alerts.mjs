// Alertes Telegram : compare les données du dernier passage à l'état mémorisé et n'envoie que les nouveautés.
// Secrets GitHub : TELEGRAM_BOT_TOKEN et TELEGRAM_CHAT_ID. Sans eux, les alertes sont seulement notées dans site/alerts.json.
// Usage : node scripts/alerts.mjs
import { readFile, writeFile } from 'node:fs/promises';
import { DEFAULTS, blendFunding, money, liquidityRegime } from '../site/score.js';

const read = (f, def) => readFile(new URL(f, import.meta.url), 'utf8').then(JSON.parse).catch(() => def);
const cfg = await read('./alerts-config.json', {});
const d = await read('../site/data.json', null);
const out = await read('../site/alerts.json', { state: {}, log: [] });
if (!d) { console.error('data.json absent'); process.exit(0); }
const st = out.state;
const fr = (x, n = 0) => Number(x).toLocaleString('fr-FR', { maximumFractionDigits: n, minimumFractionDigits: n });
const signed = (x) => (x > 0 ? '+' : '') + x;
const msgs = [];

// Condition avec réarmement : alerte quand elle devient vraie, puis silence jusqu'à ce que « reset » soit vrai
function edge(key, on, reset, text) {
  if (on && !st[key]) { st[key] = true; msgs.push({ key, text }); }
  else if (st[key] && reset) st[key] = false;
}

// 1. Changement de zone des jauges (avec une marge pour éviter les allers-retours autour d'un seuil)
const m = cfg.zoneMarge ?? 5;
function zone(key, name, score, cuts, labels) {
  if (score == null) return;
  const [lo, hi] = cuts;
  const strict = score > hi + m ? labels[2] : score < lo - m ? labels[0] : score >= lo + m && score <= hi - m ? labels[1] : null;
  const prev = st[key];
  if (!prev) { st[key] = strict || (score > hi ? labels[2] : score < lo ? labels[0] : labels[1]); return; }
  if (strict && strict !== prev) { st[key] = strict; msgs.push({ key, text: `${name} : passe de ${prev} à ${strict} (${signed(score)})` }); }
}
zone('tendance', 'Tendance du marché', d.score?.total, [DEFAULTS.bearAt, DEFAULTS.bullAt], ['Baissière', 'Neutre', 'Haussière']);
zone('opportunite', "Opportunité d'achat", d.score?.opp, [DEFAULTS.oppLow, DEFAULTS.oppHigh - 0.5], ['Faible', 'Moyenne', 'Forte']);

// 2. Gros flux ETF (dernier jour publié)
const lastEtf = d.etf?.days?.at(-1);
if (lastEtf && lastEtf[0] !== st.etfJour) {
  st.etfJour = lastEtf[0];
  if (Math.abs(lastEtf[1]) >= (cfg.etfFluxMillions ?? 500))
    msgs.push({ key: 'etf', text: `ETF spot BTC : ${lastEtf[1] > 0 ? 'entrée' : 'sortie'} nette de ${money(lastEtf[1])} le ${new Date(lastEtf[0] + 'T12:00').toLocaleDateString('fr-FR')}` });
}

// 3. Zones extrêmes des indicateurs
const fng = d.fng?.value;
if (fng != null) edge('fngBas', fng < (cfg.fearGreedSous ?? 10), fng >= (cfg.fearGreedRearmement ?? 20), `Fear & Greed à ${fng} : peur extrême. Historiquement, hausse dans le mois suivant 3 fois sur 4`);
const mv = d.mvrv?.value;
if (mv != null) {
  edge('mvrvBas', mv < (cfg.mvrvSous ?? 1), mv >= (cfg.mvrvSous ?? 1) * 1.05, `MVRV à ${fr(mv, 2)} : prix sous le prix réalisé (coût moyen du marché), zone historique de bas de cycle`);
  edge('mvrvHaut', mv > (cfg.mvrvAuDessus ?? 3.5), mv <= (cfg.mvrvAuDessus ?? 3.5) * 0.95, `MVRV à ${fr(mv, 2)} : marché très cher, zone historique de sommet`);
}
const fu = blendFunding(d.funding)?.avg7d;
if (fu != null) {
  edge('fundingHaut', fu > (cfg.fundingAuDessus ?? 0.05), fu < (cfg.fundingAuDessus ?? 0.05) * 0.6, `Funding moyen 7 j à ${fr(fu, 3)} % : beaucoup de positions longues à levier, risque de purge`);
  edge('fundingBas', fu < (cfg.fundingSous ?? -0.01), fu > 0, `Funding moyen 7 j à ${fr(fu, 3)} % : les vendeurs à découvert paient, souvent proche d'un creux local`);
}

// 4. Gros détenteurs : vente de Strategy, gros achat de Strategy, baisse des BTC d'IBIT
const ms = d.holders?.mstr?.series || [];
if (ms.length > 1) {
  const [dt, held] = ms.at(-1), before = ms.at(-2)[1];
  if (st.mstrJour && dt > st.mstrJour) {
    const delta = held - before;
    if (delta < 0) msgs.push({ key: 'mstr', text: `Strategy a VENDU ${fr(-delta)} BTC (déclaration du ${new Date(dt + 'T12:00').toLocaleDateString('fr-FR')}), il lui en reste ${fr(held)}` });
    else if (delta >= (cfg.achatStrategyMinBtc ?? 10000)) msgs.push({ key: 'mstr', text: `Strategy a acheté ${fr(delta)} BTC (déclaration du ${new Date(dt + 'T12:00').toLocaleDateString('fr-FR')}), total ${fr(held)}` });
  }
  st.mstrJour = dt;
}
const ib = (d.holders?.ibit?.series || []).filter((x) => x[1]);
if (ib.length > 1) {
  const [dt, held] = ib.at(-1), before = ib.at(-2)[1];
  if (st.ibitJour && dt > st.ibitJour) {
    const pc = (held / before - 1) * 100;
    if (pc <= -(cfg.venteIbitPct ?? 1)) msgs.push({ key: 'ibit', text: `IBIT (BlackRock) : ${fr(held - before)} BTC en un jour (${fr(pc, 1)} %), il en détient ${fr(held)}` });
  }
  st.ibitJour = dt;
}

// 5. Prix proche d'une zone de liquidité durable
const ecart = cfg.zoneLiquiditeEcartPct ?? 2, minVu = cfg.zoneLiquiditeMinPassages ?? 6;
const walls = (d.book?.walls || []).filter((w) => w.seen >= minVu);
st.murs = st.murs || {};
for (const w of walls) {
  const k = `${w.side}:${w.price}`;
  if (Math.abs(w.pct) <= ecart && !st.murs[k]) {
    st.murs[k] = true;
    msgs.push({ key: 'mur', text: `Prix à ${fr(Math.abs(w.pct), 1)} % d'un mur ${w.side === 'bid' ? "d'achat (support)" : 'de vente (résistance)'} : ${fr(w.btc)} BTC vers ${fr(w.price)} $, présent depuis ${w.seen} passages` });
  }
}
for (const k of Object.keys(st.murs)) {
  const w = walls.find((x) => `${x.side}:${x.price}` === k);
  if (!w || Math.abs(w.pct) > ecart * 2) delete st.murs[k];
}

// 6. Liquidité macro : décision de taux de la Fed et changement de régime de liquidité
const rs = d.fedrate?.series || [];
const lastMove = rs.map((x, i) => [x, rs[i - 1]]).filter(([x, p]) => p && x[1] !== p[1]).at(-1);
if (lastMove) {
  const [[dt, hi, lo], [, before]] = lastMove;
  if (st.fedJour && dt > st.fedJour) msgs.push({ key: 'fed', text: `La Fed ${hi > before ? 'MONTE' : 'BAISSE'} son taux de ${fr(Math.abs(hi - before), 2)} pt le ${new Date(dt + 'T12:00').toLocaleDateString('fr-FR')} : fourchette ${fr(lo, 2)} – ${fr(hi, 2)} %` });
  st.fedJour = dt;
}
const rg = liquidityRegime(d);
if (rg.label !== 'Indisponible') {
  if (st.liquidite && st.liquidite !== rg.label) msgs.push({ key: 'liquidite', text: `Liquidité macro : passe de ${st.liquidite} à ${rg.label} (taux Fed, bilan, liquidité nette, M2)` });
  st.liquidite = rg.label;
}

// Envoi : un seul message par passage
const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
const site = 'https://aiios1902.github.io/Dashboard-BTC/';
async function send(text) {
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Telegram HTTP ${r.status}`);
}
let sent = false;
if (token && chat) {
  try {
    if (!out.telegramOk) {
      // Alertes notées avant la connexion de Telegram (48 dernières heures) : on les rappelle une fois
      const pending = (out.log || []).filter((x) => !x.sent && Date.now() - Date.parse(x.at) < 48 * 36e5).map((x) => '• ' + x.text);
      await send(`✅ Alertes du Dashboard BTC activées.\nTendance ${d.score?.label} (${signed(d.score?.total)}), opportunité ${d.score?.oppLabel} (${signed(d.score?.opp)}), BTC ${fr(d.price?.last)} $.${pending.length ? `\n\nDéjà en cours :\n${pending.join('\n')}` : ''}\n${site}`);
      out.telegramOk = true;
    }
    if (msgs.length) await send(`🔔 Dashboard BTC\n\n${msgs.map((x) => '• ' + x.text).join('\n')}\n\n${site}`);
    sent = true;
  } catch (e) { console.error(`✗ ${e.message}`); }
} else console.log('Telegram non configuré : alertes seulement notées dans alerts.json');

const at = new Date().toISOString();
out.log = [...msgs.map((x) => ({ at, key: x.key, text: x.text, sent })), ...(out.log || [])].slice(0, 50);
out.updated = at;
await writeFile(new URL('../site/alerts.json', import.meta.url), JSON.stringify(out, null, 1));
console.log(`${msgs.length} alerte(s)${msgs.length ? ' : ' + msgs.map((x) => x.key).join(', ') : ''}${sent ? ', envoyées' : ''}`);
