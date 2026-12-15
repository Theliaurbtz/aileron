// Réglages et bibliothèque de l'appli : un fichier JSON dans le dossier de données d'Electron (%APPDATA%\Aileron).
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const DEFAULTS = {
  engine: 'integre', // 'integre' : l'émulateur dans l'appli (DS) ; 'bizhawk' : lancer BizHawk à côté
  volume: 0.6, // volume de l'émulateur intégré
  bizhawkPath: '', // chemin d'EmuHawk.exe
  archipelagoDir: '', // dossier d'installation d'Archipelago
  apMode: false, // ajouter le connecteur d'Archipelago au lancement
  apServer: 'archipelago.gg:62266', // dernière partie rejointe
  apPassword: '',
  apName: '',
  startApClient: true, // ouvrir aussi le client BizHawk d'Archipelago en mode Archipelago
  live: true, // panneau en direct
  liveInterval: 20, // images entre deux copies de la mémoire
  autosaveMin: 10, // 0 = pas de sauvegarde automatique
  quickSlot: 1, // emplacement de la sauvegarde rapide
  panelOnTop: true,
  typesOnTop: true,
  games: [], // { id, path, name, system, code, title, region, lang, addedAt, lastPlayed, bizName, romHash }
};

export class Store {
  constructor(dir) {
    this.file = join(dir, 'config.json');
    mkdirSync(dir, { recursive: true });
    let data = {};
    try {
      data = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      data = {};
    }
    this.data = { ...DEFAULTS, ...data };
    if (!Array.isArray(this.data.games)) this.data.games = [];
  }

  get(key) {
    return this.data[key];
  }

  set(patch) {
    Object.assign(this.data, patch);
    this.save();
    return this.data;
  }

  game(id) {
    return this.data.games.find((g) => g.id === id) || null;
  }

  updateGame(id, patch) {
    const g = this.game(id);
    if (g) Object.assign(g, patch);
    this.save();
    return g;
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }
}
