const { contextBridge, ipcRenderer } = require('electron');
const names = ['summary', 'connect', 'refresh', 'settings', 'forget', 'home', 'groups', 'list', 'show', 'guide',
  'favourite', 'play', 'progress', 'dismiss', 'vlc', 'fullscreen'];
contextBridge.exposeInMainWorld('api', Object.fromEntries(names.map(n => [n, async arg => {
  const r = await ipcRenderer.invoke(n, arg);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}])));
