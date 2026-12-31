// Helpers shared by the views. All text goes through text nodes, never through HTML.
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(k => k !== null && k !== undefined && k !== false && k !== 0 && k !== ''));
  return node;
};
const svg = (tag, attrs = {}, ...kids) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...kids);
  return node;
};
const activate = (node, run) => {
  node.addEventListener('click', e => { e.stopPropagation(); run(); });
  node.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); run(); } });
  return node;
};
const tag = (text, cls) => el('span', { className: 'tag ' + (cls || ''), textContent: text });
const grow = () => el('span', { className: 'grow' });
const openFile = (path, line) => api.postMessage({ type: 'open', path, line });
const openDoc = path => api.postMessage({ type: 'doc', path });
const short = (text, max) => text.length > max ? text.slice(0, max - 1) + '…' : text;

const ROLES = {
  controller: 'C', service: 'S', repository: 'R', entity: 'E', mapper: 'M', config: 'Cf', advice: 'A', dto: 'D', client: 'Cl', app: '▶', interface: 'I', enum: 'En', class: 'J',
  component: '⚛', hook: 'H', test: 'T', ts: 'TS',
};
const EXTENSIONS = { md: 'MD', json: '{}', yml: 'Y', yaml: 'Y', xml: 'X', properties: 'P', css: '#', scss: '#', html: '<>', sql: 'Q', png: '▣', jpg: '▣', svg: '▣' };
function iconOf(path, info) {
  if (info) return [info.role, info.role === 'component' && info.lang === 'java' ? '@' : ROLES[info.role] || 'F'];
  const ext = path.split('.').pop().toLowerCase();
  return ['other', EXTENSIONS[ext] || '·'];
}
// File and folder icons come from Material Icon Theme.
const lightTheme = () => document.body.classList.contains('theme-light') || (document.body.classList.contains('vscode-light') && !document.body.classList.contains('theme-dark'));
const iconUrl = name => `${document.body.dataset.icons}/${name}.svg`;
const lookup = (table, key) => (lightTheme() && ICONS.light[table][key]) || ICONS[table][key];
function fileIcon(path) {
  const name = path.split('/').pop().toLowerCase(), parts = name.split('.');
  let found = lookup('files', name);
  // The longest extension wins, so "spec.ts" comes before "ts".
  for (let i = 1; !found && i < parts.length; i++) found = lookup('ext', parts.slice(i).join('.'));
  return iconUrl(found || ICONS.file);
}
function folderIcon(name, open) {
  // A chain such as java/com/acme takes the icon of the last part that has one.
  const found = name.toLowerCase().split('/').reverse().map(part => lookup('folders', part)).find(Boolean) || ICONS.folder;
  return iconUrl(open ? found + '-open' : found);
}
const image = src => el('img', { className: 'ico', src, alt: '' });
// Java files also keep a letter for their Spring role, which the icon set cannot tell apart.
const SPRING = ['controller', 'service', 'repository', 'entity', 'mapper', 'config', 'advice', 'dto', 'client', 'app', 'interface', 'enum'];
const springRole = info => info && info.lang === 'java' && SPRING.includes(info.role) ? info.role : '';
function badge(path, info) {
  const role = springRole(info);
  return role ? el('span', { className: 'icons' }, image(fileIcon(path)), el('span', { className: 'badge r-' + role, textContent: ROLES[role], title: role })) : image(fileIcon(path));
}

const issueText = i => t(i.key, ...i.args);
function issueTags(issues) {
  if (!issues.length) return null;
  const first = issues.find(i => i.level === 'violation') || issues[0];
  return tag(issueText(first) + (issues.length > 1 ? ` +${issues.length - 1}` : ''), first.level);
}
const issueTitle = f => f.issues.map(i => `${t('Line {0}', i.line)} (${t(i.level)}): ${issueText(i)}\n${i.code}`).join('\n\n') || f.path;
const counts = c => [c.violation && tag(t('{0} violation', c.violation), 'violation'), c.suspect && tag(t('{0} suspect', c.suspect), 'suspect'),
  c.staged && tag(t('{0} staged', c.staged), 's-c'), c.changed && tag(t('{0} changed', c.changed), 'w-c')];
const gitClass = g => g.w ? 'w-c' : g.s ? 's-c' : '';
const gitTags = g => [g.s && tag(g.s + ' ' + t('staged'), 's-c'), g.w && tag(g.w + ' ' + t('changed'), 'w-c')];

function fileRow(path, info, git, label, depth = 0) {
  const g = git[path] || {}, issues = info ? info.issues : [];
  return el('button', {
    className: 'row d' + Math.min(depth, 8), title: info ? issueTitle(info) : path,
    onclick: () => openFile(path, issues[0] && issues[0].line),
  }, badge(path, info), el('span', { className: 'name ' + gitClass(g), textContent: label }), grow(), issueTags(issues), ...gitTags(g));
}

const layerOf = module => {
  const m = module.includes(':') ? module.split(':')[1] : module;
  if (m.startsWith('features/')) return 'features';
  if (m === 'app' || m === 'pages') return 'app';
  if (['shared', 'components', 'hooks', 'lib', 'utils', 'types', 'helpers'].includes(m)) return 'shared';
  return 'other';
};
