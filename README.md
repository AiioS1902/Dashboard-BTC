# Dashboard tendance BTC

Synthèse à jour d'indicateurs gratuits du marché bitcoin, avec un score de −100 (baissier) à +100 (haussier), pour ajuster un DCA et des ordres spot. Pas de conseil en investissement.

- `scripts/fetch-data.mjs` : lit les API gratuites (Kraken, alternative.me, OKX, Hyperliquid, CoinPaprika, SoSoValue, Coin Metrics, FRED, DefiLlama, mempool.space, Coinbase, Deribit, BGeometrics) et écrit `site/data.json`.
- `scripts/gex.mjs` : GEX (exposition gamma des options Deribit + OKX, gamma recalculé par Black-Scholes), seuil de bascule, niveaux clés, max pain. Hors jauges.
- `site/score.js` : règles bullish / neutre / bearish, poids et seuils par défaut. Les indicateurs d'opportunité (MVRV, Fear & Greed, funding) sont gradués de -1 à +1 entre leurs seuils (`grade`).
- `site/index.html` + `site/app.js` : la page, qui lit `data.json` et ajoute Binance Futures depuis le navigateur.
- `.github/workflows/update.yml` : toutes les 2 heures, met à jour les données et publie le site sur GitHub Pages.

Lancer en local : `node scripts/fetch-data.mjs` puis `npx serve site`.
Secrets : `SOSOVALUE_API_KEY` (flux ETF, Strategy, IBIT), `TELEGRAM_BOT_TOKEN` et `TELEGRAM_CHAT_ID` (alertes).
