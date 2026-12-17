# Dossier de presse de PDF Rider

[English](README.md) · **Français**

Tout ce qu'il faut pour parler de PDF Rider, sur une seule page : les faits, les présentations, les logos, les captures d'écran, la bande-annonce, et ce que l'application fait et ne fait pas. À jour pour la **version 1.1.0** (16 décembre 2026). Chaque affirmation se vérifie dans le code source de ce dépôt, sur la [page des versions](https://github.com/pleymor/Pdf-Rider/releases) (dates et tailles de téléchargement) ou sur la [fiche du Microsoft Store](https://apps.microsoft.com/detail/9NJD0V2MC740).

**Une question, une interview, une version de test ?** Il n'y a rien à acheter, donc pas besoin de version de test. Posez vos questions dans une [issue GitHub](https://github.com/pleymor/Pdf-Rider/issues/new) de ce dépôt : la réponse sera publique elle aussi.

---

## En bref

| | |
|---|---|
| **Nom** | PDF Rider (en deux mots) |
| **Quoi** | Un lecteur PDF pour Windows qui sait aussi annoter, signer, remplir des formulaires, fusionner, diviser, compresser et transformer des scans en texte |
| **Développeur** | Pleymor |
| **Version** | 1.1.0, publiée le 16 décembre 2026 ; la 1.0.0 est sortie le 15 décembre 2026 |
| **Plateforme** | Windows 10 et 11, 64 bits (x64) uniquement. Le paquet du Store demande Windows 10 version 2004 ou ultérieure |
| **Prix** | Gratuit. Sans compte, sans abonnement, sans achat intégré, sans publicité |
| **Licence** | MIT, code source sur [GitHub](https://github.com/pleymor/Pdf-Rider) |
| **Où l'obtenir** | [Microsoft Store](https://apps.microsoft.com/detail/9NJD0V2MC740) (paquet de 3,7 Mo), ou sur la [page des versions](https://github.com/pleymor/Pdf-Rider/releases/latest) : installateur (3,0 Mo) ou exécutable portable, sans installation (6,7 Mo) |
| **Vie privée** | Aucune télémétrie. L'application ne fait aucune requête réseau d'elle-même : sa politique de sécurité du contenu (`src-tauri/tauri.conf.json`) n'en autorise aucune. La reconnaissance de texte utilise le moteur intégré à Windows, sur le PC |
| **Langues de l'interface** | 20 : anglais, français, chinois, hindi, espagnol, arabe, bengali, russe, portugais, ourdou, indonésien, allemand, japonais, swahili, marathi, télougou, turc, tamoul, vietnamien, coréen |
| **Technologies** | Rust et TypeScript avec Tauri 2 (Microsoft Edge WebView2), PDF.js pour l'affichage, lopdf pour l'écriture des PDF |

---

## Présentation

### Courte (un paragraphe)

PDF Rider est un lecteur PDF gratuit et open source pour Windows. En plus de lire, il annote, signe, remplit les formulaires, fusionne, divise et compresse les PDF, et transforme les pages scannées en texte sélectionnable grâce au moteur d'OCR intégré à Windows. Tout se passe sur votre PC : sans compte, sans abonnement, sans télémétrie. L'installateur pèse 3 Mo.

### Longue

On attend peu de choses d'une application PDF : lire le document, remplir un formulaire, le signer, parfois fusionner deux fichiers ou en alléger un pour l'envoyer par e-mail. Les lecteurs gratuits réservent souvent une partie de ces outils, comme la reconnaissance de texte, la fusion ou la compression, à un abonnement payant, et les outils en ligne demandent d'envoyer ses documents sur le serveur de quelqu'un d'autre.

PDF Rider fait tout cela sur votre PC, gratuitement. C'est une petite application Windows (un installateur de 3 Mo, un exécutable portable de 6,7 Mo, ou le Microsoft Store) qui ouvre chaque PDF dans un onglet d'une même fenêtre, affiche deux documents côte à côte et range ses outils dans une barre à côté de la page. On peut y ajouter du texte, des rectangles et des cercles qui restent modifiables, surligner, souligner ou barrer le texte d'une page, dessiner à main levée à la souris, au stylet ou au doigt, dessiner sa signature à la plume calligraphique, remplir les champs d'un formulaire, fusionner et diviser des fichiers, compresser avec trois réglages, réorganiser, insérer, faire pivoter ou supprimer des pages, imprimer avec un vrai aperçu, ou présenter un PDF en diaporama plein écran.

Les documents scannés sont particulièrement soignés. Un PDF scanné s'ouvre avec une proposition de reconnaître son texte ; le moteur d'OCR de Windows lit les pages sur place, et le texte devient sélectionnable et copiable, puis est enregistré dans le PDF. *Nettoyer le scan* redresse les pages, blanchit le papier jauni, retire les poussières et les bords sombres, en gardant la mise en page, les tampons et les signatures, dans un nouveau fichier à côté de l'original.

L'application n'a ni compte, ni publicité, ni télémétrie, et ne fait aucune requête réseau d'elle-même. Elle parle 20 langues, suit le mode clair ou sombre de Windows, s'utilise entièrement au clavier et prend en charge les lecteurs d'écran et le contraste élevé. Le code source est sur GitHub, sous licence MIT.

Ce qu'elle n'est pas : PDF Rider fonctionne uniquement sous Windows, il ne modifie le texte déjà présent dans un PDF que ligne par ligne (sans réagencer les paragraphes, et sans toucher aux images), et s'il signe avec un certificat, il ne produit pas à lui seul de signature électronique qualifiée eIDAS. Les limites sont détaillées plus bas.

---

## Fonctionnalités

**Lire**
- Pages nettes à tout zoom (rendu PDF.js), ajustement à la largeur ou à la hauteur, rotation, navigation au clavier
- Onglets dans une seule fenêtre ; un fichier n'est jamais ouvert deux fois ; un onglet glissé hors de la barre prend sa propre fenêtre
- Deux documents côte à côte, chacun avec son zoom, sa page et son défilement
- Diaporama plein écran, avance manuelle ou automatique
- Les images (JPEG, PNG, GIF, BMP, WebP, TIFF) et les BD CBZ s'ouvrent aussi dans un onglet, en lecture seule, une page par image dans l'ordre de lecture ; enregistrez-en une en PDF pour l'annoter ou la signer

**Annoter, signer, remplir**
- Annotations texte (gras, italique, souligné, taille, couleur, alignement), rectangles et cercles, toujours modifiables à la réouverture du fichier
- Surligner, souligner ou barrer le texte même de la page, sur plusieurs lignes ; enregistré comme annotations PDF standard, que les autres lecteurs PDF affichent aussi
- Dessiner à main levée sur une page à la souris, au stylet (sa pression règle l'épaisseur du trait) ou au doigt, et gommer trait par trait ; enregistré comme annotations PDF standard (encre), que les autres lecteurs PDF affichent aussi
- Notes autocollantes : épingler un commentaire à un endroit de la page, affiché en petite icône qui s'ouvre d'un clic ; enregistrées comme notes PDF standard, que les autres lecteurs PDF affichent aussi, et non imprimées ; les notes faites dans d'autres lecteurs sont affichées et conservées
- Signature dessinée à la plume calligraphique sur un grand pavé, ou depuis une image ; une signature dessinée est posée en vectoriel, nette à toute taille, et peut être gardée pour la prochaine fois
- Incruster les annotations : une copie où annotations et champs remplis ne sont plus modifiables
- Signature avec un certificat : depuis Windows (cartes à puce comprises) ou un fichier .pfx, avec un cadre visible ou de façon invisible, dans un nouveau fichier (PAdES, la clé privée ne quitte pas Windows, aucun serveur d'horodatage) ; un PDF signé indique qui l'a signé et s'il a changé depuis
- Modifier le texte : une ligne du texte de la page se modifie sur place, dans sa police, sa taille et sa couleur quand la police a les caractères (sinon la même police installée sur l'ordinateur, ou la plus proche, intégrée au fichier, et l'application le dit) ; l'ancien texte est retiré de la page, et le premier enregistrement se fait dans une copie, « nom - modifié.pdf »
- Caviarder : marquer des zones, du texte sélectionné ou toutes les occurrences d'un mot, puis enregistrer un nouveau fichier où le texte, les images et les dessins sous les marques sont retirés de la page (pas seulement masqués) et ce texte retiré des propriétés du document ; le reste de la page reste du texte
- Remplissage des formulaires : champs texte, cases à cocher, boutons radio ; les valeurs sont enregistrées dans le PDF

**Scans**
- Reconnaissance de texte (OCR) par le moteur intégré à Windows, sur le PC, dans les langues d'OCR installées dans Windows ; le texte est sélectionnable, copiable, enregistré dans le PDF, et exportable en fichier .txt
- Nettoyer le scan : pages droites, papier blanc, sans poussières ni bords sombres du scanner, mise en page et tampons gardés, dans un nouveau fichier (l'original n'est jamais modifié)

**Pages et fichiers**
- Fusion de PDF par glisser-déposer sur la fenêtre ; le texte reste du texte, signets, champs de formulaire et liens sont conservés
- Division : une page par fichier, toutes les N pages, ou par plages
- Compression en trois réglages (Écran, E-book, Impression) dans une copie ; l'original est conservé
- Réorganisation des pages par glisser-déposer (ou au clavier), rotation et suppression ; annotations, liens et signets suivent leurs pages
- Insertion des pages d'un autre PDF (toutes ou une plage) avant ou après n'importe quelle page, ou d'une page blanche
- PDF protégés par mot de passe : le mot de passe est demandé dans l'application et conservé sur tout ce qui est enregistré depuis le document ; le supprimer, ou protéger une copie en AES-256
- Création d'un PDF à partir d'images (JPEG, PNG, TIFF multipage, BMP, GIF, WebP) à leur taille ou sur des pages A4 ou Letter ; export des pages en images PNG ou JPEG de 96 à 600 ppp, avec ou sans les annotations

**Impression et Windows**
- Aperçu avant impression avec les vraies marges de l'imprimante ; annotations, signatures et formulaires remplis s'impriment aussi
- Impression d'un ou plusieurs PDF depuis l'Explorateur de fichiers (clic droit, Imprimer) quand PDF Rider est l'application PDF par défaut
- Définir PDF Rider comme application PDF par défaut depuis l'application, sans droits d'administrateur

**Pour tous**
- Thème clair, sombre ou automatique selon Windows ; les documents ne sont jamais inversés
- Tout au clavier, libellés pour lecteurs d'écran, prise en charge du contraste élevé de Windows
- 20 langues d'interface, à changer dans les Paramètres sans redémarrer

## Limites

- **Windows uniquement.** Windows 10 et 11, 64 bits (x64). Pas de version macOS, Linux, mobile ou web.
- **Texte existant : ligne par ligne ; images : pas du tout.** Modifier le texte change une ligne sur place : une ligne plus longue ne repousse pas le reste du paragraphe, les lignes inclinées ne se modifient pas, les caractères hors des écritures d'Europe de l'Ouest ne s'écrivent que si la police du document les contient déjà, et modifier un PDF signé numériquement invalide sa signature (l'application prévient). Sur un scan, seul le texte invisible de l'OCR se modifie. Le caviardage ne fait que retirer ce que ses marques couvrent.
- **Les signatures ne sont pas qualifiées eIDAS par elles-mêmes.** Une signature dessinée est un dessin ou une image posée sur la page. *Signer avec un certificat* produit une signature numérique (PAdES B-B) avec votre propre certificat ; c'est une signature électronique qualifiée au sens du règlement européen eIDAS seulement si le certificat et la carte qui le porte sont qualifiés. Elle n'est pas horodatée (aucun serveur d'horodatage n'est appelé) : l'heure de signature est celle du PC.
- **L'OCR hors des alphabets d'Europe occidentale n'est pas encore enregistré.** Le texte reconnu dans d'autres écritures (cyrillique, arabe, écritures asiatiques et indiennes, lettres comme le ğ turc ou le ư vietnamien) se sélectionne et se copie après la reconnaissance, mais n'est pas encore conservé à l'enregistrement. La reconnaissance ne propose que les langues d'OCR installées dans Windows, et une page scannée de travers doit d'abord être pivotée.
- **Peu de formats en dehors du PDF.** Les images et les BD CBZ s'ouvrent ; EPUB, MOBI, CBR, DjVu, XPS et CHM, non.
- **Pas encore signé numériquement.** L'installateur et l'exécutable portable ne sont pas signés, donc Windows SmartScreen peut afficher un avertissement avant de les lancer. Le paquet du Microsoft Store est signé par le Store : c'est le téléchargement recommandé.
- **Pas encore dans winget ni Scoop.**
- **Pas une suite PDF complète.** Les PDF ne se créent qu'à partir d'images : pas de conversion depuis ou vers les formats Office, ni de comparaison de documents.

La comparaison avec Adobe Acrobat Reader et Acrobat Pro, fonction par fonction et avec les sources, est dans le [README › Why PDF Rider?](../../README.md#why-pdf-rider) (en anglais).

---

## Logos

Le logo est une page blanche penchée en avant, avec deux traits de vitesse, sur fond cramoisi (`#B3133D` ; coin de page `#F7B6C4`). Merci de garder ses couleurs et ses proportions, et d'écrire le nom **PDF Rider**.

| Aperçu | Fichier | Taille |
|---|---|---|
| <img src="../../src-tauri/icons/icon.svg" width="96" alt="Icône de PDF Rider"> | [icon.svg](../../src-tauri/icons/icon.svg) | Vectoriel (SVG) |
| | [icon-source.png](../../src-tauri/icons/icon-source.png) | PNG 1024 × 1024 |
| | [app-tile-icon-1x1-300x300.png](../../store/listing/en-us/media/logos/app-tile-icon-1x1-300x300.png) | PNG 300 × 300 |
| <img src="../../store/listing/fr-fr/media/logos/box-art-1x1-2160x2160.png" width="160" alt="Visuel carré : icône, nom et l'application"> | Visuel carré, icône et nom avec l'application : [français](../../store/listing/fr-fr/media/logos/box-art-1x1-2160x2160.png), [anglais](../../store/listing/en-us/media/logos/box-art-1x1-2160x2160.png) | PNG 2160 × 2160 |
| <img src="../../store/listing/fr-fr/media/logos/poster-art-2x3-1440x2160.png" width="107" alt="Affiche"> | Affiche : [français](../../store/listing/fr-fr/media/logos/poster-art-2x3-1440x2160.png), [anglais](../../store/listing/en-us/media/logos/poster-art-2x3-1440x2160.png) | PNG 1440 × 2160 |
| <img src="../../store/listing/en-us/media/hero/super-hero-art-16x9-3840x2160.png" width="240" alt="Visuel large : des pages en mouvement, sans texte"> | [Visuel large](../../store/listing/en-us/media/hero/super-hero-art-16x9-3840x2160.png), sans texte | PNG 3840 × 2160 |
| <img src="../social-preview.png" width="240" alt="Bannière : visuel large avec le nom et une phrase de description en anglais"> | [Bannière](../social-preview.png) avec le nom et une phrase de description (en anglais) | PNG 1280 × 640 |

La police de titre de l'application et de la bannière est [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (SIL Open Font License 1.1).

## Captures d'écran

Les captures du Microsoft Store, PNG 1920 × 1080 : la vraie application sur des documents fictifs (noms, lieux et chiffres inventés), chacune sous sa légende. Thème clair et thème sombre. Chacune existe avec l'interface en français et en anglais.

| | Thème | Légende | Anglais |
|---|---|---|---|
| <img src="../../store/listing/fr-fr/media/screenshots/01-sign-dark.png" width="320" alt="Signature dessinée à la plume calligraphique"> | Sombre | Signé. Bouclé. ([taille réelle](../../store/listing/fr-fr/media/screenshots/01-sign-dark.png)) | [EN](../../store/listing/en-us/media/screenshots/01-sign-dark.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/02-ocr-light.png" width="320" alt="Facture scannée, son texte reconnu surligné"> | Clair | Vos scans deviennent du texte. ([taille réelle](../../store/listing/fr-fr/media/screenshots/02-ocr-light.png)) | [EN](../../store/listing/en-us/media/screenshots/02-ocr-light.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/03-clean-dark.png" width="320" alt="Nettoyer le scan, avant et après"> | Sombre | Un scan tout propre. ([taille réelle](../../store/listing/fr-fr/media/screenshots/03-clean-dark.png)) | [EN](../../store/listing/en-us/media/screenshots/03-clean-dark.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/04-tabs-light.png" width="320" alt="Plusieurs PDF en onglets"> | Clair | Tous vos PDF, une seule fenêtre. ([taille réelle](../../store/listing/fr-fr/media/screenshots/04-tabs-light.png)) | [EN](../../store/listing/en-us/media/screenshots/04-tabs-light.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/05-split-dark.png" width="320" alt="Deux documents côte à côte"> | Sombre | Côte à côte. ([taille réelle](../../store/listing/fr-fr/media/screenshots/05-split-dark.png)) | [EN](../../store/listing/en-us/media/screenshots/05-split-dark.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/06-annotate-light.png" width="320" alt="Annotations : rectangle, cercle et texte"> | Clair | Gribouillez avec classe. ([taille réelle](../../store/listing/fr-fr/media/screenshots/06-annotate-light.png)) | [EN](../../store/listing/en-us/media/screenshots/06-annotate-light.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/07-print-light.png" width="320" alt="Aperçu avant impression"> | Clair | Aperçu, puis impression. ([taille réelle](../../store/listing/fr-fr/media/screenshots/07-print-light.png)) | [EN](../../store/listing/en-us/media/screenshots/07-print-light.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/08-merge-dark.png" width="320" alt="Fusion de trois PDF"> | Sombre | Glissez. Fusionnez. Hop ! ([taille réelle](../../store/listing/fr-fr/media/screenshots/08-merge-dark.png)) | [EN](../../store/listing/en-us/media/screenshots/08-merge-dark.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/09-compress-light.png" width="320" alt="Compression en trois réglages"> | Clair | Des fichiers plus légers. ([taille réelle](../../store/listing/fr-fr/media/screenshots/09-compress-light.png)) | [EN](../../store/listing/en-us/media/screenshots/09-compress-light.png) |
| <img src="../../store/listing/fr-fr/media/screenshots/10-slideshow-dark.png" width="320" alt="Diaporama plein écran"> | Sombre | Place au spectacle ! ([taille réelle](../../store/listing/fr-fr/media/screenshots/10-slideshow-dark.png)) | [EN](../../store/listing/en-us/media/screenshots/10-slideshow-dark.png) |

Sans légende, la fenêtre seule (PNG 1280 × 800, interface en anglais sauf la dernière) : [vue principale, sombre](../screenshots/main-page.png), [thème clair](../screenshots/light-theme.png), [côte à côte](../screenshots/side-by-side.png), [OCR](../screenshots/ocr.png), [nettoyage](../screenshots/clean-up.png), [annotations](../screenshots/annotations.png), [signature](../screenshots/signature.png), [aperçu avant impression](../screenshots/print-preview.png), [fusion](../screenshots/merge.png), [compression](../screenshots/compression.png), [paramètres en allemand](../screenshots/i18n.png).

## Bande-annonce

46 secondes, MP4 H.264 1920 × 1080 avec musique (environ 11 Mo) : onglets, OCR, nettoyage de scan, signature, aperçu avant impression. La vraie application, enregistrée sous Windows. La musique est synthétisée par le script de montage et placée sous CC0 ([LICENSE-music.md](../../scripts/store/trailer/LICENSE-music.md)).

<a href="../../store/listing/fr-fr/media/trailer/trailer.mp4"><img src="../../store/listing/fr-fr/media/trailer/thumbnail.png" width="480" alt="Bande-annonce de PDF Rider : lire la vidéo de 46 secondes"></a>

- Français : [trailer.mp4](../../store/listing/fr-fr/media/trailer/trailer.mp4), [vignette](../../store/listing/fr-fr/media/trailer/thumbnail.png)
- Anglais : [trailer.mp4](../../store/listing/en-us/media/trailer/trailer.mp4), [vignette](../../store/listing/en-us/media/trailer/thumbnail.png)

C'est aussi la bande-annonce de la [fiche du Microsoft Store](https://apps.microsoft.com/detail/9NJD0V2MC740) (`store/listing/store.json`).

---

## Liens

- Microsoft Store : https://apps.microsoft.com/detail/9NJD0V2MC740
- Téléchargements (installateur, portable) : https://github.com/pleymor/Pdf-Rider/releases/latest
- Code source : https://github.com/pleymor/Pdf-Rider
- Contact : [issues GitHub](https://github.com/pleymor/Pdf-Rider/issues) (publiques ; il n'y a pas d'adresse e-mail presse)
