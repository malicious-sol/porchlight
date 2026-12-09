// Finding VLC on Windows. VLC can be installed anywhere (another drive, a custom folder), so look
// in the places Windows records it, then the usual folders, then the PATH. A copy picked by hand in
// Settings always wins.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// "    InstallDir    REG_SZ    D:\Program Files\VLC" -> "D:\Program Files\VLC"
function regValue(output) {
  const m = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(String(output || ''));
  if (!m) return '';
  const value = m[1].trim();
  // DisplayIcon can carry an icon index: "C:\...\vlc.exe,0".
  return value.replace(/^"(.*)"$/, '$1').replace(/,\s*-?\d+$/, '').replace(/^"(.*)"$/, '$1');
}

// A registry value or folder -> the vlc.exe it points at.
function asExe(value, env = process.env) {
  if (!value) return '';
  const expanded = value.replace(/%([^%]+)%/g, (all, name) => env[name] || all);
  return /\.exe$/i.test(expanded) ? expanded : path.win32.join(expanded, 'vlc.exe');
}

const run = (cmd, args) => new Promise(resolve => {
  execFile(cmd, args, { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? '' : String(stdout)));
});

async function candidates(env = process.env, readShortcut = () => null) {
  const out = [];
  const keys = [
    ['HKLM\\SOFTWARE\\VideoLAN\\VLC', 'InstallDir'], ['HKLM\\SOFTWARE\\VideoLAN\\VLC', null],
    ['HKLM\\SOFTWARE\\WOW6432Node\\VideoLAN\\VLC', 'InstallDir'], ['HKLM\\SOFTWARE\\WOW6432Node\\VideoLAN\\VLC', null],
    ['HKCU\\SOFTWARE\\VideoLAN\\VLC', 'InstallDir'], ['HKCU\\SOFTWARE\\VideoLAN\\VLC', null],
    ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe', null],
    ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VLC media player', 'DisplayIcon'],
    ['HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VLC media player', 'DisplayIcon'],
    ['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VLC media player', 'InstallLocation'],
  ];
  const values = await Promise.all(keys.map(([key, name]) => run('reg', ['query', key, ...(name ? ['/v', name] : ['/ve'])])));
  for (const v of values) out.push(asExe(regValue(v), env));
  // Start menu and desktop shortcuts.
  const links = [
    [env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'VideoLAN', 'VLC media player.lnk'],
    [env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'VideoLAN', 'VLC media player.lnk'],
    [env.PUBLIC, 'Desktop', 'VLC media player.lnk'],
    [env.USERPROFILE, 'Desktop', 'VLC media player.lnk'],
  ];
  for (const parts of links) {
    if (!parts[0]) continue;
    try { const target = readShortcut(path.win32.join(...parts)); if (target) out.push(target); } catch { /* no such shortcut */ }
  }
  for (const root of [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')]) {
    if (root) out.push(path.win32.join(root, 'VideoLAN', 'VLC', 'vlc.exe'), path.win32.join(root, 'VLC', 'vlc.exe'));
  }
  out.push(...(await run('where', ['vlc'])).split(/\r?\n/).map(s => s.trim()));
  return [...new Set(out.filter(Boolean))];
}

// The first vlc.exe that exists, or ''.
async function findVlc({ chosen, env = process.env, readShortcut, exists = fs.existsSync } = {}) {
  if (chosen && exists(chosen)) return chosen;
  if (process.platform !== 'win32') {
    // Only for testing on Linux: a stand-in vlc.exe.
    const fake = env.ProgramFiles && path.join(env.ProgramFiles, 'VideoLAN', 'VLC', 'vlc.exe');
    return fake && exists(fake) ? fake : '';
  }
  for (const c of await candidates(env, readShortcut)) if (/vlc\.exe$/i.test(c) && exists(c)) return c;
  return '';
}

module.exports = { findVlc, regValue, asExe };
