import * as vscode from 'vscode';
import * as path from 'path';
import { Worker } from 'worker_threads';
import type { FileInfo, Snapshot } from './analyzer';

export function activate(context: vscode.ExtensionContext) {
  let panel: vscode.WebviewPanel | undefined;
  let snapshot: Snapshot | undefined;
  let worker: Worker | undefined;
  let root = vscode.workspace.workspaceFolders?.[0]?.uri;
  let git: any;
  let page: string | undefined;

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
    const issues = files.reduce((n, f) => n + f.issues.length, 0);
    const changed = files.filter(f => git[f.path]).length;
    const item = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = name;
    item.iconPath = new vscode.ThemeIcon('package');
    item.description = [files.length + (files.length === 1 ? ' file' : ' files'), issues && issues + ' suspect', changed && changed + ' changed'].filter(Boolean).join(', ');
    return item;
  };

  const fileItem = (file: FileInfo) => {
    const uri = vscode.Uri.joinPath(root!, file.path);
    const item = new vscode.TreeItem(path.posix.basename(file.path));
    const line = Math.max(0, (file.issues[0]?.line ?? 1) - 1);
    item.resourceUri = uri; // Gives the file its theme icon and Git color.
    item.iconPath = vscode.ThemeIcon.File;
    item.description = file.issues[0]?.text;
    item.tooltip = [file.path, ...file.issues.map(i => `Line ${i.line}: ${i.text}`)].join('\n');
    item.command = { command: 'vscode.open', title: 'Open File', arguments: [uri, { selection: new vscode.Range(line, 0, line, 0) }] };
    return item;
  };

  // The snapshot only travels when it changes; Git updates stay small.
  const send = (full = true) => {
    tree.message = worker ? 'Analyzing your project...'
      : snapshot && !snapshot.files.length ? 'No TypeScript or JavaScript files found. Java is not supported yet.' : undefined;
    treeChanged.fire();
    panel?.webview.postMessage({ type: 'state', ...(full ? { snapshot } : {}), git: changes(), busy: !!worker });
  };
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

  let timer: NodeJS.Timeout | undefined;
  const refresh = () => { clearTimeout(timer); timer = setTimeout(() => send(false), 300); };
  const watchGit = async () => {
    const api = await vscode.extensions.getExtension('vscode.git')?.activate();
    git = api?.getAPI(1);
    const watch = (r: any) => context.subscriptions.push(r.state.onDidChange(refresh));
    git?.repositories.forEach(watch);
    if (git) context.subscriptions.push(git.onDidOpenRepository((r: any) => { watch(r); refresh(); }));
    refresh();
  };
  watchGit().catch(() => { /* Git disabled: everything else still works. */ });

  const show = () => {
    root ??= vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) { vscode.window.showWarningMessage('Open a project folder first.'); return; }
    if (panel) { panel.reveal(); return; }

    panel = vscode.window.createWebviewPanel('architectureStudio', 'Architecture Studio', vscode.ViewColumn.Active, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
    });
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
    panel.webview.html = html(panel.webview, context.extensionUri, root);
    panel.webview.onDidReceiveMessage(async (m) => {
      if (m.type === 'ready') {
        send();
        if (page) panel?.webview.postMessage({ type: 'view', view: page });
        page = undefined;
      }
      if (m.type === 'analyze') run();
      if (m.type === 'cancel') { stop(); send(); }
      if (m.type === 'copy') {
        await vscode.env.clipboard.writeText(String(m.text));
        vscode.window.showInformationMessage('Pix code copied. Paste it in your banking app.');
      }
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
    panel.onDidDispose(() => { panel = undefined; });
  };

  const showPage = (name: string) => {
    if (panel) panel.webview.postMessage({ type: 'view', view: name });
    else page = name;
    show();
  };

  context.subscriptions.push(tree, treeChanged, { dispose: () => { stop(); clearTimeout(timer); } },
    vscode.commands.registerCommand('architectureStudio.open', () => { show(); }),
    vscode.commands.registerCommand('architectureStudio.analyze', () => { showPage('Architecture'); run(); }),
    vscode.commands.registerCommand('architectureStudio.guide', () => showPage('Guide')));
}

function html(webview: vscode.Webview, base: vscode.Uri, root: vscode.Uri) {
  const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(base, 'media', f));
  const name = path.basename(root.fsPath).replace(/[&<>"]/g, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
<link rel="stylesheet" href="${uri('main.css')}"></head><body data-project="${name}" data-pix="${uri('pix.png')}"><div id="app"></div><script src="${uri('views.js')}"></script><script src="${uri('main.js')}"></script></body></html>`;
}
