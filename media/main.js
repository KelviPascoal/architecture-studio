const api = acquireVsCodeApi();
const app = document.getElementById('app');
const open = new Set((api.getState() || {}).open || []);
let state = {};

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(Boolean));
  return node;
};
const tag = (text, cls) => el('span', { className: 'tag ' + cls, textContent: text });

function render() {
  const { snapshot, git = {}, busy } = state;
  const header = el('header', {}, el('h1', { textContent: 'Architecture Studio' }), el('span', { className: 'muted', textContent: document.body.dataset.project }), el('span', { className: 'grow' }));
  if (snapshot) header.append(el('span', { className: 'muted', textContent: `${snapshot.files.length} files, ${snapshot.imports} internal imports, ${snapshot.unresolved} unresolved` }));
  header.append(el('button', { textContent: busy ? 'Cancel' : 'Analyze Project', onclick: () => api.postMessage({ type: busy ? 'cancel' : 'analyze' }) }));
  const nodes = [header];
  if (busy) nodes.push(el('p', { textContent: 'Analyzing your project. You can keep using the editor.' }));
  if (!snapshot) {
    if (!busy) nodes.push(el('p', { textContent: 'Click Analyze Project to map modules, imports and Git changes.' }));
  } else if (!snapshot.files.length) {
    nodes.push(el('p', { textContent: 'No TypeScript or JavaScript files found. Java is not supported yet.' }));
  } else {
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
        onclick: () => { open.has(name) ? open.delete(name) : open.add(name); api.setState({ open: [...open] }); render(); },
      }, el('span', { textContent: open.has(name) ? '▾' : '▸' }), el('b', { className: 'name', textContent: name }), el('span', { className: 'muted', textContent: files.length }), el('span', { className: 'grow' }),
        issues ? tag(issues + ' suspect', 'suspect') : null, staged ? tag(staged + ' staged', 's-c') : null, changed ? tag(changed + ' changed', 'w-c') : null));
      if (open.has(name)) {
        const [app_, inner] = name.includes(':') ? name.split(':') : ['', name];
        const base = (app_ ? app_ + '/' : '');
        const prefixes = [base + 'src/' + inner + '/', base + 'src/', inner + '/'];
        for (const f of files) {
          const g = git[f.path] || {};
          const issue = f.issues[0];
          box.append(el('button', {
            className: 'row', title: f.issues.map(i => `Line ${i.line}: ${i.text}\n${i.code}`).join('\n\n') || f.path,
            onclick: () => api.postMessage({ type: 'open', path: f.path, line: issue?.line }),
          }, el('span', { className: 'name ' + (g.w ? 'w-c' : g.s ? 's-c' : ''), textContent: f.path.slice((prefixes.find(p => f.path.startsWith(p)) || '').length) }), el('span', { className: 'grow' }),
            issue ? tag(issue.text + (f.issues.length > 1 ? ` +${f.issues.length - 1}` : ''), 'suspect') : null,
            g.s ? tag(g.s + ' staged', 's-c') : null, g.w ? tag(g.w + ' changed', 'w-c') : null));
        }
      }
      grid.append(box);
    }
    nodes.push(grid);
  }
  app.replaceChildren(...nodes);
}

window.addEventListener('message', e => { if (e.data.type === 'state') { state = e.data; render(); } });
render();
api.postMessage({ type: 'ready' });
