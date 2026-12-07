// Builds dist/Porchlight-win32-x64, the folder you zip up and copy to a Windows PC.
// Works from Windows, macOS or Linux: no Wine needed.
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const keepLocales = new Set(['en-GB.pak', 'en-US.pak', 'fr.pak']);

const [out] = await packager({
  dir: root,
  out: path.join(root, 'dist'),
  platform: 'win32',
  arch: 'x64',
  asar: true,
  overwrite: true,
  // Only src/, licenses/ and package.json belong in the app. The app has no runtime
  // dependencies, so node_modules is left out; drop it from this list if that changes.
  ignore: [/^\/(node_modules|dist|test|scripts|build|\.github)(\/|$)/, /^\/(README\.md|\.gitignore|package-lock\.json)$/],
});

for (const name of fs.readdirSync(path.join(out, 'locales'))) {
  if (!keepLocales.has(name)) fs.rmSync(path.join(out, 'locales', name));
}
fs.copyFileSync(path.join(root, 'build', 'READ ME FIRST.txt'), path.join(out, 'READ ME FIRST.txt'));
console.log(`Built ${path.relative(root, out)}`);
