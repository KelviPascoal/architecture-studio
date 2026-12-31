import * as vscode from 'vscode';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { Cache, Root, Snapshot } from './types';

const IGNORED = /[\\/](node_modules|target|build|dist|\.git|coverage|out|\.gradle|\.idea|\.next)[\\/]/;

export function activate(context: vscode.ExtensionContext) {
  let panel: vscode.WebviewPanel | undefined;
  let snapshot: Snapshot | undefined;
  let worker: Worker | undefined;
  let cache: Cache = new Map();
  let roots: Root[] = [];
  let progress: unknown;
  let dirty = false;
  let timer: NodeJS.Timeout | undefined;
  let git: any;
  const problems = vscode.languages.createDiagnosticCollection('Architecture Studio');
  context.subscriptions.push(problems);
  const publish = () => {
    problems.clear();
    for (const file of snapshot?.files ?? []) {
      const uri = file.issues.length ? fileUri(file.path) : undefined;
      if (uri) problems.set(uri, file.issues.map(i => {
        const text = i.key.replace(/\{(\d)\}/g, (_, n) => i.args[n]);
        const d = new vscode.Diagnostic(new vscode.Range(i.line - 1, 0, i.line - 1, 1000), `${text}${i.rule ? ` (${i.rule})` : ''}`,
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

  // The snapshot only travels when it changes; Git and progress updates stay small.
  const send = (full = true) => panel?.webview.postMessage({ type: 'state', ...(full ? { snapshot } : {}), git: changes(), busy: !!worker, progress });
  const stop = () => { worker?.terminate(); worker = undefined; progress = undefined; };

  const run = () => {
    roots = (vscode.workspace.workspaceFolders ?? []).map(f => ({ name: f.name, path: f.uri.fsPath }));
    if (!roots.length || worker) return;
    dirty = false;
    const current = new Worker(path.join(__dirname, 'worker.js'), { workerData: { roots, cache } });
    worker = current;
    const done = () => {
      if (worker !== current) return;
      stop();
      send();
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
  };

  // Saved files are re-analyzed only while the page is visible, so a hidden panel costs nothing.
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (dirty && snapshot && panel?.visible) run(); }, 1500);
  };

  context.subscriptions.push(vscode.commands.registerCommand('architectureStudio.open', async () => {
    if (panel) return panel.reveal();
    if (!vscode.workspace.workspaceFolders?.length) return vscode.window.showWarningMessage('Open a project folder first.');
    roots = vscode.workspace.workspaceFolders.map(f => ({ name: f.name, path: f.uri.fsPath }));

    const api = await vscode.extensions.getExtension('vscode.git')?.activate();
    git = api?.getAPI(1);
    const watched: vscode.Disposable[] = [];
    let gitTimer: NodeJS.Timeout | undefined;
    const refresh = () => { clearTimeout(gitTimer); gitTimer = setTimeout(() => send(false), 300); };
    const watch = (r: any) => watched.push(r.state.onDidChange(refresh));
    git?.repositories.forEach(watch);
    if (git) watched.push(git.onDidOpenRepository((r: any) => { watch(r); refresh(); }));

    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    const touched = (uri: vscode.Uri) => { if (!IGNORED.test(uri.fsPath)) { dirty = true; later(); } };
    watched.push(watcher, watcher.onDidChange(touched), watcher.onDidCreate(touched), watcher.onDidDelete(touched));

    panel = vscode.window.createWebviewPanel('architectureStudio', 'Architecture Studio', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    });
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
    panel.webview.html = html(panel.webview, context.extensionUri, roots.map(r => r.name).join(', '));
    panel.onDidChangeViewState(() => { if (panel?.visible && dirty) later(); });
    panel.webview.onDidReceiveMessage(async (m) => {
      if (m.type === 'ready') send();
      if (m.type === 'analyze') run();
      if (m.type === 'fullscreen') {
        // Zen Mode is VS Code's own full screen. Leaving first makes entering it safe to repeat.
        await vscode.commands.executeCommand('workbench.action.exitZenMode');
        if (m.on === true) {
          await vscode.commands.executeCommand('workbench.action.toggleZenMode');
          // Zen Mode centers the editor by default, which would narrow the diagrams. Leaving Zen Mode restores the layout.
          if (vscode.workspace.getConfiguration('zenMode').get('centerLayout', true)) await vscode.commands.executeCommand('workbench.action.toggleCenteredLayout');
        }
      }
      if (m.type === 'cancel') { stop(); dirty = false; send(false); }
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
    panel.onDidDispose(() => { stop(); clearTimeout(timer); clearTimeout(gitTimer); watched.forEach(d => d.dispose()); panel = undefined; snapshot = undefined; problems.clear(); cache = new Map(); });
  }));
}

function html(webview: vscode.Webview, base: vscode.Uri, project: string) {
  const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(base, 'media', f));
  const name = project.replace(/[&<>"]/g, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource}; script-src ${webview.cspSource};">
<link rel="stylesheet" href="${uri('main.css')}"></head><body data-project="${name}" data-icons="${uri('icons')}" data-lang="${vscode.env.language.replace(/[^\w-]/g, '')}"><div id="app"></div>
${['i18n.js', 'icons.js', 'common.js', 'structure.js', 'views.js', 'architecture.js', 'screens.js', 'access.js', 'main.js'].map(f => `<script src="${uri(f)}"></script>`).join('')}</body></html>`;
}
