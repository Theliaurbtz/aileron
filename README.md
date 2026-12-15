# Aileron

Un émulateur simple, en français, pour la **DS** : le jeu tourne dans la fenêtre de l'appli, avec une bibliothèque,
des sauvegardes faciles, la vitesse ×1 à ×4, une table des types et un **panneau en direct** pour Pokémon (lieu,
combat, chances de capture, équipe). **Archipelago** s'y connecte comme à BizHawk. Conçu d'abord pour
**Pokémon Noir**. L'appli peut aussi lancer ton **BizHawk** à côté (et c'est ce qu'elle fait pour les jeux Game Boy / GBA).

L'ergonomie s'inspire de Souldew, et la lecture de la mémoire des jeux vient de son code (GPL-3.0, voir `NOTICE.md`).

## Installer

1. Décompresse `Aileron-0.2.4-windows-x64.zip` où tu veux (par exemple `C:\Jeux\Aileron`).
2. Lance `Aileron.exe`. Windows peut afficher « Windows a protégé votre ordinateur », car l'appli n'est pas signée :
   clique sur **Informations complémentaires**, puis sur **Exécuter quand même**.
3. Rien d'autre pour les jeux DS. BizHawk n'est utile que si tu choisis « BizHawk à côté » dans **Réglages** (ou pour
   les jeux Game Boy / GBA) : choisis le tien (2.11.1 conseillée) ou clique sur **Installer BizHawk 2.11.1**.

## Jouer

- **Bibliothèque** : glisse ta ROM (.nds, .gba, .gb, .gbc, ou un .zip qui en contient une), puis clique sur **Jouer**. Le jeu DS s'ouvre dans sa
  fenêtre, avec le **panneau en direct** à droite (bouton « Panneau » pour le cacher).
- **Touches** : X = A, C = B, S = X, D = Y, Q = L, E = R, Entrée = Start, V = Select, flèches = croix. L'écran du bas
  se touche à la souris. P = pause, M = couper le son, F11 = plein écran. Pour changer les touches : **Réglages →
  Touches de la DS** (clique sur une touche, puis appuie sur la nouvelle). Une manette branchée marche directement.
- **Écrans** : le bouton ⇆ met les deux écrans côte à côte (⇅ pour revenir l'un sur l'autre) ; l'appli s'en souvient.
- **Vitesse** : boutons ×1 ×2 ×3 ×4 en haut, ou Tab pour passer de ×1 à la vitesse rapide. « réel ×… » montre ce que
  ton PC atteint : l'émulateur intégré (DeSmuME en WebAssembly) dépasse rarement ×2 en ville sur un PC moyen.
- Avec « BizHawk à côté » : BizHawk s'ouvre avec sa console Lua, laisse-la ouverte.
- **Table des types** : bouton en bas à gauche, ou 📊 dans le panneau.

- **Continuer** : en haut de la bibliothèque, relance ton dernier jeu en un clic.
- **Capture d'écran** : F12 ou 📷 dans la fenêtre du jeu, rangée dans `Images\Aileron`.

## Mettre à jour

**Réglages → Mises à jour** : « Installer depuis un zip… » met en place une nouvelle version (le zip
`Aileron-x.y.z-windows-x64.zip`, sans le décompresser toi-même). Aileron se ferme, se met à jour et se rouvre.
Tes sauvegardes, ta bibliothèque et tes réglages ne sont pas dans le dossier de l'appli : ils restent. Si quelque chose
échoue, l'ancienne version est gardée (détails dans `mise-a-jour.log`, dossier des données). Quand les versions seront
publiées sur GitHub, l'appli les proposera toute seule (bouton « Mettre à jour »).

## Sauvegardes

- **Sauvegarde en jeu** (celle du menu du jeu) : au premier lancement d'un jeu dans l'émulateur intégré, l'appli
  reprend celle de BizHawk (`NDS\SaveRAM`) si elle la trouve. Onglet **Sauvegardes** : « Reprendre celle de BizHawk »
  et « Copier vers BizHawk » pour passer d'un émulateur à l'autre (l'ancienne est toujours copiée avant).
- **Sauvegarde rapide / chargement rapide** : 💾 / 📂 dans la fenêtre du jeu, ou F5 / F8 (avec BizHawk : Maj+F1 / F1).
- Les sauvegardes d'**état** ne passent pas d'un émulateur à l'autre (chaque émulateur a son format) : celles de
  BizHawk restent dans BizHawk, celles de l'émulateur intégré dans l'appli.
- **Sauvegardes nommées**, **sauvegarde automatique** (toutes les 10 minutes, les 3 dernières gardées).
- **Importer une sauvegarde en jeu** : glisse ton `.SaveRAM` (BizHawk : `NDS\SaveRAM`), `.sav`, `.srm` ou `.dsv`
  dans la bibliothèque, ou clique sur ⋯ → « Importer une sauvegarde en jeu » sur la carte du jeu (l'ancienne
  sauvegarde est copiée avant).
- **Sauvegarde en jeu ou sauvegarde d'état ?** Celle du menu du jeu (`.SaveRAM`) passe d'un émulateur à l'autre. Une
  sauvegarde d'état (`QuickSave`, `.State`, dossier `NDS\State` de BizHawk) est une photo de la console : elle ne
  s'ouvre que dans BizHawk, même renommée en `.nds`. Pour passer ta partie dans Aileron : dans BizHawk, charge ton
  état, sauvegarde dans le menu du jeu, ferme BizHawk, puis dans Aileron 💾 → « Reprendre celle de BizHawk ».

## Archipelago

- Il faut la ROM **anglaise** de Pokémon Noir (USA / Europe, code IRBO), le monde Noir/Blanc de la communauté et
  Archipelago installé (l'appli utilise son client BizHawk).
- **Rejoindre une partie** (onglet Archipelago, en haut, ou bouton 🌐 sur la carte de Pokémon Noir dans la
  bibliothèque) : mets l'adresse du serveur (par exemple
  `archipelago.gg:62266`), ton nom de joueur et le mot de passe s'il y en a un, choisis le jeu (ta ROM patchée ou ton
  fichier `.apblack`), puis **▶ Rejoindre**. « 📡 Tester le serveur » vérifie que le serveur répond (version, mot de
  passe demandé ou non) **sans** te connecter. L'appli lance le jeu et le client d'Archipelago déjà réglé sur le
  serveur : il se connecte tout seul avec le nom inscrit dans la ROM patchée (l'appli te prévient s'il diffère de
  celui que tu as tapé).
- L'émulateur intégré parle au **client BizHawk d'Archipelago** exactement comme le script de BizHawk (port 43055) :
  rien à installer de plus. La barre du jeu affiche « Archipelago connecté » quand le client l'a trouvé.
- Onglet **Archipelago** → **Régler Archipelago pour passer par l'appli** : quand tu ouvres ton `.apblack` dans le
  lanceur d'Archipelago, le jeu s'ouvre dans l'appli, prêt pour le client.
- Sinon, active le **mode Archipelago** dans la bibliothèque, lance la ROM patchée, puis ouvre le client BizHawk
  d'Archipelago (l'appli l'ouvre pour toi si elle trouve Archipelago).

## Versions de Pokémon Noir

| Version | Jouer | Panneau en direct | Archipelago |
|---|---|---|---|
| Anglaise (USA / Europe) | ✅ | ✅ | ✅ |
| Française, allemande, espagnole, italienne | ✅ | à vérifier en jeu | ❌ (ROM anglaise demandée) |

## Si quelque chose ne marche pas

**Réglages → Diagnostic** : crée un fichier (sans ta ROM ni ta sauvegarde) à envoyer. Coche « joindre la mémoire »
si le panneau se trompe.

## Pour les développeurs

```
npm install
npm test            # tests (lecture mémoire, sauvegardes, host.yaml, connecteur Archipelago, vitesse)
npm start           # lancer l'appli
npm run dist:win    # construire le .zip Windows
```

- `src/main.mjs` : fenêtres et IPC · `src/session.mjs` : lancement de BizHawk et ordres au Lua
- `src/live.mjs` : panneau en direct (code de Souldew dans `vendor/souldew`) · `src/saves.mjs` : sauvegardes
- `src/archipelago.mjs`, `src/bizhawk.mjs` · `lua/compagnon.lua` : le script chargé dans BizHawk
- `src/integrated.mjs` : l'émulateur intégré côté appli (fenêtre, fichiers, sauvegardes) · `src/apserver.mjs` :
  le serveur TCP pour Archipelago · `src/ui/emu.js` : EmulatorJS + DeSmuME · `src/ui/lib/connector.mjs` : les
  requêtes d'Archipelago · `src/ui/player.*` : la fenêtre du jeu
- `src/ui/` : les pages

Licence : GPL-3.0-or-later.
