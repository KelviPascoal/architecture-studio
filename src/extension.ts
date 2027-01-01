import * as vscode from 'vscode';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { Cache, FileInfo, Issue, Root, Snapshot } from './types';

const IGNORED = /[\\/](node_modules|target|build|dist|\.git|coverage|out|\.gradle|\.idea|\.next)[\\/]/;

export function activate(context: vscode.ExtensionContext) {
  let panel: vscode.WebviewPanel | undefined;
  let snapshot: Snapshot | undefined;
  let worker: Worker | undefined;
  let cache: Cache = new Map();
  const folders = (): Root[] => (vscode.workspace.workspaceFolders ?? []).map(f => ({ name: f.name, path: f.uri.fsPath }));
  let roots = folders();
  let page: string | undefined;
  let progress: unknown;
  let dirty = false;
  let timer: NodeJS.Timeout | undefined;
  let git: any;
  const problems = vscode.languages.createDiagnosticCollection('Architecture Studio');
  context.subscriptions.push(problems);
  const issueText = (i: Issue) => i.key.replace(/\{(\d)\}/g, (_, n) => i.args[n]);
  const publish = () => {
    problems.clear();
    for (const file of snapshot?.files ?? []) {
      const uri = file.issues.length ? fileUri(file.path) : undefined;
      if (uri) problems.set(uri, file.issues.map(i => {
        const d = new vscode.Diagnostic(new vscode.Range(i.line - 1, 0, i.line - 1, 1000), `${issueText(i)}${i.rule ? ` (${i.rule})` : ''}`,
          i.level === 'violation' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information);
        d.source = 'Architecture Studio';
        return d;
      }));
    }
  };

  /** Snapshot paths are relative to the folder, or start with the folder name in a multi-folder workspace. */
  const fileUri = (name: string) => {
    if (roots.length === 1) return vscode.Uri.file(path.join(roots[0].path, name));
    const root = roots.find(r => name.startsWith(r.name + '/'));
    return root && vscode.Uri.file(path.join(root.path, name.slice(root.name.length + 1)));
  };

  const changes = () => {
    const out: Record<string, { s?: string; w?: string }> = {};
    for (const root of roots) {
      const repo = git?.getRepository(vscode.Uri.file(root.path));
      if (!repo) continue;
      const add = (list: any[], side: 's' | 'w') => {
        for (const c of list) {
          const rel = path.relative(root.path, c.uri.fsPath).split(path.sep).join('/');
          if (rel.startsWith('..')) continue;
          // Status numbers come from the built-in Git extension API.
          const letter = [1, 7, 9].includes(c.status) ? 'N' : [2, 6].includes(c.status) ? 'D' : 'M';
          (out[roots.length > 1 ? root.name + '/' + rel : rel] ??= {})[side] = letter;
        }
      };
      add(repo.state.indexChanges, 's');
      add(repo.state.workingTreeChanges, 'w');
      add(repo.state.untrackedChanges ?? [], 'w');
    }
    return out;
  };

  const treeChanged = new vscode.EventEmitter<void>();
  const tree = vscode.window.createTreeView<string | FileInfo>('architectureStudio.modules', {
    showCollapseAll: true,
    treeDataProvider: {
      onDidChangeTreeData: treeChanged.event,
      getChildren: node => !snapshot ? []
        : !node ? [...new Set(snapshot.files.map(f => f.module))].sort((a, b) => a.localeCompare(b))
        : typeof node === 'string' ? snapshot.files.filter(f => f.module === node) : [],
      getTreeItem: node => typeof node === 'string' ? moduleItem(node) : fileItem(node),
    },
  });

  const moduleItem = (name: string) => {
    const files = snapshot!.files.filter(f => f.module === name);
    const git = changes();
    const count = (level: Issue['level']) => files.reduce((n, f) => n + f.issues.filter(i => i.level === level).length, 0);
    const violations = count('violation'), suspects = count('suspect');
    const changed = files.filter(f => git[f.path]).length;
    const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = name;
    item.iconPath = new vscode.ThemeIcon('package');
    item.description = [files.length + (files.length === 1 ? ' file' : ' files'), violations && violations + (violations === 1 ? ' violation' : ' violations'),
      suspects && suspects + ' suspect', changed && changed + ' changed'].filter(Boolean).join(', ');
    return item;
  };

  const fileItem = (file: FileInfo) => {
    const uri = fileUri(file.path);
    const item = new vscode.TreeItem(path.posix.basename(file.path));
    const line = Math.max(0, (file.issues[0]?.line ?? 1) - 1);
    item.resourceUri = uri; // Gives the file its theme icon and Git color.
    item.iconPath = vscode.ThemeIcon.File;
    item.description = file.issues[0] && issueText(file.issues[0]);
    item.tooltip = [file.path, ...file.issues.map(i => `Line ${i.line}: ${issueText(i)}`)].join('\n');
    if (uri) item.command = { command: 'vscode.open', title: 'Open File', arguments: [uri, { selection: new vscode.Range(line, 0, line, 0) }] };
    return item;
  };

  const refreshTree = () => {
    tree.message = worker ? 'Analyzing your project...'
      : snapshot && !snapshot.files.length ? 'No TypeScript, JavaScript or Java files found.' : undefined;
    treeChanged.fire();
  };

  // The snapshot only travels when it changes; Git and progress updates stay small.
  const send = (full = true) => panel?.webview.postMessage({ type: 'state', ...(full ? { snapshot } : {}), git: changes(), busy: !!worker, progress });
  const stop = () => { worker?.terminate(); worker = undefined; progress = undefined; };

  const run = () => {
    if (worker) return;
    roots = folders();
    if (!roots.length) return;
    dirty = false;
    const current = new Worker(path.join(__dirname, 'worker.js'), { workerData: { roots, cache } });
    worker = current;
    const done = () => {
      if (worker !== current) return;
      stop();
      send();
      refreshTree();
      if (dirty) later();
    };
    current.on('message', (m: any) => {
      if (worker !== current) return;
      if (m.progress) { progress = m.progress; send(false); return; }
      if (m.error) vscode.window.showErrorMessage('Architecture Studio: ' + m.error);
      else { snapshot = m.snapshot; cache = m.cache; publish(); }
      done();
    });
    current.on('error', e => { vscode.window.showErrorMessage('Architecture Studio: ' + e.message); done(); });
    send(false);
    refreshTree();
  };

  // Saved files are re-analyzed only while the page or the module list is visible, so a hidden view costs nothing.
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (dirty && snapshot && (panel?.visible || tree.visible)) run(); }, 1500);
  };

  let gitTimer: NodeJS.Timeout | undefined;
  const refresh = () => { clearTimeout(gitTimer); gitTimer = setTimeout(() => { send(false); treeChanged.fire(); }, 300); };
  const watchGit = async () => {
    const api = await vscode.extensions.getExtension('vscode.git')?.activate();
    git = api?.getAPI(1);
    const watch = (r: any) => context.subscriptions.push(r.state.onDidChange(refresh));
    git?.repositories.forEach(watch);
    if (git) context.subscriptions.push(git.onDidOpenRepository((r: any) => { watch(r); refresh(); }));
    refresh();
  };
  watchGit().catch(() => { /* Git disabled: everything else still works. */ });

  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const touched = (uri: vscode.Uri) => { if (!IGNORED.test(uri.fsPath)) { dirty = true; later(); } };
  context.subscriptions.push(watcher, watcher.onDidChange(touched), watcher.onDidCreate(touched), watcher.onDidDelete(touched),
    tree.onDidChangeVisibility(() => { if (tree.visible && dirty) later(); }));

  const show = () => {
    if (!vscode.workspace.workspaceFolders?.length) { vscode.window.showWarningMessage('Open a project folder first.'); return; }
    if (panel) { panel.reveal(); return; }
    if (!roots.length) roots = folders();

    panel = vscode.window.createWebviewPanel('architectureStudio', 'Architecture Studio', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    });
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
    panel.webview.html = html(panel.webview, context.extensionUri, roots.map(r => r.name).join(', '), context.globalState.get<string>('language', 'en'));
    panel.onDidChangeViewState(() => { if (panel?.visible && dirty) later(); });
    panel.webview.onDidReceiveMessage(async (m) => {
      if (m.type === 'ready') {
        send();
        if (page) panel?.webview.postMessage({ type: 'view', view: page });
        page = undefined;
      }
      if (m.type === 'analyze') run();
      if (m.type === 'language' && /^(en|pt-BR|es)$/.test(m.value)) context.globalState.update('language', m.value);
      if (m.type === 'cancel') { stop(); dirty = false; send(false); refreshTree(); }
      if (m.type === 'copy') {
        await vscode.env.clipboard.writeText(String(m.text));
        vscode.window.showInformationMessage('Pix code copied. Paste it in your banking app.');
      }
      if (m.type === 'fullscreen') {
        // Zen Mode is VS Code's own full screen. Leaving first makes entering it safe to repeat.
        await vscode.commands.executeCommand('workbench.action.exitZenMode');
        if (m.on === true) {
          await vscode.commands.executeCommand('workbench.action.toggleZenMode');
          // Zen Mode centers the editor by default, which would narrow the diagrams. Leaving Zen Mode restores the layout.
          if (vscode.workspace.getConfiguration('zenMode').get('centerLayout', true)) await vscode.commands.executeCommand('workbench.action.toggleCenteredLayout');
        }
      }
      const known = typeof m.path === 'string' && (snapshot?.files.some(f => f.path === m.path) || snapshot?.others.includes(m.path) || snapshot?.docs.some(d => d.path === m.path) || snapshot?.files.length && Object.values(snapshot.mentions).some(x => x.path === m.path));
      const uri = known ? fileUri(m.path) : undefined;
      try {
        if (m.type === 'doc' && uri) panel?.webview.postMessage({ type: 'doc', path: m.path, text: new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)) });
        if (m.type === 'open' && uri) {
          const position = new vscode.Position(Math.max(0, (m.line ?? 1) - 1), 0);
          await vscode.commands.executeCommand('vscode.open', uri, { selection: new vscode.Range(position, position), preview: true });
        }
        if (m.type === 'export' && typeof m.text === 'string') {
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'markdown', content: m.text }));
        }
      } catch {
        vscode.window.showWarningMessage('Could not open ' + m.path + '. Run Analyze Project again.');
      }
    });
    // The analysis stays: the module list and the Problems panel still use it.
    panel.onDidDispose(() => { panel = undefined; });
  };

  const showPage = (name: string) => {
    if (panel) panel.webview.postMessage({ type: 'view', view: name });
    else page = name;
    show();
  };

  context.subscriptions.push(tree, treeChanged, { dispose: () => { stop(); clearTimeout(timer); clearTimeout(gitTimer); } },
    vscode.commands.registerCommand('architectureStudio.open', show),
    vscode.commands.registerCommand('architectureStudio.analyze', () => { showPage('Architecture'); run(); }),
    vscode.commands.registerCommand('architectureStudio.guide', () => showPage('Guide')));
}

function html(webview: vscode.Webview, base: vscode.Uri, project: string, language: string) {
  const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(base, 'media', f));
  const name = project.replace(/[&<>"]/g, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
<link rel="stylesheet" href="${uri('main.css')}"></head><body data-project="${name}" data-icons="${uri('icons')}" data-pix="${uri('pix.png')}" data-lang="${language.replace(/[^\w-]/g, '')}"><div id="app"></div>
${['i18n.js', 'icons.js', 'common.js', 'structure.js', 'views.js', 'architecture.js', 'screens.js', 'access.js', 'main.js'].map(f => `<script src="${uri(f)}"></script>`).join('')}</body></html>`;
}
