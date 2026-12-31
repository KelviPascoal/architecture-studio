// Copies the Material Icon Theme icons (MIT) into media/ and writes the name → icon table used by the page.
const fs = require('fs'), path = require('path');
const from = path.dirname(require.resolve('material-icon-theme/package.json'));
const theme = require(path.join(from, 'dist/material-icons.json'));

// Common back-end names the theme does not cover, and a service icon that differs from the controller one.
const folders = { dto: 'folder-interface', dtos: 'folder-interface', entity: 'folder-database', entities: 'folder-database', domain: 'folder-core',
  service: 'folder-core', services: 'folder-core', exception: 'folder-error', exceptions: 'folder-error', mapper: 'folder-mappings', mappers: 'folder-mappings',
  adapter: 'folder-container', adapters: 'folder-container', usecase: 'folder-command', usecases: 'folder-command' };
const files = { 'build.gradle': 'gradle', 'settings.gradle': 'gradle', mvnw: 'maven', 'mvnw.cmd': 'maven' };
const lower = map => Object.fromEntries(Object.entries(map ?? {}).map(([k, v]) => [k.toLowerCase(), v]));

const icons = {
  folder: theme.folder, file: theme.file,
  folders: { ...lower(theme.folderNames), ...folders }, files: { ...lower(theme.fileNames), ...files }, ext: lower(theme.fileExtensions),
  light: { folders: lower(theme.light?.folderNames), files: lower(theme.light?.fileNames), ext: lower(theme.light?.fileExtensions) },
};
const used = new Set([icons.folder, icons.file]);
for (const map of [icons.folders, icons.files, icons.ext, ...Object.values(icons.light)]) for (const name of Object.values(map)) used.add(name);

fs.rmSync('media/icons', { recursive: true, force: true });
fs.mkdirSync('media/icons', { recursive: true });
let copied = 0;
for (const name of [...used, ...[...used].filter(n => n.startsWith('folder')).map(n => n + '-open')]) {
  const file = theme.iconDefinitions[name]?.iconPath;
  if (!file) continue;
  fs.copyFileSync(path.join(from, 'dist', file), `media/icons/${name}.svg`);
  copied++;
}
fs.writeFileSync('media/icons.js', 'const ICONS = ' + JSON.stringify(icons) + ';\n');
console.log(copied + ' icons');
