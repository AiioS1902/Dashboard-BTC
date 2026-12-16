// Profil estimé des positions à levier encore ouvertes (perpétuel BTC-USDT d'OKX).
// Aucune plateforme ne publie gratuitement le prix d'entrée de toutes les positions : on le reconstruit
// avec l'historique de l'open interest (OI, nombre de BTC engagés), relevé chaque heure sur 60 jours
// et chaque jour au-delà.
//  - L'OI monte entre deux relevés : de nouveaux contrats sont ouverts, au prix moyen de la période.
//    Chaque contrat a un acheteur (long) et un vendeur (short) entrés au même prix.
//  - L'OI baisse : des contrats sont fermés. On ne sait pas lesquels : on retire la même proportion
//    de chaque tranche (hypothèse neutre, la plus simple à expliquer).
// Les contrats ouverts avant le début de l'historique restent dans « avant » (prix d'entrée inconnu).

// rows : [[ms, oiContrats, oiBTC, oiUSD], ...] triés du plus ancien au plus récent
export function buildPositions(daily, hourly) {
  const cut = hourly.length ? hourly[0][0] : Infinity;
  const rows = [...daily.filter((r) => r[0] < cut), ...hourly].filter((r) => r[2] > 0 && r[3] > 0);
  if (rows.length < 2) throw new Error('historique OI trop court');
  const book = [];
  let before = rows[0][2];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    const dq = b[2] - a[2];
    const px = (a[3] / a[2] + b[3] / b[2]) / 2;
    if (dq > 0) book.push([b[0], px, dq]);
    else if (dq < 0) {
      const tot = before + book.reduce((s, e) => s + e[2], 0);
      const f = Math.max(0, 1 + dq / tot);
      before *= f;
      for (const e of book) e[2] *= f;
    }
  }
  const lastRow = rows.at(-1);
  return {
    at: new Date(lastRow[0]).toISOString(),
    oiBtc: Math.round(lastRow[2]),
    price: Math.round(lastRow[3] / lastRow[2]),
    before: Math.round(before),
    from: new Date(rows[0][0]).toISOString().slice(0, 10),
    hourlyFrom: hourly.length ? new Date(hourly[0][0]).toISOString() : null,
    // [heure d'ouverture (ms), prix d'entrée ($), BTC encore ouverts] ; les miettes sont ignorées
    entries: book.filter((e) => e[2] >= 0.5).map(([t, p, q]) => [t, Math.round(p), Math.round(q * 10) / 10]),
  };
}
