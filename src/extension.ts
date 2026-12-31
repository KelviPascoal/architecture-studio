import * as vscode from 'vscode';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { Snapshot } from './analyzer';

export function activate(context: vscode.ExtensionContext) {
  let panel: vscode.WebviewPanel | undefined;
  let snapshot: Snapshot | undefined;
  let worker: Worker | undefined;
  let root: vscode.Uri | undefined;
  let git: any;

  const changes = () => {
    const out: Record<string, { s?: string; w?: string }> = {};
    const repo = root && git?.getRepository(root);
    if (!repo) return out;
    const add = (list: any[], side: 's' | 'w') => {
      for (const c of list) {
        const rel = path.relative(root!.fsPath, c.uri.fsPath).split(path.sep).join('/');
        if (rel.startsWith('..')) continue;
        // Status numbers come from the built-in Git extension API.
        const letter = [1, 7, 9].includes(c.status) ? 'N' : [2, 6].includes(c.status) ? 'D' : 'M';
        (out[rel] ??= {})[side] = letter;
      }
    };
    add(repo.state.indexChanges, 's');
    add(repo.state.workingTreeChanges, 'w');
    add(repo.state.untrackedChanges ?? [], 'w');
    return out;
  };

  // The snapshot only travels when it changes; Git updates stay small.
  const send = (full = true) => panel?.webview.postMessage({ type: 'state', ...(full ? { snapshot } : {}), git: changes(), busy: !!worker });
  const stop = () => { worker?.terminate(); worker = undefined; };

  const run = () => {
    if (!root || worker) return;
    const current = new Worker(path.join(__dirname, 'worker.js'), { workerData: root.fsPath });
    worker = current;
    const done = () => { if (worker === current) { worker = undefined; current.terminate(); send(); } };
    current.on('message', (s: Snapshot) => { snapshot = s; done(); });
    current.on('error', e => { vscode.window.showErrorMessage('Architecture Studio: ' + e.message); done(); });
    send();
  };

  context.subscriptions.push(vscode.commands.registerCommand('architectureStudio.open', async () => {
    if (panel) return panel.reveal();
    root = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) return vscode.window.showWarningMessage('Open a project folder first.');

    const api = await vscode.extensions.getExtension('vscode.git')?.activate();
    git = api?.getAPI(1);
    const watched: vscode.Disposable[] = [];
    let timer: NodeJS.Timeout | undefined;
    const refresh = () => { clearTimeout(timer); timer = setTimeout(() => send(false), 300); };
    const watch = (r: any) => watched.push(r.state.onDidChange(refresh));
    git?.repositories.forEach(watch);
    if (git) watched.push(git.onDidOpenRepository((r: any) => { watch(r); refresh(); }));

    panel = vscode.window.createWebviewPanel('architectureStudio', 'Architecture Studio', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    });
    panel.webview.html = html(panel.webview, context.extensionUri, root);
    panel.webview.onDidReceiveMessage(async (m) => {
      if (m.type === 'ready') send();
      if (m.type === 'analyze') run();
      if (m.type === 'cancel') { stop(); send(); }
      if (m.type === 'doc' || m.type === 'editDoc') {
        const doc = snapshot?.docs.find(d => d.path === m.path);
        if (!doc) return;
        const uri = vscode.Uri.joinPath(root!, doc.path);
        try {
          if (m.type === 'editDoc') await vscode.window.showTextDocument(uri);
          else panel?.webview.postMessage({ type: 'doc', path: doc.path, text: new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)) });
        } catch {
          vscode.window.showWarningMessage('Could not open ' + doc.path + '. Run Analyze Project again.');
        }
      }
      if (m.type === 'export' && typeof m.text === 'string') {
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'markdown', content: m.text }));
      }
      if (m.type === 'open' && snapshot?.files.some(f => f.path === m.path)) {
        const position = new vscode.Position(Math.max(0, (m.line ?? 1) - 1), 0);
        await vscode.window.showTextDocument(vscode.Uri.joinPath(root!, m.path), { selection: new vscode.Range(position, position), preview: true });
      }
    });
    panel.onDidDispose(() => { stop(); clearTimeout(timer); watched.forEach(d => d.dispose()); panel = undefined; });
  }));
}

function html(webview: vscode.Webview, base: vscode.Uri, root: vscode.Uri) {
  const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(base, 'media', f));
  const name = path.basename(root.fsPath).replace(/[&<>"]/g, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
<link rel="stylesheet" href="${uri('main.css')}"></head><body data-project="${name}"><div id="app"></div><script src="${uri('views.js')}"></script><script src="${uri('main.js')}"></script></body></html>`;
}
