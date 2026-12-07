const { contextBridge, ipcRenderer } = require('electron');
const names = ['summary', 'connect', 'refresh', 'settings', 'forget', 'home', 'groups', 'list', 'show', 'guide',
  'favourite', 'play', 'progress', 'dismiss', 'vlc', 'fullscreen', 'prefs', 'setPref',
  'genres', 'details', 'want', 'setTmdbKey', 'openLink', 'updateStatus', 'checkForUpdates', 'installUpdate'];
contextBridge.exposeInMainWorld('api', {
  ...Object.fromEntries(names.map(n => [n, async arg => {
    const r = await ipcRenderer.invoke(n, arg);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }])),
  // Posters found in the background: { id: url }.
  onPosters: fn => { ipcRenderer.on('posters', (_e, posters) => fn(posters)); },
  // Update progress: { state, version, next, percent, checkedAt, error }.
  onUpdate: fn => { ipcRenderer.on('update', (_e, u) => fn(u)); },
});
