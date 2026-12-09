const { contextBridge, ipcRenderer } = require('electron');
const names = ['summary', 'connect', 'refresh', 'settings', 'forget', 'home', 'groups', 'list', 'show', 'guide',
  'favourite', 'play', 'progress', 'dismiss', 'vlc', 'fullscreen', 'prefs', 'setPref',
  'genres', 'details', 'want', 'setTmdbKey', 'openLink', 'updateStatus', 'checkForUpdates', 'installUpdate',
  'wantGuide', 'onAir', 'isFullscreen', 'stopped', 'vlcStatus', 'vlcChoose', 'vlcAlways', 'playbackReport',
  'profiles', 'switchProfile', 'addProfile', 'renameProfile', 'removeProfile',
  'syncStatus', 'syncNow', 'syncSetup', 'syncLink', 'syncUnlink', 'syncMakeCode', 'syncCode', 'syncForgetPerson', 'copy',
  'downloads', 'download', 'downloadSeason', 'downloadState', 'downloadPause', 'downloadResume', 'downloadRemove',
  'downloadFolder', 'openDownloads', 'showDownload', 'wantSports', 'liveSports'];
contextBridge.exposeInMainWorld('api', {
  ...Object.fromEntries(names.map(n => [n, async arg => {
    const r = await ipcRenderer.invoke(n, arg);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  }])),
  // Posters found in the background: { id: url }.
  onPosters: fn => { ipcRenderer.on('posters', (_e, posters) => fn(posters)); },
  // Episode names and stills for Continue watching: { 'tmdbId:season:episode': { still, name } }.
  onEpisodes: fn => { ipcRenderer.on('episodes', (_e, episodes) => fn(episodes)); },
  // Update progress: { state, version, next, percent, checkedAt, error }.
  onUpdate: fn => { ipcRenderer.on('update', (_e, u) => fn(u)); },
  // The guide finished downloading (or failed).
  onGuide: fn => { ipcRenderer.on('guide', () => fn()); },
  // The sports replays were fetched again (or that failed).
  onSports: fn => { ipcRenderer.on('sports', () => fn()); },
  // The window went in or out of full screen: true or false.
  onFullscreen: fn => { ipcRenderer.on('fullscreen', (_e, on) => fn(on)); },
  // The movie relay is waiting on a busy provider: { waiting, why }.
  onStream: fn => { ipcRenderer.on('stream', (_e, state) => fn(state)); },
  // The download list changed: { list, folder, free }.
  onDownloads: fn => { ipcRenderer.on('downloads', (_e, d) => fn(d)); },
  // Sync started, finished or failed: the same as syncStatus().
  onSync: fn => { ipcRenderer.on('sync', (_e, s) => fn(s)); },
  // Another device's changes arrived: progress or favourites may differ.
  onSynced: fn => { ipcRenderer.on('synced', () => fn()); },
});
