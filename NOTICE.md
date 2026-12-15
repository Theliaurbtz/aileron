# Aileron – avis et crédits

Aileron est un logiciel libre sous licence **GPL-3.0-or-later** (voir `LICENSE`).

## Code et données de Souldew

Le dossier `vendor/souldew/` contient du code et des données de **Souldew** (https://github.com/souldewapp/souldew),
sous licence GPL-3.0-or-later, copiés sans modification depuis le commit indiqué dans `vendor/souldew/VERSION` :

- `shared/live/*` : lecture de l'équipe, du combat et du lieu dans la mémoire des jeux Pokémon (Gén 1 à 7) ;
- `shared/catchrate.mjs`, `shared/typechart.mjs` : chances de capture et table des types ;
- `shared/savefile.mjs`, `shared/romid.mjs` : reconnaissance des ROMs et des fichiers de sauvegarde ;
- `server/lib/romloc.mjs` et ses dépendances : données lues dans la ROM (lieux, types, code de combat) ;
- `shared/data/*` : tables d'adresses, noms et types (PokeAPI), voir `vendor/souldew/shared/data/ATTRIBUTION.md`.

Le lecteur intégré reprend aussi des parties du lecteur de Souldew (`web/player.html`, `web/lib/pacer.mjs`, GPL-3.0) :
le rythme des images pour la vitesse ×1 à ×4 (`src/ui/lib/pacer.mjs`, et ses tests `test/pacer.test.mjs`), les réglages
de RetroArch, la conversion `.dsv` de DeSmuME et la recherche de la mémoire de la DS (`src/ui/emu.js`).

Les avis de tiers de Souldew sont dans `vendor/souldew/THIRD_PARTY_NOTICES.md`. Aileron reprend seulement ce code :
ni le nom, ni le logo, ni les images de Souldew.

## Émulateur intégré (inclus)

Le dossier `vendor/emulatorjs/` contient, sans modification de leur code :

- **EmulatorJS** 4.2.3 (https://github.com/EmulatorJS/EmulatorJS, GPL-3.0) : `loader.js`, `src/*.js`, `emulator.css`,
  `compression/`, `localization/en-US.json`. `emulator.min.js` et `emulator.min.css` sont la simple concaténation de
  `src/*.js` (dans l'ordre de `loader.js`) et la copie de `emulator.css`.
- Le cœur **DeSmuME** d'EmulatorJS (paquet npm `@emulatorjs/core-desmume` 4.2.3, https://github.com/EmulatorJS/desmume,
  GPL-2.0-or-later ; il contient aussi la version RetroArch d'EmulatorJS, GPL-3.0) : `cores/desmume-wasm.data`,
  `cores/desmume-legacy-wasm.data`, `cores/reports/desmume.json`.
- Les textes des licences : `vendor/emulatorjs/licenses/`.

Le code source correspondant est aux adresses ci-dessus (versions 4.2.3).

## Archipelago

Le connecteur intégré (`src/ui/lib/connector.mjs`, `src/apserver.mjs`) répond comme le script
`data/lua/connector_bizhawk_generic.lua` d'Archipelago (https://github.com/ArchipelagoMW/Archipelago, licence MIT) :
même protocole, réécrit en JavaScript.

## Logiciels utilisés, non inclus

- **BizHawk** (https://github.com/TASEmulators/BizHawk, licence MIT) : l'émulateur. Aileron le lance ; il peut le
  télécharger depuis les versions officielles, sans le modifier.
- **Archipelago** (https://archipelago.gg) : Aileron charge son connecteur Lua pour BizHawk, sans le modifier.

Pokémon est une marque de Nintendo, Creatures Inc. et Game Freak. Aileron ne contient aucun jeu.
