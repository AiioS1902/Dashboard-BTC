# Direction artistique « Ignition »

Un instrument de bord pour le bitcoin : noir profond, chiffres géants, une seule couleur signature (l'orange bitcoin électrique) qui s'allume là où l'œil doit aller. Minimaliste dans la structure, audacieux dans l'échelle, ludique dans les détails (aiguille lumineuse, pastille « en direct » qui pulse, boutons qui réagissent au clic).

Les valeurs exactes sont dans [`site/tokens.css`](../site/tokens.css) : chaque composant n'utilise que ces variables.

## 1. Principes

1. **Un chiffre, une décision.** Chaque carte met en avant un nombre très grand, puis une étiquette (haussier, forte…), puis l'explication en petit.
2. **L'orange ne sert qu'à guider.** Il marque l'aiguille des jauges, le multiplicateur DCA, les numéros de section et le bouton principal. Jamais en décoration gratuite.
3. **Vert et rouge ne servent qu'au signal.** Haussier / baissier, achat / vente. Rien d'autre n'a le droit d'être vert ou rouge.
4. **Sombre d'abord**, thème clair disponible via le bouton rond en haut à droite (mémorisé dans le navigateur).

## 2. Typographie

| Rôle | Police | Usage |
|---|---|---|
| Display | **Unbounded** 600 (Google Fonts) | Titre de page, titres de section, gros chiffres des jauges et des cartes. Large, géométrique, un peu rétro-futuriste. Interlettrage serré (−0,035 em). |
| Texte | **Geist** 400/500/600 | Paragraphes, navigation, boutons. Très lisible sur écran. |
| Données | **Geist Mono** 400/500 | Étiquettes en capitales espacées (TENDANCE DU MARCHÉ), axes des graphiques, dates, en-têtes de tableaux. Donne l'aspect « instrument ». |

Échelle : 11 · 12,5 · 14 · 16 · 18 · 22 · 24→32 (sections) · 30→56 (titre) · 56→96 (chiffres des jauges). Les grandes tailles s'adaptent à l'écran avec `clamp()`.

## 3. Palette

| Token | Sombre | Clair | Rôle |
|---|---|---|---|
| `--color-bg` | `#05060a` noir spatial | `#f2f3f6` | fond de page |
| `--color-surface` | `#0c0e14` | `#ffffff` | cartes |
| `--color-surface-raised` | `#151923` | `#f7f8fa` | éléments dans une carte |
| `--color-border` | `#252a37` | `#dfe2e9` | filets |
| `--color-text` | `#f5f7fb` | `#0a0b10` | texte principal (contraste > 17:1) |
| `--color-text-muted` | `#aab1c2` | `#525a6b` | texte secondaire (contraste > 7:1) |
| `--color-accent` | `#ff6a1a` Ignition | `#d94a00` | signature |
| `--color-bull` | `#2ef2a0` Volt | `#08875a` | haussier, achat |
| `--color-bear` | `#ff4d6d` Flare | `#cc1f44` | baissier, vente |
| `--color-neutral` | `#8b93a7` | `#6b7385` | neutre, sans donnée |

Séries de graphiques : MM 50 j bleu Pulse `#4d9bff`, MM 200 j jaune Solar `#f5c451`, Strategy orange clair `#ff8a4c`, IBIT violet Ultra `#a88bff`.

## 4. Espacements

Grille de 4 px : 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48 · 64 · 80 · 96. Marge latérale fluide 16→40 px, largeur max 1280 px, 56→104 px entre deux sections (on respire, ça fait haut de gamme).

## 5. Composants

- **Boutons** : pilule, hauteur 44 px (cible tactile), Geist 600. Principal = fond orange, texte noir, halo orange au survol. Secondaire = contour gris, fond transparent. Léger rétrécissement au clic (ludique).
- **Cartes** : fond surface, filet 1 px, rayon 24 px, padding 16→24 px. Au survol : filet plus clair et la carte monte de 2 px. La carte « Tendance du marché » est la carte héros : contour en dégradé orange et halo.
- **Étiquettes (chips)** : pilule en Geist Mono capitales, couleur du signal avec fond teinté à 12 %.
- **Jauges** : piste arrondie en 3 segments (rouge / gris / vert), aiguille blanche coiffée d'une pastille orange lumineuse, animée avec un petit rebond.
- **Tiroirs (détails)** : bouton rond « + » qui pivote en « × » orange à l'ouverture.
- **Tableaux** : en-têtes en Geist Mono capitales, chiffres alignés (tabular-nums).

## 6. Navigation

Barre fixe en verre dépoli (flou + transparence) : logo ₿ carré orange à gauche, ancres vers chaque section, bouton thème à droite. Sur mobile, les ancres passent sur une 2e ligne qui défile horizontalement au doigt. Chaque section est numérotée (01, 02…) en orange mono au-dessus du titre.

## 7. Style d'images

Pas de photos ni d'illustrations stock. L'image, ce sont les données : graphiques en traits fins, sans fond, axes en mono. Le seul décor est génératif : une grille fine façon écran d'instrument et un halo orange / violet en haut de page, qui s'effacent en descendant. Icônes éventuelles : trait 1,5 px, coins arrondis.

## 8. Page d'accueil

**Ordinateur (≥ 1080 px)**
1. Barre de navigation fixe.
2. Ligne d'état : pastille verte qui pulse « EN DIRECT », prix et heure de mise à jour en mono.
3. Héros : badge « Bitcoin · synthèse de marché », titre géant en Unbounded qui donne le verdict du jour (« Tendance baissière, opportunité d'achat forte »), puis la lecture DCA en 18 px.
4. Les trois jauges côte à côte, la première mise en avant par le contour orange.
5. Bandeau « DCA de la semaine » : multiplicateur géant en orange à gauche, les 3 ordres limites numérotés à droite.
6. Les blocs du score, puis les sections numérotées (historique, prix, liquidité, indicateurs, ETF, détenteurs, réglages).

**Mobile (< 640 px)**
Même ordre, une seule colonne. La navigation se replie sur deux lignes (logo + thème, puis ancres défilantes). Le titre passe à 30 px, les chiffres des jauges à 56 px et restent lisibles d'un coup d'œil ; les étiquettes passent sous le chiffre. Les graphiques gardent toute la largeur.

## 9. Revenir à l'ancien design

L'ancienne version est gardée sur la branche `backup/design-v1`. Le plus simple : bouton **Revert** de la pull request du nouveau design sur GitHub, puis fusionner la PR de retour qu'il crée. Sinon, en ligne de commande :

```
git checkout backup/design-v1 -- site/index.html preview/build.mjs
git rm site/tokens.css
git commit -m "Retour à l'ancien design" && git push
```
