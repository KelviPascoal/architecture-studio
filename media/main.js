const api = acquireVsCodeApi();
const app = document.getElementById('app');
const stored = api.getState() || {};
const ui = {
  view: stored.view || 'Architecture', mode: stored.mode || 'List', folders: new Set(stored.folders || ['src']), modules: new Set(stored.modules || []),
  changesOnly: false, overlays: new Set(stored.overlays || ['Architecture', 'Problems', 'Documentation']), picked: '', edge: '', item: '', archMode: stored.archMode || 'Diagram', graphMode: stored.graphMode || 'Columns', theme: stored.theme || '', selected: '', service: '', allFeatures: false, showFiles: false, app: undefined, module: '', limit: 100, zoom: 1, scroll: undefined,
};
const save = () => api.setState({ view: ui.view, mode: ui.mode, theme: ui.theme, archMode: ui.archMode, graphMode: ui.graphMode, overlays: [...ui.overlays], folders: [...ui.folders], modules: [...ui.modules] });
let state = {};
let doc;

const VIEWS = {
  'Architecture': architectureView, 'Structure': structureView, 'Dependency Graph': graphView, 'Access': accessView, 'APIs': apisView, 'Entities': entitiesView, 'Services': servicesView, 'Validation': validationView,
  'Insights': insightsView, 'Report': reportView, 'Guide': guide, 'About': about,
};

function render() {
  const { snapshot, git = {}, busy } = state;
  const status = !snapshot ? '' : busy ? t('Updating…') : t('{0} files, {1} internal imports, {2} unresolved', snapshot.files.length, snapshot.imports, snapshot.unresolved.length);
  document.body.classList.toggle('theme-dark', ui.theme === 'dark');
  document.body.classList.toggle('theme-light', ui.theme === 'light');
  document.body.classList.toggle('full', !!ui.full);
  const current = ui.theme || (document.body.classList.contains('vscode-light') ? 'light' : 'dark');
  const tabs = el('nav', {}, ...Object.keys(VIEWS).map(name => el('button', {
    className: 'tab' + (ui.view === name ? ' on' : ''), textContent: t(name), ariaCurrent: ui.view === name ? 'page' : 'false',
    onclick: () => { ui.view = name; save(); render(); },
  })));
  // One row: name, tabs and actions. The counts are dropped first when the window is narrow.
  const header = el('header', {}, el('h1', { textContent: 'Architecture Studio', title: status }), el('span', { className: 'muted project', textContent: document.body.dataset.project, title: status }),
    tabs, grow(), el('span', { className: 'muted status', textContent: status }),
    el('div', { className: 'segment' }, ...['dark', 'light'].map(name => el('button', {
      className: current === name ? 'on' : '', textContent: t(name === 'dark' ? 'Dark' : 'Light'), ariaPressed: String(current === name),
      onclick: () => { ui.theme = name; save(); render(); },
    }))),
    el('select', { className: 'lang', ariaLabel: t('Language'), title: t('Language'), onchange: e => { setLanguage(e.target.value); api.postMessage({ type: 'language', value: e.target.value }); render(); } },
      ...Object.entries(LANGUAGES).map(([value, [label]]) => el('option', { value, textContent: label, selected: value === language }))),
    el('button', { className: 'secondary', textContent: t('Full screen'), onclick: () => setFull(true) }),
    el('button', { textContent: t(busy ? 'Cancel' : 'Analyze Project'), onclick: () => api.postMessage({ type: busy ? 'cancel' : 'analyze' }) }));
  const nodes = [header];
  if (ui.full) nodes.push(el('button', { className: 'secondary exitfull', textContent: t('Exit full screen'), title: 'Esc', onclick: () => setFull(false) }));
  if (ui.view === 'Guide' || ui.view === 'About') nodes.push(VIEWS[ui.view]());
  else if (!snapshot) nodes.push(busy ? progressBox() : el('p', { textContent: t('Click Analyze Project to map modules, imports and Git changes.') }));
  else if (!snapshot.files.length) nodes.push(el('p', { textContent: t('No TypeScript, JavaScript or Java files found.') }));
  else nodes.push(VIEWS[ui.view](snapshot, git, ui));
  document.querySelectorAll('.hovercard').forEach(n => n.remove());
  const y = window.scrollY, side = app.querySelector('aside')?.scrollTop || 0;
  app.replaceChildren(...nodes);
  fit();
  const aside = app.querySelector('aside');
  if (aside) aside.scrollTop = side;
  window.scrollTo(0, y);
}

// Sizes the drawing and the side panel to the window, so the page only scrolls when the window is too small.
function fit() {
  const MIN = 320;
  const aside = app.querySelector('aside'), drawing = app.querySelector('.canvas, svg.arch');
  const top = node => node.getBoundingClientRect().top + window.scrollY;
  const beside = aside && window.innerWidth > 900;
  if (aside) aside.style.maxHeight = beside ? Math.max(MIN, window.innerHeight - top(aside) - 8) + 'px' : '';
  if (!drawing) return;
  drawing.style.height = '';
  // In a narrow window the diagram keeps a readable size and is scrolled sideways, instead of being shrunk.
  if (drawing.viewBox && window.innerWidth <= 900) return;
  const stage = drawing.closest('.stage') || drawing.parentElement;
  const below = stage.lastElementChild.getBoundingClientRect().bottom - drawing.getBoundingClientRect().bottom;
  const room = Math.max(MIN, window.innerHeight - top(drawing) - Math.max(0, below) - 14);
  const box = drawing.viewBox?.baseVal;
  drawing.style.height = (box ? Math.min(room, drawing.clientWidth * box.height / box.width) : room) + 'px';
}
window.addEventListener('resize', fit);

function setFull(on) {
  ui.full = on;
  api.postMessage({ type: 'fullscreen', on });
  render();
}
window.addEventListener('keydown', e => { if (e.key === 'Escape' && ui.full && !document.querySelector('dialog')) setFull(false); });

// Markdown is shown with text nodes only, so file content can never run as HTML.
function markdown(text) {
  const box = el('div');
  let code;
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) { code = code ? undefined : box.appendChild(el('pre')); continue; }
    if (code) { code.append(line + '\n'); continue; }
    const heading = line.match(/^(#{1,3})\s+(.*)/);
    if (heading) box.append(el('h' + (heading[1].length + 1), { textContent: heading[2] }));
    else if (/^\s*[-*]\s+/.test(line)) box.append(el('li', { textContent: line.replace(/^\s*[-*]\s+/, '') }));
    else if (line.trim()) box.append(el('p', { textContent: line }));
  }
  return box;
}

function showDoc() {
  document.querySelector('dialog')?.remove();
  const dialog = el('dialog', {},
    el('header', {}, el('b', { textContent: doc.path }), grow(),
      el('button', { textContent: t('Edit'), onclick: () => { openFile(doc.path); dialog.close(); } }),
      el('button', { textContent: t('Close'), onclick: () => dialog.close() })),
    markdown(doc.text));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function page(sections) {
  return el('article', {}, ...sections.map(([title, ...lines]) =>
    el('section', {}, el('h2', { textContent: t(title) }), ...lines.map(l => el('p', { textContent: t(l) })))));
}

function guide() {
  return page([
    ['Start here', '1. Click the Architecture Studio icon in the Activity Bar, on the left side of VS Code.', '2. Click Analyze Project. The map opens here and the module list fills the side bar.', '3. Click a module to see its files, then click a file to open it.', 'Tip: drag the icon up or down in the Activity Bar to choose its position.'],
    ['Who can reach what', 'The Access tab lists pages, endpoints, API calls and permissions, with the line that proves each one. Not determined means no rule could be read, not that the route is open. If your guards have their own names, add .architecture-studio.json at the root with {"guards": ["MyGuard"]}.'],
    ['API documentation', 'The APIs tab documents the APIs the project calls and the ones it exposes, grouped by feature or module. Click a row to see its parameters, headers, cookies, body, response and permissions; nothing is sent. Export Markdown saves it as a file.'],
    ['Entities', 'The Entities tab groups the back-end types by family, with their fields, relations and the routes that use them.'],
    ['Services', 'The Services tab draws who calls whom, topics and queues, and objects repeated across services. Click a box for its details.'],
    ['What you can do', 'See your project by architecture, browse it as a list or a map, edit files, read folder documentation and review Git changes before committing. Works with TypeScript, JavaScript and Java with Spring Boot.'],
    ['Architecture', 'The layers and feature modules drawn from your imports, with the number of imports between them and the external systems. Click a block to see its evidence, documentation and files.'],
    ['Structure', 'All folders and files. List is compact. Map draws them as a connected tree. A DOC mark opens the folder documentation. "Changes only" shows what you are about to commit.'],
    ['Dependency Graph', 'Who imports whom, by module, in columns or in a free layout. Click a module to isolate it. Outlines show Git changes.'],
    ['Validation', 'Rule violations from ESLint, boundary imports, cycles and unresolved imports.'],
    ['Insights', 'Counts from your files, Spring endpoints and external packages.'],
    ['Report', 'The predominant architecture, patterns found and points to review. Export it as Markdown.'],
    ['Problems in the editor', 'Findings also appear in the VS Code Problems panel and underlined in the file.'],
    ['Git colors', 'Green: changed, not staged. Blue: staged. N means new, M modified, D deleted.'],
    ['Document a folder', 'Create a Markdown file with exactly the folder name inside that folder. Example: src/features/kanban/kanban.md. The first paragraph is the summary shown on hover.'],
    ['Java and Spring Boot', 'Roles come from annotations. A controller using a repository, or a service using a controller, is marked as suspect. Services are found by their build files, and connections by configuration, Feign clients and URLs.'],
    ['Edit in a modal', 'Files open in a VS Code tab. VS Code has an experimental setting, workbench.editor.useModal, that opens editors in a modal when set to "all". It affects every editor and has not been tested with this extension.'],
    ['My project has no clear architecture', 'That is fine. You can still browse, edit, document and review changes. Few diagnostics do not mean the project is healthy, only that no known boundary was found. To improve, group code by feature and move one feature at a time.'],
    ['Something is wrong?', 'No files found: open the folder that contains your code. No Git colors: check that it is a Git repository. Many unresolved imports: check tsconfig aliases, or generated Java code.'],
  ]);
}

const PIX_CODE = '00020101021126580014br.gov.bcb.pix01368ae2df27-024e-44e5-8c23-bc5be46ec9ac5204000053039865802BR5918KELVI P DOS SANTOS6010VILA VELHA62070503***6304B334';

function about() {
  const node = page([
    ['Architecture Studio', 'Created by Kelvi Pascoal.'],
    ['Why I built this', 'I built Architecture Studio to help people stay in control of their projects and architecture. In the age of AI, that matters more than ever: we need to understand how a project is organized and what code is being generated.', 'I hope this plugin helps you.'],
    ['Feedback', 'Tell me what worked, what did not and what you miss.'],
    ['Contribute', 'Every feature is free. Please consider contributing, with ideas, bug reports or code, to encourage new plugins and tools that help the community.'],
    ['Support if you like', 'Donations are optional. Every feature stays available if you do not donate.', 'Pix (Brazil): scan the code in your banking app, or copy it, and choose any amount. Before paying, check that the recipient is KELVI P DOS SANTOS.'],
    ['License', 'MIT. Free to use, change and share, keeping the copyright notice. Provided without warranty.'],
    ['Privacy', 'Your code is analyzed on your machine. This extension sends nothing anywhere.'],
  ]);
  node.children[2].append(el('p', {},
    el('a', { href: 'https://github.com/KelviPascoal', textContent: 'GitHub' }), ' | ',
    el('a', { href: 'https://www.linkedin.com/in/kelvi-pascoal-57a315215/', textContent: 'LinkedIn' })));
  node.children[4].append(el('img', { className: 'pix', src: document.body.dataset.pix, alt: 'Pix QR code' }),
    el('p', {}, el('button', { textContent: t('Copy Pix code'), onclick: () => api.postMessage({ type: 'copy', text: PIX_CODE }) })));
  return node;
}

window.addEventListener('message', e => {
  if (e.data.type === 'state') {
    const before = state;
    state = { ...state, ...e.data };
    // Progress alone does not redraw the views while older results are on screen.
    if (!('snapshot' in e.data) && before.snapshot && before.busy && state.busy && JSON.stringify(before.git) === JSON.stringify(state.git)) return;
    render();
  }
  if (e.data.type === 'view') { ui.view = e.data.view; save(); render(); }
  if (e.data.type === 'doc') { doc = e.data; showDoc(); }
});
render();
api.postMessage({ type: 'ready' });
