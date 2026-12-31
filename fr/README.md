# <img src="../img/mark.svg" alt="" width="39"> Substellar Atlas

[简体中文](../zh-Hans/README.md) · [繁體中文](../zh-Hant/README.md) · [English](../en/README.md) · **Français** · [Español](../es/README.md) · [Italiano](../it/README.md) · [日本語](../ja/README.md)

<p align="center">
  <img src="../docs/demo/constellation_globe.png" width="100%">
</p>

**Site web** : https://higashimado.github.io/SubstellarAtlas/

Substellar Atlas est une visualisation construite sur le concept du *point substellaire*. La sphère céleste est projetée sur la surface de la Terre, et les deux sont superposées. Sur cette carte, chaque corps céleste se trouve à l'emplacement géographique de son point substellaire, dérivant avec la Terre et tournant lentement avec une période de 23 h 56 min. L'interaction du ciel et de la Terre révèle naturellement où chaque type d'événement astronomique est visible à travers le globe : jour et nuit, planètes, comètes, objets du ciel profond, éclipses, aurores, satellites artificiels, et plus encore.

## Concept

> 仲春春分，夕出郊奎、娄、胃东五舍，为齐；仲夏夏至，夕出郊东井、舆鬼、柳东七舍，为楚；仲秋秋分，夕出郊角、亢、氐、房东四舍，为汉；仲冬冬至，晨出郊东方，与尾、箕、斗、牵牛俱西，为中国。—— 《史记·天官书》
>
> *— Sima Qian, Mémoires historiques, « Traité des offices célestes » (Ier s. av. J.-C.) : selon la loge lunaire près de laquelle Mercure apparaît aux équinoxes et aux solstices, chaque région du royaume (Qi, Chu, Han, les États du Centre) se voit attribuer son propre quartier du ciel. Une première formulation du fēnyě.*

<p align="center">
  <img src="../docs/demo/xingguan.png" width="100%">
</p>

Le ciel a ses constellations ; la Terre a ses régions. Relier les phénomènes du ciel aux régions du sol est une idée aussi ancienne que l'astronomie et l'astrologie elles-mêmes : la Chine ancienne associait les vingt-huit loges lunaires aux Neuf Provinces et aux États féodaux à travers le **分野** (*fēnyě*, « allocation de champs »), tandis que dans le monde gréco-romain, Ptolémée proposait des correspondances entre les douze signes du zodiaque et les nations. Certains ont jugé ce schéma tiré par les cheveux, mais il révélait une symétrie et un isomorphisme entre le ciel et la Terre, une correspondance qui a nourri l'imagination et la réflexion de toutes les époques depuis.

La géodésie moderne donne à ce lien une forme rigoureuse : ```lat = Dec, lon = RA − GMST```. Concrètement, un corps projeté verticalement sur la Terre rencontre la surface en son point substellaire, unique et calculable avec exactitude. Comparée à une carte du monde statique, la carte stellaire projetée présente les caractéristiques suivantes :

* **Rotation vers l'ouest** : la carte stellaire tourne avec la sphère céleste sur un jour sidéral, exactement à l'inverse de la rotation propre de la Terre, de sorte que les étoiles dérivent lentement vers l'ouest au-dessus du sol fixe.
* **Est-ouest inversé** : l'observateur regarde la carte stellaire depuis l'extérieur, à l'opposé du regard porté vers le ciel nocturne depuis l'intérieur, de sorte que l'est et l'ouest sont inversés par rapport à l'observation ordinaire.
* **Le plus proche paraît plus grand** : les corps sont dessinés à leur taille apparente, non physique ; la Lune, toute proche, paraît bien plus grande que les planètes lointaines.

## Fonctionnalités

### Couches et vues

Le sélecteur de couches de données se trouve en haut à gauche de la page. En haut à droite figurent, dans l'ordre, la barre de recherche, le bouton de localisation, le sélecteur de couches de la carte et le bouton de vue. Une fois une épingle placée, un bouton qui y ramène apparaît à gauche du bouton de localisation.

Le sélecteur de couches de données active les couches développées et intégrées par le site :

| Catégorie | Couches |
|---|---|
| Étoiles / Constellations / Xingguan | Étoiles, objets du ciel profond, la Voie lactée, pluies de météores, constellations / xingguan / astérismes, étiquettes multilingues, lignes de référence des coordonnées |
| Soleil / Lune | Rendu des disques, rendu des phases, voiles de lumière solaire / lunaire |
| Planètes / Comètes | Rendu des disques, rendu des phases, lunes joviennes / saturniennes, astéroïdes, comètes, liste d'événements |
| Éclipses | Liste des événements, zone de visibilité, ombre en temps réel, circonstances locales et diagrammes |
| Pollution lumineuse | Rendu des données (D. J. Lorenz) |
| Couverture nuageuse | Rendu des données (EUMETSAT, Open-Meteo, EarthEnv MODCF, ECMWF ERA5) |
| Aurore | Rendu des données (NOAA SWPC OVATION) |
| Satellites | Rendu des données (CelesTrak) |

Le sélecteur de couches de la carte change le fond de carte et active ou désactive les grilles de coordonnées et les voiles de lumière. Le fond de carte utilise un thème sombre : [CARTO Dark Matter](https://github.com/cartodb/basemap-styles) par défaut, avec d'autres thèmes au choix, dont [Stadia Alidade Smooth Dark](https://docs.stadiamaps.com/map-styles/alidade-smooth-dark/), [Esri Dark Gray Canvas](https://www.esri.com/) et [OpenFreeMap Dark](https://openfreemap.org/).

Le bouton de vue permet de passer de la carte plane à la vue en globe. Dans la vue en globe, la Terre flotte au milieu du véritable ciel étoilé : les corps situés du côté visible apparaissent en icônes gravées à leur point substellaire, tandis que ceux du côté opposé figurent dans le ciel nocturne derrière la Terre. Faire glisser le globe le fait tourner ; un zoom suffisant ramène à la carte plane.

### Boussole de l'observateur

La **boussole de l'observateur** est un outil pour lire les azimuts des corps célestes depuis un lieu donné. Un double-clic n'importe où sur la carte la fait apparaître et la verrouille. Lorsque les couches concernées sont activées, une boussole verrouillée peut afficher :
- les directions du lever et du coucher du Soleil, l'azimut actuel du Soleil et sa trajectoire du jour ;
- les directions du lever et du coucher de la Lune, l'azimut actuel de la Lune et sa trajectoire du jour ;
- l'enveloppe annuelle des trajectoires quotidiennes du Soleil ;
- les azimuts actuels des planètes visibles dans le ciel.

Un clic sur une icône ou une étiquette de la boussole étend son **rayon d'azimut**. Lorsque la boussole est affichée, un clic sur le point substellaire d'un corps trace le grand cercle reliant le lieu de l'observateur à ce point. Le panneau d'information à droite donne des renseignements détaillés sur le lieu ainsi que les données d'observation du jour pour le Soleil, la Lune et les planètes ; un clic sur une heure dans le panneau de données mène à cet instant, et un clic sur « Heure locale » règle l'horloge sur le fuseau horaire du lieu.

<p align="center">
  <img src="../docs/demo/compass_sunrise.png" width="100%">
</p>

### Voiles de lumière solaire et lunaire

L'activation de la couche du Soleil ou de la Lune fait également apparaître son voile de lumière. Le voile solaire est constitué de quatre bandes de luminosité constante, correspondant respectivement au plein jour et aux crépuscules civil, nautique et astronomique. Le voile lunaire varie en luminosité selon l'éclat de la Lune : le plus brillant à la pleine Lune, presque invisible près de la nouvelle Lune. Pendant une éclipse de Lune, il prend une teinte rouge rouille qui s'accentue avec la magnitude de l'ombre. Le sélecteur de couches de la carte active ou désactive les voiles de lumière.

<p align="center">
  <img src="../docs/demo/lunar_eclipse_globe.png" width="100%">
</p>

### Gravures célestes

Le Soleil, la Lune, les planètes et certaines comètes (les corps qui présentent un disque visible) apparaissent sur la carte sous forme d'icônes façon gravure, dans le style des planches gravées que le fabricant d'instruments d'optique et cartographe britannique [John Browning](https://en.wikipedia.org/wiki/John_Browning_(scientific_instrument_maker)) a publiées dans les *Monthly Notices of the Royal Astronomical Society* en 1870. Chaque disque sous-tend exactement son diamètre apparent sur la carte et varie donc avec la distance du corps à la Terre ; l'ombre portée sur le disque est rendue à partir de son angle de phase. Pour les corps du Système solaire, la taille de rendu sur la carte correspond au diamètre apparent comme suit :

- le Soleil et la Lune s'étendent au plus sur environ 0,53°, soit environ 60 km projetés sur la surface de la Terre, la taille d'une ville géante ;
- Jupiter s'étend au plus sur environ 50″, soit environ 1,5 km à la surface, la taille d'un grand quartier ;
- Uranus s'étend au plus sur environ 4″, soit environ 120 m à la surface, la taille d'un terrain de football réglementaire.


<p align="center">
  <img src="../docs/demo/jupiter_over_hong_kong.png" width="100%">
</p>

### Trajectoires des corps

La couche Planètes et Comètes propose une liste d'événements liés aux conjonctions et aux oppositions, avec des filtres associés à des corps particuliers. Une fois l'épingle placée, « Visibles ici » ne retient que les événements observables depuis ce lieu la nuit concernée. Un clic sur un événement mène à l'endroit où se trouve le corps à l'instant où il se produit. À l'arrivée, la trajectoire de la planète ou de la comète au fil des jours entourant l'événement s'ouvre automatiquement, marquant sa position aux dates successives à un intervalle donné. Un clic sur une étiquette temporelle le long de la trajectoire mène à cet instant. Au-delà de la Lune et des planètes, la liste d'événements couvre actuellement trois des plus grands astéroïdes (Cérès, Pallas, Vesta) et une sélection de comètes. Celle-ci comprend les comètes brillantes découvertes entre 2000 et 2026 qui atteignent la magnitude apparente 6 ou davantage (telles que [Tsuchinshan–ATLAS](https://fr.wikipedia.org/wiki/Com%C3%A8te_Tsuchinshan-ATLAS)), ainsi que des comètes périodiques comme Encke et Pons-Brooks.

<p align="center">
  <img src="../docs/demo/planet_trajectories_perseids.png" width="100%">
</p>

### Interaction avec les éclipses

Pendant une éclipse, la carte affiche les courbes enveloppes préchargées de sa zone de visibilité ainsi que l'anneau enveloppe calculé en temps réel pour la zone de visibilité instantanée. Le panneau de gauche présente la liste des éclipses de 2000 à 2099, que « Visibles ici » permet de filtrer une fois l'épingle placée ; le panneau de droite présente la prochaine éclipse visible depuis le lieu sélectionné, ainsi que les circonstances locales de toute éclipse en cours.

L'ombre en temps réel d'une éclipse de Soleil est remplie de hachures façon gravure. La pénombre est divisée en paliers de 0,2 de magnitude : plus la magnitude est grande, plus les traits sont serrés, avec des hachures croisées dans la zone la plus profonde, et l'ombre est marquée en or. Des clics successifs sur le bouton de la couche des éclipses n'affichent plus que les lignes d'égale magnitude, puis masquent l'ombre en temps réel.

<p align="center">
  <img src="../docs/demo/solar_eclipse_globe.png" width="100%">
</p>

Le diagramme d'éclipse de Lune se présente sur un fond de **carte de l'ombre** de la pénombre et de l'ombre de la Terre, montrant le passage de la Lune à travers elles. Le diagramme d'éclipse de Soleil est un **tracé céleste** du Soleil au cours de l'événement. Sous chaque diagramme figurent la hauteur et l'azimut de la Lune ou du Soleil au maximum de l'éclipse et à chaque contact.

<p align="center">
  <img src="../docs/demo/lunar_eclipse_diagram.png" width="36%">
  &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../docs/demo/solar_eclipse_diagram.png" width="36%">
  <br>
</p>

### Épingle et fiches de données

Un clic n'importe où sur la carte y place une épingle. Lorsque les couches concernées sont activées, une fiche de données du lieu s'ouvre à côté de l'épingle, avec un onglet par couche si plusieurs sont actives. Une fiche fermée se rouvre avec le bouton situé en bas à droite de l'épingle. Les fiches disponibles sont :

| Fiche | Contenu |
|---|---|
| Éclipses | Diagramme et horaires de l'éclipse, prochaine éclipse visible depuis le lieu |
| Couverture nuageuse | Couverture nuageuse horaire de trois jours en arrière à sept jours en avant, climatologie mensuelle et horaire |
| Pollution lumineuse | Luminosité du zénith année par année |
| Aurore | Indice Kp de la semaine écoulée et des trois prochains jours, perspectives à 27 jours, seuil de visibilité du lieu |
| Pluies de météores | Courbe du ZHR mesuré, hauteur du radiant, nombre de météores attendus par heure pour la nuit |

<p align="center">
  <img src="../docs/demo/clouds_card.png" width="100%">
</p>

### Environnement proche de la Terre

Outre les couches astronomiques, le projet intègre des données de pollution lumineuse, de couverture nuageuse, d'aurore et de satellites, qui peuvent être superposées. Pour éviter que les informations ne se brouillent, un mécanisme de conflit de couches ferme automatiquement les couches incompatibles. Les couches de constellations, de pollution lumineuse et de nuages, par exemple, s'excluent mutuellement. Les couches de pollution lumineuse et d'aurore suivent les conventions de couleur de leurs sites sources. La couche de satellites dessine les traces au sol en vert bronze, les segments dorés marquant les endroits où l'éclat d'un satellite peut être observé depuis le sol. La section satellites du panneau d'information à droite présente les passages du jour, tandis que les fiches de données à côté de l'épingle fournissent les renseignements d'observation sur la pollution lumineuse, les nuages et l'aurore. Les données d'aurore et de satellites sont des prévisions en quasi-temps réel : une fois les données périmées, la couche est verrouillée et grisée.

<p align="center">
  <img src="../docs/demo/multi_layers.png" width="100%">
</p>

La couche de nuages choisit sa source de données selon l'instant sélectionné : images de satellites géostationnaires de juin 2021 à aujourd'hui, prévision nuageuse pour les trois prochains jours, et climatologie nuageuse moyennée sur plusieurs années pour tout autre instant. Deux climatologies sont proposées, MODCF et ERA5 : la première est donnée par mois, la seconde est en outre détaillée selon l'heure du jour.

### Disposition sur téléphone

Sur téléphone, le site s'ouvre dans la vue en globe et la carte occupe tout l'écran. Les deux sélecteurs de couches et les panneaux latéraux se réunissent dans un tiroir en bas de l'écran, réparti en trois pages : calques, lieu et événements. Faire glisser le tiroir vers le haut ou vers le bas permet de passer entre trois hauteurs. Toucher la carte pour y placer une épingle le fait monter automatiquement et affiche les informations du lieu et la fiche de données. Quand le tiroir est replié, le nom du lieu s'affiche au-dessus de l'épingle. La flèche à droite de la barre temporelle ouvre les pas de temps, les vitesses de lecture et le saut au prochain événement, avec en dessous la phase lunaire, le mode d'affichage et la langue. En orientation paysage, le tiroir se place à droite de l'écran.

<p align="center">
  <img src="../docs/demo/phone_globe.png" width="36%">
  &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;
  <img src="../docs/demo/phone_layers.png" width="36%">
  <br>
</p>

## Jeux de données

### Éclipses (2000–2099)

Le projet utilise les vecteurs de position du Soleil et de la Lune fournis par [Astronomy Engine](https://github.com/cosinekitty/astronomy) 2.1.19 pour calculer les 226 éclipses de Soleil et 228 éclipses de Lune entre 2000 et 2099. Le jeu de données contient les éléments de Bessel servant à déterminer les heures et les positions des contacts de chaque éclipse de Soleil, ainsi que les courbes enveloppes au sol qui décrivent sa zone de visibilité (ligne centrale de l'ombre, limites nord et sud de l'ombre, lignes d'iso-magnitude, limites nord et sud de la pénombre, lignes de maximum au lever et au coucher du Soleil, courbes de lever et de coucher, etc.) ; le jeu de données des éclipses de Lune ne contient qu'un index.

**Note :** l'ombre en temps réel et la zone de visibilité d'une éclipse de Soleil, ainsi que la zone de visibilité d'une éclipse de Lune, ne font pas partie du jeu de données : elles sont calculées en temps réel par les mêmes algorithmes.

**Structure des répertoires**

| Fichier | Contenu |
|---|---|
| [`data/eclipses/solar.json`](../data/eclipses/solar.json) | Index des éclipses de Soleil |
| [`data/eclipses/lunar.json`](../data/eclipses/lunar.json) | Index des éclipses de Lune |
| [`data/eclipses/events/`](../data/eclipses/events/) `<date>.json` | Zone de visibilité des éclipses de Soleil |
| [`data/eclipses/README.md`](../data/eclipses/README.md) | Notes sur le format |


### Noms d'étoiles traditionnels chinois

Le projet fournit un jeu de données multilingue de noms d'étoiles traditionnels chinois indexés par HIP, comptant actuellement 3 035 noms d'étoiles et 312 entrées de xingguan (offices stellaires). Les entrées s'appuient principalement sur le catalogue de noms d'étoiles traditionnels chinois de la communauté [Stellarium](https://stellarium.org/), avec des entrées complémentaires tirées du [site personnel de Yu Zhaohuan](https://yzhxxzxy.github.io/cn/index.html), de [Guanjin0562](https://github.com/Guanjin0562/stellarium/tree/chinese-skyculture-enhancement), de Wikipédia et d'autres ressources collaboratives. Les lignes des xingguan chinois proviennent des données célestes de d3-celestial. Les traductions multilingues (anglais, français, espagnol, italien) proposent à la fois une transcription phonétique et une traduction sémantique.

<p align="center">
  <img src="../docs/demo/xingguan_translation_wudizuo.png" width="80%">
</p>

**Structure des répertoires**

| Fichier | Contenu |
|---|---|
| [`data/sky/names.cn.json`](../data/sky/names.cn.json) | Informations sur les xingguan |
| [`data/sky/lines.cn.geojson`](../data/sky/lines.cn.geojson) | Lignes des xingguan |
| [`data/sky/i18n/`](../data/sky/i18n/) `<locale>/stars.json` | Noms d'étoiles traditionnels et traductions |
| [`data/sky/i18n/`](../data/sky/i18n/) `<locale>/constellations.cn.json` | Noms des xingguan et traductions |


### Noms de lieux en Chine continentale

Le projet s'appuie principalement sur la base cities15000 de [GeoNames](https://www.geonames.org/) pour la recherche directe et inverse, mais ses coordonnées de villes et ses noms multilingues sont souvent incomplets. Pour la Chine continentale, le projet reprend la liste 2023 des localités de niveau cantonal de [OSMChina-coverage](https://github.com/OSMChina/OSMChina-coverage), la convertit en JSON et la fusionne dans la base de données des villes de GeoNames. Il complète aussi les traductions chinoises de certains noms de lieux de GeoNames, assurant une couverture bilingue chinois/japonais en Asie de l'Est.

<p align="center">
  <img src="../docs/demo/place_lookup.png" width="80%">
</p>

**Structure des répertoires**

| Fichier | Contenu |
|---|---|
| [`data/places/cities.json.gz`](../data/places/cities.json.gz) | Base de noms de lieux enrichie |
| [`data/places/name-patches.json`](../data/places/name-patches.json) | Compléments de noms chinois/japonais |

## Crédits et licence

Le code propre au projet est publié sous [**GNU General Public License v3.0**](../LICENSE) ; le code, les données et les polices tiers restent sous leurs licences respectives.

| Usage | Composant (version) | Auteur / Source | Licence |
|---|---|---|---|
| Moteur cartographique | [Leaflet](https://leafletjs.com/) 1.9.4 | Volodymyr Agafonkin | BSD-2-Clause |
| Rendu vectoriel du fond de carte | [MapLibre GL JS](https://maplibre.org/) 5.9.0 | MapLibre | BSD-3-Clause |
| Rendu vectoriel du fond de carte | [MapLibre GL Leaflet](https://github.com/maplibre/maplibre-gl-leaflet) 0.1.4 | MapLibre | ISC |
| Données cartographiques | [OpenStreetMap](https://www.openstreetmap.org/copyright) | communauté OpenStreetMap | ODbL |
| Tuiles cartographiques | [CARTO Dark Matter](https://carto.com/basemaps) | CARTO | © CARTO |
| Tuiles cartographiques | [Stadia Alidade Smooth Dark](https://stadiamaps.com/) | Stadia Maps / OpenMapTiles | © Stadia Maps © OpenMapTiles |
| Tuiles cartographiques | [Esri Dark Gray Canvas](https://www.esri.com/) | Esri | © Esri |
| Tuiles cartographiques | [OpenFreeMap Dark](https://openfreemap.org/) | OpenFreeMap / OpenMapTiles | © OpenFreeMap © OpenMapTiles |
| Terminateur jour/nuit | [Leaflet.Terminator](https://github.com/joergdietrich/Leaflet.Terminator) 1.1.0 | Jörg Dietrich | MIT |
| Astronomie | [Astronomy Engine](https://github.com/cosinekitty/astronomy) 2.1.19 | Don Cross | MIT |
| Position du Soleil | [SunCalc](https://github.com/mourner/suncalc) 1.9.0 | Volodymyr Agafonkin | BSD-2-Clause |
| Calendrier lunaire | [lunar-javascript](https://github.com/6tail/lunar-javascript) 1.7.7 | 6tail | MIT |
| Lignes de constellations | [d3-celestial](https://github.com/ofrohn/d3-celestial) | Olaf Frohn | BSD |
| Données stellaires | [HYG database](https://www.astronexus.com/projects/hyg) | David Nash | CC BY-SA 4.0 |
| Données stellaires | [Gaia DR3](https://www.cosmos.esa.int/gaia) | ESA / Gaia / DPAC | CC BY-NC 3.0 IGO |
| Noms d'étoiles traditionnels chinois | [Stellarium](https://stellarium.org/) | communauté Stellarium | CC BY-SA |
| Noms d'étoiles traditionnels chinois | [Guanjin0562](https://github.com/Guanjin0562/stellarium/tree/chinese-skyculture-enhancement) | Guanjin0562 | GPL-2.0 |
| Lunes de Saturne | [TASS 1.7](https://ftp.imcce.fr/pub/ephem/satel/tass17/) | Vienne & Duriez / J. Gajdosik | MIT |
| Comètes / Astéroïdes | [JPL](https://ssd.jpl.nasa.gov/) · [MPC](https://www.minorplanetcenter.net/) | JPL · MPC | Domaine public |
| Objets du ciel profond | [OpenNGC](https://github.com/mattiaverga/OpenNGC) | Mattia Verga | CC BY-SA 4.0 |
| Éclipses | [EclipseWise](https://www.eclipsewise.com/) | Fred Espenak | © Espenak |
| Pollution lumineuse | [Atlas de pollution lumineuse](https://djlorenz.github.io/astronomy/lp/) | David J. Lorenz | © Lorenz |
| Climatologie nuageuse | [EarthEnv MODCF](https://www.earthenv.org/cloud) | Wilson & Jetz 2016 | CC BY-NC 4.0 |
| Climatologie nuageuse | [Moyennes mensuelles ERA5](https://cds.climate.copernicus.eu/) | Copernicus Climate Change Service | Licence Copernicus |
| Imagerie satellite des nuages | [EUMETSAT](https://view.eumetsat.int/) | EUMETSAT | © EUMETSAT |
| Prévision de nébulosité | [Open-Meteo](https://open-meteo.com/) | Open-Meteo | CC BY 4.0 |
| Prévision d'aurores | [NOAA SWPC](https://www.swpc.noaa.gov/) | NOAA | Domaine public |
| Flux des pluies de météores | [Global Meteor Network](https://globalmeteornetwork.org/flux/) | Global Meteor Network | CC BY 4.0 |
| Propagation de satellites | [satellite.js](https://github.com/shashwatak/satellite-js) 5.0.0 | Shashwat Kandadai | MIT |
| Éléments orbitaux de satellites (TLE) | [CelesTrak](https://celestrak.org/) | T. S. Kelso | Domaine public |
| Recherche de noms de lieux | [GeoNames](https://www.geonames.org/) | GeoNames | CC BY 4.0 |
| Lieux de Chine continentale | [OSMChina-coverage](https://github.com/OSMChina/OSMChina-coverage) | OSMChina | GPL-3.0 |
| Polices latines | [Spectral](https://fonts.google.com/specimen/Spectral) | Production Type | OFL |
| Polices CJC | [Source Han Serif](https://github.com/adobe-fonts/source-han-serif) | Adobe | OFL |
| Police d'inscription | [Cinzel](https://fonts.google.com/specimen/Cinzel) | Natanael Gama | OFL |
| Lecture d'archives de tuiles | [PMTiles](https://github.com/protomaps/PMTiles) 4.5.0 | Protomaps | BSD-3-Clause |
| Décompression | [Pako](https://github.com/nodeca/pako) 2.1.0 | Nodeca | MIT |
