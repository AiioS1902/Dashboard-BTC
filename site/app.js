import { BLOCKS, DEFAULTS, evaluate, dcaReading, money } from './score.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (x, d = 0) => Number(x).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
const sig = (s, opp) => (s === 1 ? ['s1', opp ? 'Favorable' : 'Haussier'] : s === -1 ? ['s-1', opp ? 'Défavorable' : 'Baissier'] : s === 0 ? ['s0', 'Neutre'] : ['sx', 'Sans donnée']);
const signed = (x) => (x == null ? '–' : (x > 0 ? '+' : '') + x);
const KEY = 'tendance-btc-reglages';

let data = null;
let cfg = loadCfg();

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
  $('meta').textContent = `${data.price?.last ? fr(data.price.last) + ' $ · ' : ''}mis à jour le ${upd.toLocaleDateString('fr-FR')} à ${upd.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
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
  $('blocks').innerHTML = ev.blocks.filter((b) => b.id !== 'context').map((b) => `<div class="blk"><h3>${esc(b.name)} · poids ${wBlock(b.id)}</h3>
    <div class="n">${b.score == null ? '–' : (b.score > 0 ? '+' : '') + b.score}</div>
    <div class="bar"><b></b><i style="left:calc(${((b.score ?? 0) + 100) / 2}% - 1px)"></i></div><p>${esc(b.dca)}</p></div>`).join('');

  $('inds').innerHTML = BLOCKS.map((b) => `<h3 style="margin:22px 0 0;font-size:17px">${esc(b.name)}</h3><div class="grid">${ev.rows.filter((r) => r.block === b.id).map((r) => {
    const [cls, txt] = sig(r.s, b.gauge === 'opp');
    return `<div class="ind"><div class="top"><h4>${esc(r.name)}</h4><span class="chip ${cls}">${txt}</span></div>
      <div class="v">${esc(r.v)}</div><p>${esc(r.about || '')}</p><p>${esc(r.why)}</p>${r.alert ? `<p class="alert">${esc(r.alert)}</p>` : ''}<p>Poids ${r.w}</p></div>`;
  }).join('')}</div>`).join('');
  if (data.dvol?.value != null) $('inds').insertAdjacentHTML('beforeend', `<p class="note">Volatilité implicite Deribit (DVOL) : ${fr(data.dvol.value, 1)}, affichée seulement (Deribit n'est pas agréé MiCA).</p>`);

  renderEtf(ev);
  renderSettings(ev);
  $('sources').innerHTML = `<table><tr><th>Source</th><th>État</th></tr>${[
    ...(data.errors || []).map((e) => [e.source, `Erreur : ${e.message}`]),
    ['Binance Futures', data.binanceStatus || 'non lu'],
    ['Prix', data.price?.source || '–'], ['Flux ETF', data.etf?.source || '–'], ['Open interest', data.oi?.source || '–'],
    ['BGeometrics', data.bgeo?.date ? `lu le ${data.bgeo.date} (1 lecture par jour)` : '–'],
  ].map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join('')}</table>`;
  drawPrice();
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
  const pts = all.slice(k).map((x, i) => ({ d: x[0], p: x[1], a: m50[k + i], b: m200[k + i] }));
  const W = svg.clientWidth || 600, H = 300, L = 8, R = 62, T = 10, B = 24;
  const vals = pts.flatMap((x) => [x.p, x.a, x.b]).filter((v) => v != null);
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
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `${grid}<path d="${path('b')}" fill="none" stroke="var(--ma200)" stroke-width="2"/><path d="${path('a')}" fill="none" stroke="var(--ma50)" stroke-width="2"/><path d="${path('p')}" fill="none" stroke="var(--ink)" stroke-width="2"/><line id="xh" y1="${T}" y2="${H - B}" stroke="var(--mute)" stroke-dasharray="3 3" visibility="hidden"/><circle id="xd" r="4" fill="var(--acc)" stroke="var(--card)" stroke-width="2" visibility="hidden"/><rect x="0" y="0" width="${W}" height="${H}" fill="transparent" id="hit"/>`;
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), x = ((ev.touches?.[0] || ev).clientX - r.left) * (W / r.width);
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((x - L) / (W - L - R)) * (pts.length - 1)))), q = pts[i];
    for (const id of ['xh', 'xd']) svg.querySelector('#' + id).setAttribute('visibility', 'visible');
    svg.querySelector('#xh').setAttribute('x1', X(i)); svg.querySelector('#xh').setAttribute('x2', X(i));
    svg.querySelector('#xd').setAttribute('cx', X(i)); svg.querySelector('#xd').setAttribute('cy', Y(q.p));
    tip.style.display = 'block';
    tip.textContent = `${new Date(q.d + 'T12:00').toLocaleDateString('fr-FR')} · ${fr(q.p)} $ · MM50 ${q.a ? fr(q.a) : '–'} · MM200 ${q.b ? fr(q.b) : '–'}`;
    const px = (X(i) / W) * r.width; tip.style.left = `${Math.min(Math.max(8, px - tip.offsetWidth / 2), r.width - tip.offsetWidth)}px`; tip.style.top = '36px';
  };
  const hit = svg.querySelector('#hit');
  hit.addEventListener('pointermove', move); hit.addEventListener('touchmove', move, { passive: true });
  hit.addEventListener('pointerleave', () => { tip.style.display = 'none'; for (const id of ['xh', 'xd']) svg.querySelector('#' + id).setAttribute('visibility', 'hidden'); });
}
const ro = new ResizeObserver(() => data && drawPrice()); ro.observe($('psvg'));

(async () => {
  if (window.SAMPLE_DATA) {
    data = window.SAMPLE_DATA;
    $('sample').hidden = false;
    $('sample').textContent = data.sampleNote || '';
  } else {
    try { data = await fetch('data.json', { cache: 'no-store' }).then((r) => r.json()); }
    catch (e) { $('title').textContent = 'Données indisponibles'; $('meta').textContent = 'data.json introuvable : le job de mise à jour a-t-il tourné ?'; return; }
    render();
    await addBinance(data);
  }
  render();
})();
