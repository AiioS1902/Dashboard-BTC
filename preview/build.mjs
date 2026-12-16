// Construit un aperçu autonome (une seule page) avec les données d'exemple.
import { readFileSync, writeFileSync } from 'node:fs';
const r = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const score = r('../site/score.js').replace(/^export /gm, '').replace(/\bdfr\b/g, 'dfrScore'); // même nom que dans app.js
const app = r('../site/app.js').replace(/^import .*\n/m, '');
const data = r('./sample.json').replace(/</g, '\\u003c');
const html = r('../site/index.html').replace('<link rel="stylesheet" href="tokens.css">', () => `<style>\n${r('../site/tokens.css')}</style>`).replace('<script type="module" src="app.js"></script>', () =>
  `<script>window.SAMPLE_DATA=${data};</script>\n<script type="module">\n{\n${score}\n${app}\n}\n</script>`);
writeFileSync(new URL('./index.html', import.meta.url), html);
