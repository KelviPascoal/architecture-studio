// Runs the built extension, with its real worker, against a minimal stand-in for the VS Code API.
const Module = require('module'), path = require('path');
const repo = path.resolve(process.argv[2]), sent = [], opened = []; let onMessage; const commands = {};
const Uri = p => ({ fsPath: p });
const nothing = () => ({ dispose() {} });
const stub = {
  languages: { createDiagnosticCollection: () => ({ clear() {}, set() {}, dispose() {} }) }, Diagnostic: class {}, DiagnosticSeverity: {},
  commands: { registerCommand: (name, fn) => (commands[name] = fn, nothing()), executeCommand: async (_, uri) => opened.push(path.relative(repo, uri.fsPath)) },
  Uri: { file: Uri, joinPath: (u, ...p) => Uri(path.join(u.fsPath, ...p)) }, ViewColumn: { Active: -1 }, env: { language: 'en' },
  EventEmitter: class { event = nothing; fire() {} dispose() {} },
  Position: class { constructor(l) { this.line = l; } }, Range: class { constructor(a) { this.start = a; } },
  workspace: { workspaceFolders: [{ name: path.basename(repo), uri: Uri(repo) }], fs: { readFile: async u => require('fs').readFileSync(u.fsPath) },
    createFileSystemWatcher: () => ({ onDidChange: nothing, onDidCreate: nothing, onDidDelete: nothing, dispose() {} }) },
  extensions: { getExtension: () => undefined },
  window: { showErrorMessage: e => { console.error(e); process.exit(1); }, showWarningMessage: e => console.log('warning', e),
    createTreeView: () => ({ visible: false, onDidChangeVisibility: nothing, dispose() {} }),
    createWebviewPanel: () => ({ visible: true, onDidDispose: nothing, onDidChangeViewState: nothing, reveal() {},
      webview: { cspSource: 'x:', asWebviewUri: u => u.fsPath, html: '', postMessage: m => sent.push(m), onDidReceiveMessage: f => onMessage = f } }) },
};
const load = Module._load; Module._load = (r, ...a) => r === 'vscode' ? stub : load(r, ...a);
(async () => {
  require('../dist/extension').activate({ subscriptions: [], globalState: { get: (_, fallback) => fallback, update: () => {} }, extensionUri: Uri(path.join(__dirname, '..')) });
  await commands['architectureStudio.open']();
  await onMessage({ type: 'analyze' });
  const start = Date.now();
  while (!sent.some(m => m.snapshot)) { if (Date.now() - start > 60000) throw new Error('timeout'); await new Promise(r => setTimeout(r, 50)); }
  const s = sent.find(m => m.snapshot).snapshot;
  await onMessage({ type: 'open', path: s.files[0].path });
  await onMessage({ type: 'open', path: '../../etc/passwd' });
  console.log(path.basename(repo), 'ms', Date.now() - start, 'files', s.files.length, 'opened', opened.length);
  process.exit(opened.length === 1 ? 0 : 1);
})();
