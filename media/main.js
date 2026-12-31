const api = acquireVsCodeApi();
const app = document.getElementById('app');
const open = new Set((api.getState() || {}).open || []);
let state = {};
let view = (api.getState() || {}).view || 'Architecture';
let doc;
const save = () => api.setState({ open: [...open], view });

const ui = { changesOnly: false, folders: new Set(['src/']), app: undefined, module: '', limit: 100 };
const TABS = ['Architecture', 'Structure', 'Dependency Graph', 'Validation', 'Insights', 'Report', 'Guide', 'About'];
const VIEWS = { Structure: structureView, 'Dependency Graph': graphView, Validation: validationView, Insights: insightsView, Report: reportView };

function render() {
  const { snapshot, git = {}, busy } = state;
  const header = el('header', {}, el('h1', { textContent: 'Architecture Studio' }), el('span', { className: 'muted', textContent: document.body.dataset.project }), el('span', { className: 'grow' }));
  if (snapshot) header.append(el('span', { className: 'muted', textContent: `${snapshot.files.length} files, ${snapshot.imports} internal imports, ${snapshot.unresolved.length} unresolved` }));
  header.append(el('button', { textContent: busy ? 'Cancel' : 'Analyze Project', onclick: () => api.postMessage({ type: busy ? 'cancel' : 'analyze' }) }));
  const tabs = el('nav', {}, ...TABS.map(name => el('button', {
    className: 'tab' + (view === name ? ' on' : ''), textContent: name, ariaCurrent: view === name ? 'page' : 'false',
    onclick: () => { view = name; save(); render(); },
  })));
  const nodes = [header, tabs];
  if (view === 'Guide' || view === 'About') {
    nodes.push(view === 'Guide' ? guide() : about());
    app.replaceChildren(...nodes);
    return;
  }
  if (busy) nodes.push(el('p', { textContent: 'Analyzing your project. You can keep using the editor.' }));
  if (!snapshot) {
    if (!busy) nodes.push(el('p', { textContent: 'Click Analyze Project to map modules, imports and Git changes.' }));
  } else if (!snapshot.files.length) {
    nodes.push(el('p', { textContent: 'No TypeScript or JavaScript files found. Java is not supported yet.' }));
  } else if (VIEWS[view]) {
    nodes.push(VIEWS[view](snapshot, git, ui));
  } else {
    if (!snapshot.files.some(f => f.module.includes('features/'))) {
      nodes.push(el('p', { className: 'notice', textContent: 'No feature modules found, so files are grouped by folder and feature diagnostics have little to check. See the Guide.' }));
    }
    const modules = new Map();
    for (const f of snapshot.files) (modules.get(f.module) || modules.set(f.module, []).get(f.module)).push(f);
    const grid = el('div', { className: 'modules' });
    for (const [name, files] of [...modules].sort((a, b) => a[0].localeCompare(b[0]))) {
      const issues = files.reduce((n, f) => n + f.issues.length, 0);
      const staged = files.filter(f => git[f.path]?.s).length;
      const changed = files.filter(f => git[f.path]?.w).length;
      const box = el('section', { className: 'module' + (changed ? ' w' : staged ? ' s' : '') });
      box.append(el('button', {
        className: 'row', ariaExpanded: String(open.has(name)),
        onclick: () => { open.has(name) ? open.delete(name) : open.add(name); save(); render(); },
      }, el('span', { textContent: open.has(name) ? '▾' : '▸' }), el('b', { className: 'name', textContent: name }), el('span', { className: 'muted', textContent: files.length }), el('span', { className: 'grow' }),
        issues ? tag(issues + ' suspect', 'suspect') : null, staged ? tag(staged + ' staged', 's-c') : null, changed ? tag(changed + ' changed', 'w-c') : null));
      if (open.has(name)) {
        const [app_, inner] = name.includes(':') ? name.split(':') : ['', name];
        const base = (app_ ? app_ + '/' : '');
        const prefixes = [base + 'src/' + inner + '/', base + 'src/', inner + '/'];
        for (const f of files) box.append(fileRow(f, git, f.path.slice((prefixes.find(p => f.path.startsWith(p)) || '').length)));
      }
      const folder = folderOf(name, files);
      for (const d of (snapshot.docs || []).filter(d => d.folder === folder || (open.has(name) && d.folder.startsWith(folder + '/')))) {
        box.append(el('button', {
          className: 'row doc', title: d.summary,
          onclick: () => api.postMessage({ type: 'doc', path: d.path }),
        }, el('span', { textContent: 'Documentation: ' + d.folder.split('/').pop() })));
      }
      grid.append(box);
    }
    nodes.push(grid);
  }
  app.replaceChildren(...nodes);
}

function folderOf(name, files) {
  const [app_, inner] = name.includes(':') ? name.split(':') : ['', name];
  const base = app_ ? app_ + '/' : '';
  if (inner === '(root)') return base + 'src';
  return files[0].path.startsWith(base + 'src/') ? base + 'src/' + inner : base + inner;
}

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
    el('header', {}, el('b', { textContent: doc.path }), el('span', { className: 'grow' }),
      el('button', { textContent: 'Edit', onclick: () => { api.postMessage({ type: 'editDoc', path: doc.path }); dialog.close(); } }),
      el('button', { textContent: 'Close', onclick: () => dialog.close() })),
    markdown(doc.text));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function page(sections) {
  return el('article', {}, ...sections.map(([title, ...lines]) =>
    el('section', {}, el('h2', { textContent: title }), ...lines.map(l => el('p', { textContent: l })))));
}

const guide = () => page([
  ['Start here', '1. Click the Architecture Studio icon in the Activity Bar, on the left side of VS Code.', '2. Click Analyze Project. The map opens here and the module list fills the side bar.', '3. Click a module to see its files, then click a file to open it.', 'Tip: drag the icon up or down in the Activity Bar to choose its position.'],
  ['What you can do', 'See your project by module instead of by folder, expand a module to its files, click a file to edit it, and review your Git changes before committing.'],
  ['Architecture tab', 'Click Analyze Project. Click a module to see its files. Click a file to open it in a VS Code tab, then come back to this tab. Run Analyze Project again after adding, moving or editing imports or documentation.'],
  ['Structure tab', 'The folder tree with diagnostics and Git colors. Turn on "Changes only" to review what you are about to commit.'],
  ['Dependency Graph tab', 'Who imports whom, by module. Click a module to isolate it and see the number of imports. Dashed amber arrows are suspect.'],
  ['Validation tab', 'Boundary imports, import cycles and unresolved imports. Click an item to open the file.'],
  ['Insights tab', 'Counts from your files: sizes per module, largest files and most imported files.'],
  ['Report tab', 'The predominant architecture, patterns found and points to review. Export it as Markdown.'],
  ['Git colors', 'Green: changed, not staged. Blue: staged. N means new, M modified, D deleted.'],
  ['Diagnostics', 'A "suspect" label means an import crosses a common boundary, such as one feature importing another. It is a convention, not a rule your project declared, so check it before changing code. Hover the file to see the line.'],
  ['Document a folder', 'Create a Markdown file with exactly the folder name inside that folder. Example: src/features/kanban/kanban.md', 'Run Analyze Project. Hover "Documentation" to read the summary (the first paragraph) and click it to read everything. Folders deeper inside a module appear when you expand it.'],
  ['My project has no clear architecture', 'That is fine. Files are still grouped by folder, and you can still browse, edit, document and review Git changes. Diagnostics may show little or nothing: that does not mean the project is healthy, only that no known boundary was found.', 'To get more out of the tool, group code by feature in src/features/<name> and keep common code in src/shared. Move one feature at a time.'],
  ['Current limits', 'Only TypeScript and JavaScript. No Java yet. ESLint rules are not read.'],
  ['Something is wrong?', 'No files found: open the folder that contains your code. No Git colors: check that the folder is a Git repository. Many unresolved imports: check the path aliases in your tsconfig.'],
]);

const FEEDBACK_EMAIL = '';

const PIX_CODE = '00020101021126580014br.gov.bcb.pix01368ae2df27-024e-44e5-8c23-bc5be46ec9ac5204000053039865802BR5918KELVI P DOS SANTOS6010VILA VELHA62070503***6304B334';

const about = () => {
  const node = page([
    ['Architecture Studio', 'Version 0.3.0. Created by Kelvi Pascoal.'],
    ['Why I built this', 'I built Architecture Studio to help people stay in control of their projects and architecture. In the age of AI, that matters more than ever: we need to understand how a project is organized and what code is being generated.', 'I hope this plugin helps you.'],
    ['Feedback', 'Tell me what worked, what did not and what you miss.'],
    ['Contribute', 'Every feature is free. Please consider contributing, with ideas, bug reports or code, to encourage new plugins and tools that help the community.'],
    ['Support if you like', 'Donations are optional. Every feature stays available if you do not donate.', 'Pix (Brazil): scan the code in your banking app, or copy it, and choose any amount. Before paying, check that the recipient is KELVI P DOS SANTOS.'],
    ['License', 'MIT. Free to use, change and share, keeping the copyright notice. Provided without warranty.'],
    ['Privacy', 'Your code is analyzed on your machine. This extension sends nothing anywhere.'],
  ]);
  if (FEEDBACK_EMAIL) node.children[2].append(el('a', { href: 'mailto:' + FEEDBACK_EMAIL, textContent: FEEDBACK_EMAIL }));
  node.children[2].append(el('p', {},
    el('a', { href: 'https://github.com/KelviPascoal', textContent: 'GitHub' }), ' | ',
    el('a', { href: 'https://www.linkedin.com/in/kelvi-pascoal-57a315215/', textContent: 'LinkedIn' })));
  const copy = el('button', { textContent: 'Copy Pix code', onclick: () => api.postMessage({ type: 'copy', text: PIX_CODE }) });
  node.children[4].append(el('img', { className: 'pix', src: document.body.dataset.pix, alt: 'Pix QR code' }), el('p', {}, copy));
  return node;
};

window.addEventListener('message', e => {
  if (e.data.type === 'state') { state = { ...state, ...e.data }; render(); }
  if (e.data.type === 'view') { view = e.data.view; save(); render(); }
  if (e.data.type === 'doc') { doc = e.data; showDoc(); }
});
render();
api.postMessage({ type: 'ready' });
