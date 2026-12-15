// Petites aides DOM communes aux fenêtres.
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export function toast(text, kind = '') {
  const box = document.getElementById('toasts');
  if (!box) return;
  const t = h('div', { class: `toast ${kind}` }, text);
  box.append(t);
  setTimeout(() => t.remove(), kind === 'bad' || kind === 'warn' ? 9000 : 4500);
}

export function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const today = new Date();
  const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `aujourd'hui à ${time}`;
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `hier à ${time}`;
  return `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })} à ${time}`;
}

/** Une boîte de dialogue : titre, contenu, boutons [[valeur, texte]]. → la valeur choisie. */
export function confirmDialog(title, body, buttons, onOpen = null) {
  const dlg = document.getElementById('dlg');
  clear(dlg);
  return new Promise((resolve) => {
    const done = (v) => {
      dlg.close();
      resolve(v);
    };
    dlg.append(
      h('div', { class: 'stack' },
        h('h3', {}, title),
        ...[].concat(body).filter(Boolean),
        h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:6px' },
          ...buttons.map(([v, text], i) => h('button', { class: i === 0 && v !== 'cancel' ? 'primary' : '', onclick: () => done(v) }, text))),
      ),
    );
    dlg.onclose = () => resolve(dlg.returnValue || 'cancel');
    dlg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') done(buttons[0][0]);
    });
    dlg.showModal();
    if (onOpen) onOpen();
  });
}

/** Une étiquette de type (couleur + nom). */
export function typeTag(t, chip = false) {
  return h('span', { class: `${chip ? 'tchip' : 'type'} t-${t.key}` }, t.name);
}

export function multText(m) {
  if (m === null || m === undefined) return 'statut';
  if (m === 0) return '×0';
  if (m === 0.25) return '×¼';
  if (m === 0.5) return '×½';
  return `×${m}`;
}
export function multClass(m) {
  if (m === null || m === undefined) return 'm1';
  if (m >= 4) return 'm4';
  if (m >= 2) return 'm2';
  if (m === 0) return 'm0';
  if (m <= 0.25) return 'mq';
  if (m < 1) return 'mh';
  return 'm1';
}
export function multLabel(m) {
  if (m === null || m === undefined) return '';
  if (m === 0) return 'aucun effet';
  if (m >= 4) return 'super efficace ×4';
  if (m >= 2) return 'super efficace';
  if (m < 1) return 'pas très efficace';
  return 'normal';
}
