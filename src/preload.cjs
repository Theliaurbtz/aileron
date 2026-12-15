// Pont entre les pages et le processus principal : seulement ces fonctions-là.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = async (ch, ...args) => {
  const r = await ipcRenderer.invoke(ch, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const on = (ch, fn) => {
  const h = (_e, payload) => fn(payload);
  ipcRenderer.on(ch, h);
  return () => ipcRenderer.removeListener(ch, h);
};

contextBridge.exposeInMainWorld('aileron', {
  state: () => call('state'),
  setSettings: (patch) => call('settings:set', patch),
  library: {
    pick: () => call('library:pick'),
    add: (paths) => call('library:add', paths),
    remove: (id) => call('library:remove', id),
    reveal: (id) => call('library:reveal', id),
    pathOf: (file) => webUtils.getPathForFile(file),
  },
  game: {
    play: (id, opts) => call('game:play', id, opts),
    stop: () => call('game:stop'),
  },
  bizhawk: {
    find: () => call('bizhawk:find'),
    use: (p) => call('bizhawk:use', p),
    pick: () => call('bizhawk:pick'),
    install: () => call('bizhawk:install'),
  },
  ap: {
    pick: () => call('ap:pick'),
    setRomStart: () => call('ap:setRomStart'),
    openClient: () => call('ap:openClient'),
    serverInfo: (address) => call('ap:serverInfo', address),
    slotName: (gameId) => call('ap:slotName', gameId),
    pickPatch: () => call('ap:pickPatch'),
    join: (o) => call('ap:join', o),
  },
  saves: {
    list: (id) => call('saves:list', id),
    quickSave: (slot) => call('saves:quickSave', slot),
    quickLoad: (slot) => call('saves:quickLoad', slot),
    saveNamed: (label) => call('saves:saveNamed', label),
    load: (file) => call('saves:load', file),
    rename: (id, file, label) => call('saves:rename', id, file, label),
    remove: (file) => call('saves:delete', file),
    checkImport: (id, file) => call('saves:checkImport', id, file),
    import: (id, file) => call('saves:import', id, file),
    export: (id) => call('saves:export', id),
    toBizhawk: (id) => call('saves:toBizhawk', id),
    fromBizhawk: (id) => call('saves:fromBizhawk', id),
  },
  // la page du jeu (émulateur intégré)
  emu: {
    boot: () => call('emu:boot'),
    started: (info) => call('emu:started', info),
    sram: (bytes) => call('emu:sram', bytes),
    saveState: (o) => call('emu:save-state', o),
    saveShot: (png) => call('emu:save-shot', png),
    readState: (o) => call('emu:read-state', o),
    setSpeed: (s) => call('emu:set-speed', s),
    setPanel: (on) => call('emu:set-panel', on),
    setOption: (k, v) => call('emu:set-option', k, v),
    snap: (snap) => ipcRenderer.send('emu:snap', snap),
    apReply: (id, text) => ipcRenderer.send('emu:ap-reply', { id, text }),
    flushed: () => ipcRenderer.send('emu:flushed'),
  },
  openPanel: () => call('window:panel'),
  openTypes: () => call('window:types'),
  typeChart: (gen) => call('types:chart', gen),
  lastLive: () => call('live:last'),
  openUrl: (u) => call('open:url', u),
  openData: () => call('open:data'),
  saveDiagnostics: (withRam) => call('diag:save', withRam),
  update: {
    status: () => call('update:status'),
    check: () => call('update:check'),
    pickZip: () => call('update:pickZip'),
    install: (o) => call('update:install', o),
  },
  on,
});
