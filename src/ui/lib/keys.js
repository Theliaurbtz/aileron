// Les touches de la DS : numéro de bouton d'EmulatorJS, nom, touche du clavier par défaut (keyCode + texte affiché).
// Des lettres présentes au même endroit en AZERTY et en QWERTY autant que possible.
export const DS_BUTTONS = [
  { i: 8, name: 'A', code: 88, label: 'X' },
  { i: 0, name: 'B', code: 67, label: 'C' },
  { i: 9, name: 'X', code: 83, label: 'S' },
  { i: 1, name: 'Y', code: 68, label: 'D' },
  { i: 10, name: 'L', code: 81, label: 'Q' },
  { i: 11, name: 'R', code: 69, label: 'E' },
  { i: 3, name: 'Start', code: 13, label: 'Entrée' },
  { i: 2, name: 'Select', code: 86, label: 'V' },
  { i: 4, name: 'Haut', code: 38, label: '↑' },
  { i: 5, name: 'Bas', code: 40, label: '↓' },
  { i: 6, name: 'Gauche', code: 37, label: '←' },
  { i: 7, name: 'Droite', code: 39, label: '→' },
];
export const PAD = { 0: 'BUTTON_2', 1: 'BUTTON_4', 2: 'SELECT', 3: 'START', 4: 'DPAD_UP', 5: 'DPAD_DOWN', 6: 'DPAD_LEFT', 7: 'DPAD_RIGHT', 8: 'BUTTON_1', 9: 'BUTTON_3', 10: 'LEFT_TOP_SHOULDER', 11: 'RIGHT_TOP_SHOULDER' };
/** Touches gardées pour l'appli (vitesse, sauvegardes, pause, plein écran). */
export const RESERVED = { 9: 'Tab', 116: 'F5', 119: 'F8', 80: 'P', 122: 'F11', 123: 'F12', 77: 'M' };

/** Les touches choisies (réglage `keys` : { numéro: { code, label } }) par-dessus celles par défaut. */
export function keysFrom(saved = {}) {
  return DS_BUTTONS.map((b) => ({ ...b, ...(saved?.[b.i]?.code ? { code: saved[b.i].code, label: saved[b.i].label } : {}) }));
}

/** Le texte à afficher pour une touche pressée. */
export function keyLabel(e) {
  const names = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: 'Entrée', ' ': 'Espace', Shift: 'Maj', Control: 'Ctrl', Backspace: 'Retour', Escape: 'Échap' };
  if (names[e.key]) return names[e.key];
  if (/^Numpad/.test(e.code)) return `Pavé ${e.key}`;
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}
