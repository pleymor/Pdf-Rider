# Bilan de performance — ouverture et défilement

Diagnostic mesuré de la lenteur ressentie (1) à l'ouverture d'un PDF et (2) au défilement (« les pages mettent du temps à apparaître »), suivi de recommandations classées. Ce document est une investigation. Le code de l'application n'est **pas** modifié ; les prototypes mesurés sont fournis à part, sous forme de patch (`e2e/perf/prototypes.patch`).

Mesures prises le 2026-12-13 sur l'arbre `54c45ce` (v0.2.31 + #18).

## En bref

- **Le côté Rust n'est pas en cause.** `read_annotations`, `strip_annotation_streams` et le nettoyage de `load.rs` coûtent ≤ 30 ms, même sur un PDF réel annoté de 15 Mo (binaire Windows natif).
- **Ouverture : il y a un plancher d'environ 0,5 s, que le code du viewer ne contrôle presque pas.** Sur l'app réelle, il faut ~500–580 ms entre le double-clic et la page 1 dessinée pour les documents courants (de 1 à 200 pages, et pour les 10 PDF réels de l'utilisateur, 530–740 ms). Ce délai se décompose ainsi :
  - ~265 ms avant que WebView2 commence à charger la page (démarrage du processus et du runtime WebView2 ; ~100 ms si une fenêtre PDF Rider est déjà ouverte) ;
  - ~100 ms pour charger et exécuter le bundle JS de 705 Ko ;
  - ~60 ms de démarrage du worker pdf.js et de lecture du fichier ;
  - le rendu de la page 1.
- **Le viewer fait de vraies erreurs, et elles pèsent sur les gros documents.**
  1. Tout le document est traité avant la page 1 : `getPage()` sur chaque page, puis un `clear()` sur chaque page au premier callback de l'IntersectionObserver. Pour 1000 pages, cela coûte environ +500 ms.
  2. Sous Chromium/WebView2, pdf.js décode les JPEG en JavaScript : ~350 ms par page scannée à 300 dpi. Sur un scan, l'app réelle montre une page blanche dans **30 à 41 % des images** pendant le défilement, avec jusqu'à 0,6 s d'attente.
  3. La marge de pré-rendu est trop courte : 200 px. Avec un écran à 150 %, un défilement rapide de texte montre une page blanche dans 18 à 38 % des images.
  4. La mémoire n'est jamais rendue. Les canvas restent alloués en taille pleine : **3 Gio** après un défilement complet de 200 pages. Une fuite (`keydown` sur `window`) garde en plus en vie les pages des documents précédents.
- **Prototypes mesurés sur l'app réelle (Windows, WebView2) :**
  - 1000 pages : **996 → 606 ms** ;
  - scan de 20 pages : **1088 → 789 ms**, et **0 %** d'images avec page blanche au défilement (au lieu de 30–41 %) ;
  - 200 pages : 579 → 510 ms ;
  - document d'une page : 503 → 487 ms (le plancher reste).
  - En headless avec un écran à 150 %, plus aucune page blanche, quel que soit le document ou la vitesse.

## 1. Méthode

### Banc reproductible

Tout le banc se trouve dans `e2e/perf/`. Les fichiers générés vont dans `e2e/out/` (ignoré par git).

| Outil | Ce qu'il mesure |
|---|---|
| `make-fixtures.mjs` | Génère 7 PDF synthétiques déterministes, avec des flux compressés comme dans des fichiers réels : `invoice-1p` (facture, tableau, lien), `text-30p`, `text-200p`, `text-1000p` (~330 runs de texte par page), `scan-20p` (JPEG RGB à 300 dpi, 2480×3508, 30 Mo), `a0-vector` (page A0 avec 40 000 segments et 2 000 libellés), `annotated-200p` (contient l'annotation éditable propre à PDF Rider, pour passer par `strip_annotation_streams`). |
| `lopdf-bench/` | Crate autonome qui réutilise **le `load.rs` de l'app tel quel** et reproduit `read_annotations`, `strip_annotation_streams` et `get_page_count`. Il s'exécute en natif Windows (`cargo.exe`). |
| `perf-harness.ts` + `perf.e2e.mjs` | Charge le vrai `PdfViewer`/`PdfPageView` dans Chromium headless (même style que `hscroll.e2e.mjs`), avec des sondes autour des méthodes : étapes de l'ouverture, phases de rendu (canvas, texte, liens, formulaires), attente du worker pdf.js, rendus en vol, tâches longues, latence d'apparition d'une page au défilement, part d'images avec page blanche, mémoire des canvas et RSS. Le défilement est simulé à 1500 px/s (lecture) puis 6000 px/s (molette tenue), et se termine par un saut à la dernière page. |
| `leak.e2e.mjs` | Ouvre le document, le parcourt en entier, le rouvre deux fois. Après chaque étape, force un GC et compte les canvas encore vivants (`Runtime.queryObjects`). |
| `app.e2e.mjs` | **App réelle sous Windows** : build release de cet arbre, piloté via le port de débogage de WebView2 (CDP). Mesure le temps entre le lancement de l'exe avec le fichier et la page 1 dessinée, à froid puis en « 2e fenêtre » (app déjà ouverte : ouvrir un fichier crée un nouveau processus, qui partage le navigateur WebView2). Mesure aussi le défilement et la mémoire de l'arbre de processus de l'app. Le script n'arrête que les processus qu'il a lancés (par PID). |

### Environnements

- **App réelle** : Windows (WSL2 hôte), WebView2 158, build `npx tauri build --no-bundle`, DPR 1, fenêtre 1280×800, GPU. Médiane de 3 lancements.
- **Headless** : Chrome for Testing 156 sous Linux (WSL2), DPR 1,5 (portable Windows réglé à 150 %), viewport 1400×900, médiane de 3 ouvertures.
- **PDF de l'utilisateur** (`Downloads`, 10 fichiers) : lus en local et en lecture seule, uniquement pour confirmer. Ils ne sont ni copiés ni nommés : ils apparaissent comme `real-N (taille)`.

### Différences entre headless et WebView2

- Le headless rastérise les canvas en logiciel. WebView2 utilise le GPU : les temps de blit et de composition sont donc plus bas dans l'app.
- Le PDF y est servi depuis la mémoire (route Playwright) et non par le protocole `asset` de Tauri. Le bundle est servi par Vite en dev (non minifié, sauf le worker).
- Le headless ne démarre ni de processus Tauri ni de WebView2, et ne fait aucun appel IPC.
- Le RSS headless additionne tous les processus Chromium, mémoire partagée comprise : il est surestimé, et seule la tendance compte. Le nombre de Mio tenus par les canvas, lui, est exact.
- **Les deux environnements donnent le même classement des goulots.** L'app réelle à DPR 1 + GPU est plus clémente pour le défilement du texte, mais pas pour les scans.

## 2. Mesures avant changement

### 2.1 Rust (lopdf), Windows natif, médiane de 5, en ms

| Fichier | Taille | lecture fichier | parse `load_mem` | `read_annotations` | `strip_annotation_streams` | `get_page_count` |
|---|---:|---:|---:|---:|---:|---:|
| invoice-1p | 2 Kio | 0,1 | 0,1 | 0,2 | – | 0,2 |
| text-30p | 110 Kio | 0,1 | 0,2 | 0,4 | – | 0,4 |
| text-200p | 737 Kio | 0,1 | 1,6 | 2,1 | – | 2,1 |
| text-1000p | 3,6 Mio | 0,8 | 20,7 | 22,7 | – | 23,5 |
| scan-20p | 30 Mio | 6,2 | 6,4 | 16,0 | – | 14,9 |
| a0-vector | 474 Kio | 0,1 | 0,2 | 0,4 | – | 0,3 |
| annotated-200p | 738 Kio | 0,2 | 1,7 | 2,3 | 4,7 | 2,2 |
| real-1 / real-2 (annotés) | 15 Mio | 2,7–3,0 | 4,0–4,4 | 7,9–9,1 | 20,0–20,7 | 7,9–8,7 |
| real-3…real-10 | 41–433 Kio | 0,1–0,2 | 0,6–1,0 | 0,8–2,2 | 3,1–4,8 (2 annotés) | 0,8–1,4 |

Ces mesures sont prises avec un fichier déjà en cache disque. Même à froid, l'ordre de grandeur reste faible devant le reste.

### 2.2 Ouverture, app réelle (WebView2), ms entre le lancement de l'exe et la page 1 dessinée

| Fichier | À froid | 2e fenêtre (app ouverte) | Navigation WebView2 à froid / 2e fenêtre |
|---|---:|---:|---:|
| invoice-1p | 503 | 327 | 261 / 103 |
| text-30p | 524 | 329 | 264 / 101 |
| text-200p | 579 | 385 | 261 / 101 |
| text-1000p | **996** | **827** | 260 / 101 |
| scan-20p | **1088** | **902** | 260 / 101 |
| a0-vector | 640 | 460 | 262 / 101 |
| annotated-200p | 572 | 411 | 258 / 100 |
| PDF réels (10, de 1 à 8 pages) | 528–739 | 358–547 | 262–283 / 102–106 |

**Chronologie d'une ouverture** (2e fenêtre, invoice-1p, ms depuis le lancement) :

| Jalon | ms |
|---|---:|
| Début de la navigation WebView2 | 103 |
| `DOMContentLoaded` (bundle de 705 Ko chargé et exécuté) | 205 |
| `new Worker(pdf.worker)` | 212 |
| Script du worker chargé | 226 |
| PDF reçu par le protocole asset | 273 |
| Page 1 dessinée | 324 |

**Écarts selon le document :**
- text-1000p : le worker n'est créé qu'à 240 ms, car `read_annotations` (~25 ms) passe avant. Ensuite, ~500 ms séparent la réception du PDF du premier canvas.
- scan-20p : le protocole asset met ~200 ms à livrer les 30 Mo, puis le décodage JPEG de la page 1 en JS prend ~400 ms.

### 2.3 Ouverture, headless, DPR 1,5 : décomposition (ms depuis `_openDoc`)

| Fichier | worker seul | `getDocument` (worker inclus) | boucle des tailles (`getPage` × N) | `buildLayout` | fin de `_openDoc` | **1er canvas** | page 1 : canvas / texte / liens / formulaires |
|---|---:|---:|---:|---:|---:|---:|---|
| invoice-1p | 277 | 258 | 1 | 1 | 259 | **302** | 29 / 16 / 3 / 0 |
| text-30p | 277 | 266 | 9 | 3 | 278 | **353** | 50 / 25 / 2 / 0 |
| text-200p | 257 | 272 | 36 | 12 | 322 | **442** | 101 / 23 / 15 / 0 |
| text-1000p | 261 | 328 | **252** | 63 | 648 | **1068** | 371 / 27 / 2 / 0 |
| scan-20p | 255 | **749** | 4 | 3 | 756 | **862** | 103 / 10 / 1 / 0 |
| a0-vector | 313 | 279 | 1 | 1 | 281 | **467** | 130 / **160** / **145** / 3 |
| annotated-200p | 277 | 279 | 37 | 13 | 330 | **449** | 102 / 24 / 16 / 1 |

Appels au worker pdf.js mesurés isolément (rien d'autre en vol), page 5 :
- `getOperatorList` : 2–4 ms sur le texte, **351 ms sur une page scannée** ;
- `getTextContent` : 2–4 ms ;
- `getAnnotations` : 0,2 ms.

### 2.4 Défilement

**App réelle (WebView2, DPR 1, GPU)**

| Fichier | 1500 px/s : latence méd. / p95 / max ; images avec page blanche | 6000 px/s : idem |
|---|---|---|
| text-30p, text-200p, text-1000p, annotated-200p | 0 / 0 / 0 ms ; 0 % | 0 / 0 / 0 ms ; 0 % |
| **scan-20p** | **176 / 611 / 611 ms ; 30 %** | **273 / 273 / 273 ms ; 41 %** |

**Headless (DPR 1,5)**

| Fichier | 1500 px/s : latence méd. / p95 ; blanc | 6000 px/s : latence méd. / p95 ; blanc | Rendus en vol (max) ; finis loin de l'écran | Texte (dont attente du worker) |
|---|---|---|---|---|
| text-30p | 0 / 0 ; 0 % | 42 / 96 ; **18 %** | 2 ; 0 | 105 (103) ms |
| text-200p | 0 / 0 ; 0 % | 53 / 96 ; **25 %** | 2 ; 0 | 105 (102) ms |
| text-1000p | 0 / 0 ; 0 % | 85 / 135 ; **38 %** | 2 ; 0 | 125 (122) ms |
| annotated-200p | 0 / 0 ; 0 % | 56 / 104 ; **25 %** | 2 ; 0 | 109 (106) ms |
| **scan-20p** | **268 / 1173 ; 50 %** | **0 / 1715 ; 43 %** | **8 ; 7 sur 10** | 745 (745) ms |

**Sous charge CPU** (un run où une autre tâche chargeait la machine), text-200p à 6000 px/s est monté à 12 rendus en vol, **31 rendus sur 33 terminés loin de l'écran**, 60 % d'images avec page blanche et 7,4 s de tâches longues. Aucun rendu n'est annulé, ce qui amplifie toute lenteur.

**Ce qu'on observe en plus pendant le défilement :**
- Le canvas d'une page (sans les couches) prend 20–70 ms.
- Les couches texte, liens et formulaires attendent le worker 75–120 ms pendant le défilement, contre 2 ms quand rien d'autre ne tourne. Ce temps est surtout de la contention.
- Chaque page appelle `getAnnotations` deux fois : une pour les liens, une pour les formulaires.

### 2.5 Mémoire

| Scénario (headless, DPR 1,5, text-200p) | Canvas vivants | Mio tenus par des canvas |
|---|---:|---:|
| Ouvert | 401 | 15 |
| Parcouru jusqu'à la fin | 408 | **3041** |
| Rouvert (#1) | **808** | 3056 |
| Rouvert (#2) | **1209** | 3071 |

- Une page A4 à 100 % occupe 8 Mio de canvas de rendu à DPR 1,5, plus **8 Mio de canvas d'annotation** alloué même sans annotation.
- Les canvas sont dimensionnés en `viewport × DPR`, sans plafond : la page A0 seule occupe 245 Mio.
- Sur l'app réelle, le working set de l'arbre de processus passe de 427 à 629 Mio pour text-200p et de 509 à 812 Mio pour text-1000p, après seulement 43 pages parcourues.

## 3. Goulots, avec preuves

1. **Le décodage JPEG en JavaScript dans le worker pdf.js (documents scannés ou riches en photos).**
   - pdf.js 4.10 n'active `ImageDecoder` que hors Chromium : `isImageDecoderSupported = … !globalThis.chrome` dans `pdf.mjs`. WebView2 étant un Chromium, PDF Rider décode chaque JPEG avec le décodeur JS de pdf.js.
   - Coût : `getOperatorList` = 351 ms pour une page à 300 dpi.
   - Effet sur l'app réelle : 30–41 % d'images avec page blanche, jusqu'à 611 ms d'attente, et ~400 ms sur la page 1 à l'ouverture.
   - Comme le worker traite une requête à la fois, ce décodage retarde aussi les couches texte (745 ms d'attente).
2. **Tout le document est traité avant la page 1, ce qui pénalise les longs documents.**
   - `_openDoc` attend `getPage(i)` pour **chaque** page, l'une après l'autre (252 ms pour 1000 pages), avant de construire la mise en page.
   - `buildLayout` crée N `PdfPageView`, chacune avec un `CanvasOverlay` qui fait `getContext("2d")` et ajoute un écouteur `window` (63 ms pour 1000 pages).
   - Le premier callback de l'IntersectionObserver signale toutes les pages comme « hors écran », et `clear()` est appelé sur ~995 pages jamais dessinées : ~370 ms, soit une tâche longue de 282 ms.
   - Résultat sur l'app réelle : 996 ms pour 1000 pages, contre 579 ms pour 200 pages.
3. **Le pré-rendu est trop court et les rendus ne sont jamais annulés.**
   - La `rootMargin` de 200 px ne représente qu'un quart de page d'avance. À 6000 px/s, la page arrive à l'écran avant son rendu : 18–38 % d'images avec page blanche en headless à DPR 1,5.
   - Aucun `RenderTask.cancel()` n'est fait : les pages traversées en vitesse sont rendues quand même (7 sur 10 inutiles sur le scan, 31 sur 33 sous charge) et occupent le worker.
   - Rien ne limite le nombre de rendus simultanés (jusqu'à 12 en vol).
4. **La mémoire des canvas n'est jamais rendue, et il y a une fuite.**
   - `clear()` vide le canvas avec `clearRect` mais garde sa taille : la mémoire reste allouée.
   - De plus, le test « au-delà de ±2 pages » n'est évalué qu'au moment où une page *sort* de la marge, alors qu'elle est encore à ±2. En pratique, presque aucune page n'est jamais vidée.
   - Le canvas d'annotation est alloué en taille pleine sur chaque page rendue.
   - `CanvasOverlay` ajoute `window.addEventListener("keydown", …)` sans jamais le retirer. Chaque `buildLayout` (ouverture, rotation ou zoom qui change le nombre de colonnes) laisse donc en vie toutes les anciennes vues de pages et leurs canvas : +400 canvas vivants à chaque réouverture de 200 pages.
   - Avec 3 Gio pour 200 pages à DPR 1,5, la pression mémoire sur le GPU et le processus WebView2 grandit avec la durée de la session.
5. **Le plancher de démarrage (~0,5 s) touche tous les documents.**
   - ~160 ms de démarrage du runtime WebView2 quand aucune fenêtre n'est ouverte (navigation à ~260 ms à froid, contre ~100 ms en 2e fenêtre).
   - ~100 ms pour le bundle unique de 705 Ko, qui contient notamment les 20 langues (`i18n*.ts` ≈ 250 Ko de source) et pdf.js.
   - Le worker pdf.js n'est créé qu'au moment d'ouvrir le document, après `get_startup_args` puis `read_annotations`.
   - Ce plancher pèse sur tous les PDF réels de l'utilisateur (1 à 8 pages).

**Travaux séquentiels qui pourraient être parallèles ou différés :**
- `read_annotations` (Rust, parse du document entier), puis `strip_annotation_streams` (deux parses de plus), puis seulement pdf.js. Les deux côtés pourraient tourner en parallèle (≤ 30 ms en jeu).
- Les tailles de toutes les pages ne servent qu'à dimensionner les cadres : seule la page 1 est nécessaire pour afficher.
- Pour chaque page : texte, puis liens, puis formulaires, et deux appels `getAnnotations`.
- Le protocole `asset` de Tauri lit le fichier entier de façon synchrone (`safe_block_on`, `read_to_end`) sur le thread de l'IPC et l'envoie d'un bloc : ~200 ms pour 30 Mo avant que pdf.js puisse commencer.
- Les commandes Tauri synchrones (`fn`, pas `async fn`) s'exécutent sur le thread principal, qui est bloqué pendant `read_annotations` et `strip`.

## 4. Recommandations classées

Le classement tient compte du ressenti visé (lenteur à l'ouverture et pages qui tardent à apparaître), du gain mesuré et du risque. Les gains viennent des prototypes du §5.

| # | Recommandation | Gain mesuré | Risque |
|---|---|---|---|
| 1 | **Utiliser le décodeur d'images du navigateur pour les JPEG** : `getDocument({ isImageDecoderSupported: true })`. | Scan, app réelle : défilement **30–41 % → 0 %** d'images avec page blanche, p95 611 → 0 ms. En headless, 1er canvas 1205 → 930 ms. Avec le reste du lot, ouverture app 1088 → 789 ms. | **Moyen.** pdf.js le désactive volontairement sous Chromium. La raison n'a pas été vérifiée ici, et pdf.js filtre déjà certains cas (CMYK, transformations Adobe) via `canUseImageDecoder`. À valider visuellement sur un corpus de scans : gris, CMYK, JPEG progressifs, orientation EXIF. |
| 2 | **Pré-rendre une hauteur d'écran d'avance** (`rootMargin: "100% 0px"`), **avec** la recommandation 3 pour borner la mémoire. | Headless DPR 1,5, défilement rapide : texte 25–38 % → **0–2 %** d'images avec page blanche ; scan en lecture 55 → 16 %. | Faible. Quelques rendus de plus en avance ; la mémoire est bornée par la recommandation 3. |
| 3 | **Rendre la mémoire des pages éloignées** : à chaque callback, vider *toutes* les pages dessinées à plus de ±2 pages de la zone visible, avec `canvas.width = height = 0` pour le rendu et l'annotation. Corriger la fuite (`CanvasOverlay.destroy()`, qui retire l'écouteur `keydown` et vide les canvas, appelé par `buildLayout`/`close`). Plus tard : n'allouer le canvas d'annotation que s'il y a une annotation ou un outil actif, et plafonner la taille du canvas comme le `maxCanvasPixels` du viewer pdf.js. | Canvas tenus après un parcours complet de 200 pages : **3041 → 46 Mio**. App réelle : working set après défilement 629 → 532 Mio (200 p), 812 → 595 Mio (1000 p). La fuite (+400 canvas vivants par réouverture) est mesurée mais pas prototypée. | Faible. Une page vidée est re-rendue si l'on remonte, avec un léger blanc possible si l'on remonte vite (la recommandation 2 l'atténue). |
| 4 | **Ne plus traiter tout le document avant la page 1** : (a) `clear()` ne fait rien sur une page jamais dessinée ; (b) mettre en page avec la taille de la page 1, puis lire les vraies tailles en tâche de fond et corriger les cadres qui diffèrent. | 1000 p headless : (a) 1er canvas 1090 → 717 ms ; (b) 1167 → 876 ms. App réelle, avec le reste du lot : **996 → 606 ms** à froid, 827 → 431 ms en 2e fenêtre ; 200 p : 579 → 510 ms. | (a) Aucun. (b) Moyen : dans un document aux pages de tailles différentes, les cadres sont faux jusqu'à la fin de la passe de fond, ce qui provoque un reflow et un saut si une page au-dessus change de taille. Lire les tailles par lots, et en priorité autour de la page visible. |
| 5 | **Un seul worker pdf.js, démarré avec l'app et réutilisé** (`new PDFWorker()` au chargement, `getDocument({ worker })`). | Headless : `getDocument` 320 → 83 ms (1000 p), 264 → 26 ms (200 p) ; 1er canvas 200 p 434 → 196 ms. App réelle, avec tout le lot (le worker démarre pendant l'IPC de démarrage) : 1 page 503 → 487 ms à froid, 327 → 303 ms en 2e fenêtre, soit ~15–25 ms au lancement. Le gain maximal (~250 ms en headless) s'applique quand l'app est déjà ouverte : *Fichier › Ouvrir*, glisser-déposer, *Fusionner*, retour depuis *Pages*. | Faible. Ne pas détruire le worker avec le document. Les vignettes (`thumbnails.ts`) peuvent le partager. |
| 6 | **Différer les couches texte, liens et formulaires** après l'affichage du canvas, au moment où le thread principal et le worker sont libres. Un seul `getAnnotations` par page. | Headless, défilement rapide : 200 p latence médiane 55 → **20 ms**, images avec page blanche 23 → 12 % ; 1000 p 78 → 46 ms, 32 → 23 %. | Moyen. Sélection, liens et champs arrivent un peu après l'image ; il faut gérer une page vidée avant la fin des couches (prototype : jeton). |
| 7 | **Annuler les rendus des pages vidées** (`RenderTask.cancel()`) et limiter les rendus simultanés, en servant d'abord la page la plus proche de l'écran. | Seul et sans charge : pas de gain mesurable (1000 p : 38 → 31 % d'images avec page blanche ; scan : p95 moins bon). L'intérêt est sous charge, où l'on a mesuré 31 rendus sur 33 inutiles et 12 en vol. | Faible pour l'annulation, moyen pour la file (ordre et priorité à régler). À faire avec les recommandations 2 et 3, pas seul. |
| 8 | **Réduire le plancher de démarrage** : charger à la demande les traductions des 19 autres langues et les modules hors viewer (fusion, impression, signature, diaporama) ; créer le worker pdf.js dès le démarrage (voir 5) ; lancer `read_annotations` en parallèle de `getDocument`. | Non mesuré pour le découpage du bundle, qui porte sur une partie des ~100 ms de la phase navigation → `DOMContentLoaded`. Parallélisation : ≤ 25 ms (1000 p) à ~30 ms (fichier annoté de 15 Mo). | Faible. Option produit, non mesurée : ouvrir les fichiers suivants dans le processus déjà lancé économiserait les ~160 ms du démarrage de WebView2 par fichier, mais change le comportement « une fenêtre par fichier ». |
| 9 | **Côté Rust** : passer `read_annotations` et `strip_annotation_streams` en `async fn` (hors du thread principal) ; éviter la triple lecture du document dans `strip`, qui ouvre avec `load_document` puis `load_incremental`. | ≤ 30 ms au pire mesuré (15 Mo annotés). | Faible. Priorité basse. |
| 10 | **Gros fichiers** : laisser pdf.js lire le fichier par plages (le protocole `asset` les gère, par blocs ≤ 1000 Ko) pour afficher la page 1 avant la fin du transfert. | Non mesuré : ~200 ms de transfert pour 30 Mo aujourd'hui. | Moyen : beaucoup d'allers-retours IPC sous WebView2 ; à mesurer avant de l'adopter. |

## 5. Prototypes : avant / après mesurés

Les prototypes se trouvent dans `e2e/perf/prototypes.patch` (sur `src/pdf-viewer.ts`, **non appliqué** à la branche). Chacun est désactivé par défaut et s'active par `globalThis.__PROTO` ou par `localStorage["perfProto"]` (JSON), ce qui permet de le mesurer seul. Le banc headless les active avec `PROTO='{"…":true}'` ; `app.e2e.mjs` pose la clé dans l'app puis la retire à la fin.

### 5.1 Chaque prototype seul (headless, DPR 1,5)

| Prototype | Mesure clé | Avant → après |
|---|---|---|
| `imageDecoder` | scan : 1er canvas ; défilement à 1500 px/s ; défilement à 6000 px/s | 1205 → 930 ms ; 55 % → **0 %** d'images avec page blanche (p95 1204 → 0 ms) ; 43 % → 22 % (p95 1841 → 173 ms) |
| `prefetch` | images avec page blanche à 6000 px/s : 200 p / 1000 p ; scan à 1500 px/s | 27 → **0 %** / 38 → **2 %** ; 55 → 16 % |
| `skipClear` | 1er canvas : 1000 p / 200 p | 1090 → **717 ms** / 434 → 377 ms |
| `lazySizes` | 1er canvas : 1000 p / 200 p | 1167 → **876 ms** / 438 → 404 ms |
| `worker` | `getDocument` 1000 p ; 1er canvas 200 p / scan | 320 → 83 ms ; 434 → 196 ms / 887 → 644 ms |
| `deferLayers` | défilement rapide 200 p : latence médiane, images avec page blanche | 55 → 20 ms, 23 → 12 % |
| `queue` (file à 2 + annulation) | images avec page blanche à 6000 px/s : 1000 p ; scan p95 | 38 → 31 % ; 1841 → 2885 ms (moins bon) |
| `release` | Mio tenus par des canvas après un parcours complet de 200 p | 3041 → **46** |

`imageDecoder`, `prefetch` et `lazySizes` ont été mesurés avec la première version de la sonde « page dessinée », qui se déclenchait au début de la couche texte (`base`). Les autres ont été mesurés avec la sonde corrigée, déclenchée juste après le blit du canvas (`base2`). Chaque comparaison utilise la base prise avec la même sonde.

### 5.2 Lot combiné

Le lot combiné comprend `worker`, `lazySizes`, `skipClear`, `imageDecoder`, `prefetch`, `deferLayers` et `release` ; `queue` en est exclu.

**App réelle (WebView2), ms entre le lancement et la page 1**

| Fichier | À froid avant → après | 2e fenêtre avant → après | Défilement : images avec page blanche avant → après | Working set après défilement |
|---|---|---|---|---|
| invoice-1p | 503 → 487 | 327 → 303 | – | 413 → 417 Mio |
| text-200p | 579 → **510** | 385 → **332** | 0 → 0 % | 629 → **532** Mio |
| text-1000p | 996 → **606** | 827 → **431** | 0 → 0 % | 812 → **595** Mio |
| scan-20p | 1088 → **789** | 902 → **610** | **30 % / 41 % → 0 % / 0 %** | 594 → 784 Mio |
| a0-vector | 640 → 624 | 460 → 444 | – | 491 → 494 Mio |
| PDF réels (10) | 528–739 → 515–691 | 358–547 → 341–516 | 0 → 0 % | – |

- Sur les PDF réels, les écarts restent dans le bruit, sauf pour les deux fichiers de 15 Mo : 739/733 → 685/691 ms à froid.
- Pour le scan, le working set augmente. C'est probablement le coût des images décodées par le navigateur et du pré-rendu, à confirmer avant d'adopter la recommandation 1.

**Headless (DPR 1,5)** : premier canvas en ms, et images avec page blanche à 6000 px/s.

| Fichier | 1er canvas avant → après | Page blanche à 6000 px/s avant → après |
|---|---|---|
| invoice-1p | 302 → 64 | – |
| text-30p | 353 → 105 | 18 → **0 %** |
| text-200p | 442 → 138 | 25 → **0 %** |
| text-1000p | 1068 → 273 | 38 → **0 %** |
| annotated-200p | 449 → 128 | 25 → **0 %** |
| scan-20p | 862 → 699 | 43 → **0 %** (1500 px/s : 50 → 0 %) |
| a0-vector | 467 → 192 | – |

Ces valeurs headless « après » excluent le démarrage du worker (~260 ms en headless), puisque le worker partagé a démarré au chargement de la page : c'est le cas d'une ouverture dans l'app déjà lancée. Le gain au lancement est celui mesuré sur l'app réelle.

**Non-régression :**
- `npm run e2e:hscroll` passe **avec le lot combiné actif** (drapeaux injectés) : barre horizontale, aucun re-rendu sur un changement de hauteur seule, re-rendu au changement de DPR.
- `npm test` passe (289 tests sur 289) avec le patch appliqué. Les tests unitaires ne lisent pas les drapeaux : ils vérifient seulement que le code par défaut n'est pas cassé.

## 6. Limites

- Une seule machine Windows a été mesurée (DPR 1, GPU). Sur un portable réglé à 150 %, sans GPU dédié ou chargé, il faut s'attendre aux chiffres headless : pages blanches au défilement rapide, même sur du texte.
- Le banc synthétique ne contient ni polices embarquées, ni flux d'objets, ni formulaires réels. L'échantillon de PDF réels est petit (1 à 8 pages).
- Le temps de premier rendu est mesuré par sondage dans la page (rAF). Il inclut au plus une image de décalage (~16 ms).
- La sonde IPC injectée dans l'app n'a pas accroché sur `__TAURI_INTERNALS__`. Le coût des commandes Tauri vient donc du banc Rust et de l'écart observé dans la chronologie (création du worker à 212 ms pour 1 page contre 240 ms pour 1000 pages).
- La recommandation 1 change le décodeur d'images, ce qui demande une validation visuelle. Les prototypes ne sont pas du code livrable : ils servent à mesurer.

## 7. Reproduire

```sh
npm ci
node e2e/perf/make-fixtures.mjs                       # e2e/out/perf-fixtures/*.pdf
node e2e/perf/perf.e2e.mjs                            # headless, toutes les fixtures (DPR=1.5 RUNS=3)
PROTO='{"imageDecoder":true}' node e2e/perf/perf.e2e.mjs e2e/out/perf-fixtures/scan-20p.pdf   # après git apply e2e/perf/prototypes.patch
node e2e/perf/leak.e2e.mjs                            # mémoire des canvas
(cd e2e/perf/lopdf-bench && cargo run --release -- ../../out/perf-fixtures/*.pdf)
# Windows, depuis une copie de l'arbre avec `npx tauri build --no-bundle` :
node e2e/perf/app.e2e.mjs <pdf-rider-portable.exe> <fichier.pdf>...   # aucune autre instance de PDF Rider ouverte
```

Sous WSL, les variables d'environnement passées à `node.exe` doivent être listées dans `WSLENV`.

Les sorties brutes de ce bilan sont dans `docs/perf-checkup/` :
- `perf-baseline-dpr15*.txt`, `perf-combined-dpr15.txt` : headless ;
- `headless-proto-*.txt` : headless, un prototype à la fois ;
- `leak-*.txt` : mémoire ;
- `app-baseline.txt`, `app-proto.txt` : app réelle, fixtures ;
- `app-real-*.txt` : app réelle, PDF de l'utilisateur anonymisés.

## 8. Mise en œuvre

### Lot A : recommandations 2, 3, 4, 5 et 7

Dans `src/pdf-viewer.ts` (et `src/pdf-worker.ts`, `src/thumbnails.ts`) :

- **2.** Pré-rendu d'une hauteur d'écran au-dessus et au-dessous (`rootMargin: "100% 0px"`), y compris pour les pages redessinées après un zoom.
- **3.** À chaque callback de l'IntersectionObserver, toute page dessinée (ou en cours de rendu) à plus de deux rangées des pages proches de l'écran est vidée, canvas remis à 0×0. La fuite `keydown` de `CanvasOverlay` et la libération des onglets masqués étaient déjà corrigées par l'arrivée des onglets (#25) ; les ~400 canvas « vivants » par réouverture que compte `leak.e2e.mjs` sont des objets en attente de collecte : un instantané du tas n'en retient aucun.
- **4.** `clear()` ne fait rien sur une page jamais dessinée. Un document de plus de 50 pages est mis en page avec la taille de la page 1, puis les autres tailles sont lues par lots de 100, quand aucun rendu n'est en cours ; les pages qui diffèrent sont redimensionnées en gardant la page en haut de l'écran à sa place. Une page rendue prend sa vraie taille de la même façon. Jusqu'à 50 pages, toutes les tailles sont lues avant l'affichage, en parallèle.
- **5.** Un worker pdf.js déjà démarré pour chaque document : un premier au chargement de l'app ; quand un document le prend, le suivant démarre dès que la fenêtre est libre. Un worker *unique* partagé par tous les onglets a été essayé puis écarté : sur l'app réelle, ouvrir un scan dans un nouvel onglet pendant qu'un autre scan était ouvert passait de 676 à 1633 ms (le nouvel onglet attendait les décodages JPEG de l'autre).
- **7.** Au plus deux rendus à la fois, la page la plus proche de l'écran d'abord (celles vers lesquelles on défile avant celles qu'on quitte) ; une page vidée annule son rendu (`RenderTask.cancel()`), y compris les couches texte, liens et formulaires encore à construire.

La recommandation 8 n'est pas faite : lancer `read_annotations` en parallèle de pdf.js demande de changer l'ouverture dans `main.ts` (le fichier affiché dépend des annotations lues), pour ≤ 25 ms ; le découpage des langues et des modales touche tout `main.ts` et `i18n.ts`.

Le banc a été rendu équitable : chaque vitesse de défilement repart d'un document rouvert. Avant, le passage à 6000 px/s réutilisait les pages dessinées au passage à 1500 px/s, ce qui avantageait main, qui ne vidait presque rien.

**Headless, DPR 1,5, main (avec les onglets) → lot A** (`impl-headless-*.txt`). Le premier canvas exclut le démarrage du worker, désormais lancé avec l'app.

| Fichier | 1er canvas (ms) | getDocument (ms) | tailles des pages (ms) | 1500 px/s : blanc % ; latence p95 | 6000 px/s : blanc % ; latence p95 | Canvas max pendant le défilement (Mio) |
|---|---|---|---|---|---|---|
| a0-vector | 444 → 191 | 275 → 18 | 1 → 1 | – | – | – |
| annotated-200p | 382 → 137 | 284 → 28 | 34 → 1 | 0 → 0 ; 0 → 0 | 28 → 0 ; 96 → 0 | 657 → 92 |
| invoice-1p | 423 → 52 | 346 → 9 | 1 → 1 | – | – | – |
| scan-20p | 907 → 659 | 793 → 546 | 4 → 2 | 57 → 16 ; 1374 → 774 | 99 → 94 ; 4787 → 3139 | 168 → 76 |
| text-1000p | 744 → 259 | 338 → 89 | 251 → 1 | 0 → 0 ; 0 → 0 | 41 → 0 ; 113 → 0 | 657 → 92 |
| text-200p | 381 → 129 | 286 → 28 | 36 → 1 | 0 → 0 ; 0 → 0 | 27 → 0 ; 80 → 0 | 657 → 92 |
| text-30p | 345 → 96 | 268 → 12 | 7 → 2 | 0 → 0 ; 0 → 0 | 24 → 0 ; 86 → 0 | 458 → 92 |

**App réelle (Windows, WebView2, DPR 1, 1280×800), main → lot A**, médiane de 3 lancements (`impl-app-*.txt`). « Nouvel onglet » : l'app ouverte sur le fichier, une copie du fichier ouverte depuis l'Explorateur s'ajoute en onglet (depuis les onglets, il n'y a plus de 2e fenêtre). Chaque vitesse de défilement part d'un lancement neuf.

| Fichier | À froid (ms) | Nouvel onglet (ms) | 1500 px/s : blanc % ; p95 (ms) | 6000 px/s : blanc % | Working set après défilement (Mio) |
|---|---|---|---|---|---|
| invoice-1p | 487 → 468 | 120 → 65 | – | – | – |
| text-200p | 520 → 494 | 162 → 94 | 0 → 0 | 0 → 0 | 516 → 520 |
| text-1000p | 791 → 603 | 441 → 236 | 0 → 0 | 0 → 0 | 596 → 592 |
| scan-20p | 1034 → 1019 | 676 → 617 | 59 → 31 ; 917 → 938 | 98 → 91 | 653 → 662 |
| a0-vector | 612 → 576 | 237 → 186 | – | – | – |

À DPR 1 avec GPU, le texte ne montrait déjà aucune page blanche ; le gain y est à l'ouverture. Le scan reste limité par le décodage JPEG en JavaScript (recommandation 1, lot B).

Canvas tenus après un parcours complet de text-200p (`leak.e2e.mjs`) : 3010 → 61 Mio.

Contrôle de non-régression : `npm run e2e:perf` (`e2e/perf/regression.e2e.mjs`). Il échoue sur main (26 % d'images avec page blanche, 2934 Mio) et passe avec le lot A. Tableau avant/après à partir de deux sorties JSON : `node e2e/perf/compare.mjs avant.json après.json`.

### Lot B : recommandations 1 et 6

- **1. Décodeur JPEG du navigateur.** Le worker pdf.js de chaque document est lancé par `src/pdf-jpeg-worker.ts`, qui installe une garde sur `ImageDecoder` (`src/jpeg-decoder-guard.ts`) avant de charger le worker de pdf.js ; `isImageDecoderSupported` n'est activé que pour ce worker. pdf.js écarte déjà lui-même du décodeur du navigateur les JPEG CMJN, ceux avec `/Decode`, les masques souples et les masques par couleur. La garde corrige les deux cas où le décodeur du navigateur dessine autrement que pdf.js :
  - **profil ICC incorporé** (Chromium convertit les couleurs, un PDF ne le doit pas) : `colorSpaceConversion: "none"` ;
  - **orientation EXIF** (Chromium tourne l'image, un PDF ne le doit pas) : un JPEG dont l'orientation EXIF est > 1 est laissé au décodeur de pdf.js.
  Si le module de la garde ne se charge pas, les documents suivants prennent le worker ordinaire de pdf.js (décodeur JavaScript).
- **Vérification visuelle** (`e2e/perf/jpeg-decoder.e2e.mjs`, variantes produites par `jpeg-variants.py`, Pillow requis) : 16 JPEG (RVB 4:2:0 et 4:4:4, progressif, gris, gris avec `/Decode` inversé, CMJN Adobe avec et sans `/Decode`, profils ICC Lab, gamut large et sRGB, orientation EXIF, masque souple, masque par couleur, scan gris A4, taille impaire) rendus par pdf.js seul, par le décodeur du navigateur sans garde et par le worker de l'app, comparés pixel à pixel (`impl-jpeg-variants.txt`). Sans garde : faux sur le profil gamut large (écart moyen 24,6, max 144) et sur l'orientation EXIF (image tournée). Avec le worker de l'app : les 16 identiques à pdf.js (écart moyen ≤ 0,49, max ≤ 4, arrondis du décodage).
- **6. Couches après l'image.** Une page est affichée dès son image dessinée ; les annotations de PDF Rider suivent à l'image suivante, puis le texte (sélection), les liens et les champs de formulaire quand la fenêtre et le worker sont libres (`requestIdleCallback`, 300 ms au plus). Un rendu plus récent ou la libération de la page annule une construction en attente. `npm run e2e:perf` vérifie que les trois couches sont construites et qu'après trois zooms rapides il n'en reste qu'un jeu, à la taille finale (`form-1p.pdf`).

**Headless (Chrome for Testing 156, DPR 1,5), lot A → lot B** (`impl-headless-pr-b.txt`) :

| Fichier | 1er canvas (ms) | getDocument (ms) | tailles des pages (ms) | 1500 px/s : blanc % ; latence p95 | 6000 px/s : blanc % ; latence p95 | Canvas max pendant le défilement (Mio) |
|---|---|---|---|---|---|---|
| a0-vector | 191 → 195 | 18 → 17 | 1 → 1 | – | – | – |
| annotated-200p | 137 → 119 | 28 → 29 | 1 → 1 | 0 → 0 ; 0 → 0 | 0 → 0 ; 0 → 0 | 92 → 92 |
| invoice-1p | 52 → 70 | 9 → 9 | 1 → 1 | – | – | – |
| scan-20p | 659 → 718 | 546 → 542 | 2 → 2 | 16 → 0 ; 774 → 0 | 94 → 0 ; 3139 → 0 | 76 → 92 |
| text-1000p | 259 → 266 | 89 → 88 | 1 → 1 | 0 → 0 ; 0 → 0 | 0 → 0 ; 0 → 0 | 92 → 92 |
| text-200p | 129 → 129 | 28 → 29 | 1 → 1 | 0 → 0 ; 0 → 0 | 0 → 0 ; 0 → 0 | 92 → 92 |
| text-30p | 96 → 98 | 12 → 13 | 2 → 2 | 0 → 0 ; 0 → 0 | 0 → 0 ; 0 → 0 | 92 → 92 |

Le « 1er canvas » du scan monte en headless (le premier décodage par le navigateur y coûte plus) mais baisse sur l'app réelle, ci-dessous.

**App réelle (Windows, WebView2, DPR 1, 1280×800), lot A → lot B** (`impl-app-pr-b.txt`) :

| Fichier | À froid (ms) | Nouvel onglet (ms) | 1500 px/s : blanc % ; p95 (ms) | 6000 px/s : blanc % | Working set après défilement (Mio) |
|---|---|---|---|---|---|
| invoice-1p | 468 → 548 * | 65 → 76 | – | – | – |
| text-200p | 494 → 579 * | 94 → 112 | 0 → 0 | 0 → 0 | 520 → 516 |
| text-1000p | 603 → 623 | 236 → 231 | 0 → 0 | 0 → 0 | 592 → 594 |
| scan-20p | 1019 → 755 | 617 → 341 | 31 → 0 ; 938 → 0 | 91 → 0 | 662 → 637 |
| a0-vector | 576 → 588 | 186 → 196 | – | – | – |

\* Dans cette série la navigation WebView2 démarrait 35 à 45 ms plus tard qu'avec le lot A. Mesurés en alternance (A, B, A, B, 3 lancements chacun) : invoice-1p à froid 467/460 → 467/477 ms, text-200p 491/484 → 508/505 ms, nouvel onglet identique (63 → 64-66 ms, 96-100 → 95 ms). Le lot B coûte donc 10 à 20 ms au lancement à froid d'un document sans image (le worker démarre en module) et en fait gagner 260 sur un scan.
