// Node back-ends: NestJS decorators and Express, Fastify or Koa registrations.
import * as ts from 'typescript';
import type { Access, Gate, Level, NodeAccess, NodeMark, NodeRoute, Proof } from './types';

const WANTED = /@nestjs|['"](express|fastify|koa|koa-router|@koa\/router|kafkajs)['"]|\b(app|router|fastify|server|\w+Router|\w+Routes)\s*\.\s*(get|post|put|patch|delete|use|route|register|all)\s*\(|\b(class|interface)\s+\w+(Dto|DTO|Event|Payload|Request|Response|Message)\b/;
const VERB = /^(get|post|put|patch|delete|del|all)$/i;
const ROUTER = /^(app|router|fastify|server|api|\w+Router|\w+Routes)$/;
const DATA = /(Dto|DTO|Event|Payload|Request|Response|Message|Command)$/;

export function readNodeAccess(text: string, file: string): NodeAccess | undefined {
  if (!WANTED.test(text)) return;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : /\.[mc]?js$/.test(file) ? ts.ScriptKind.JS : undefined);
  const rows = text.split('\n');
  const line = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
  const code = (n: ts.Node) => (rows[line(n) - 1] ?? '').trim().slice(0, 200);
  const out: NodeAccess = { imports: {}, routers: [], exported: [], routes: [], controllers: [], globalGuards: [], composed: {}, middleware: [], messages: [], data: [] };
  const framework = /['"](express|fastify|koa|koa-router|@koa\/router)['"]/.test(text);
  const messaging = /@nestjs\/microservices|kafkajs/.test(text);
  const routers = new Set<string>();

  const chain = (n: ts.Node): string => ts.isIdentifier(n) ? n.text
    : ts.isPropertyAccessExpression(n) ? (n.expression.kind === ts.SyntaxKind.ThisKeyword ? n.name.text : chain(n.expression) + '.' + n.name.text)
    : ts.isCallExpression(n) || ts.isNewExpression(n) ? chain(n.expression) : '';
  const literal = (n: ts.Node | undefined): string | undefined => !n ? undefined
    : ts.isStringLiteralLike(n) ? n.text
    : ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map(s => '{' + chain(s.expression).split('.').pop() + '}' + s.literal.text).join('')
    : undefined;
  /** Role or permission names written as arguments: 'admin', Role.Admin, ['a', 'b']. */
  const names = (n: ts.Node): string[] => ts.isStringLiteralLike(n) ? [n.text]
    : ts.isArrayLiteralExpression(n) ? n.elements.flatMap(names)
    : ts.isPropertyAccessExpression(n) ? [n.name.text]
    : ts.isObjectLiteralExpression(n) ? n.properties.flatMap(p => ts.isPropertyAssignment(p) && /role|permission|scope|action/i.test(p.name.getText(source)) ? names(p.initializer) : [])
    : ts.isSpreadElement(n) ? [] : [];
  const mark = (n: ts.Expression, at: ts.Node = n): NodeMark => {
    const call = ts.isCallExpression(n) || ts.isNewExpression(n) ? n : undefined;
    const name = ts.isArrowFunction(n) || ts.isFunctionExpression(n) ? '' : chain(n);
    return { name, args: [...(call?.arguments ?? [])].flatMap(names), inner: [...(call?.arguments ?? [])].map(chain).filter(Boolean), line: line(at), code: code(at) };
  };
  const decorators = (n: ts.Node) => (ts.canHaveDecorators(n) ? ts.getDecorators(n) ?? [] : []).map(d => mark(d.expression, d));
  const prop = (o: ts.ObjectLiteralExpression, name: string) => {
    const p = o.properties.find(p => p.name?.getText(source).replace(/["']/g, '') === name);
    return p && ts.isPropertyAssignment(p) ? p.initializer : p && ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
  };
  const items = (n: ts.Expression | undefined): ts.Expression[] => !n ? [] : ts.isArrayLiteralExpression(n) ? [...n.elements] : [n];
  const isRouter = (name: string) => routers.has(name) || ROUTER.test(name.split('.').pop()!);
  const required = (n: ts.Expression) => ts.isCallExpression(n) && chain(n.expression) === 'require' ? literal(n.arguments[0]) : undefined;

  const registration = (n: ts.CallExpression) => {
    if (!ts.isPropertyAccessExpression(n.expression)) return;
    const method = n.expression.name.text;
    let target: ts.Expression = n.expression.expression;
    // router.route('/x').get(a).delete(b)
    let fixed: ts.Expression | undefined;
    for (let t: ts.Expression = target; ts.isCallExpression(t) && ts.isPropertyAccessExpression(t.expression); t = t.expression.expression)
      if (t.expression.name.text === 'route') { fixed = t.arguments[0]; target = t.expression.expression; break; }
    const owner = chain(target).split('.')[0];
    if (!owner || !isRouter(owner)) return;
    const args = [...n.arguments];
    if (method === 'use' || method === 'register') {
      let path = literal(args[0]);
      if (path !== undefined) args.shift();
      if (method === 'register') { const options = args[1]; if (options && ts.isObjectLiteralExpression(options)) path = literal(prop(options, 'prefix')) ?? path; args.splice(1); }
      const children: string[] = [], marks: NodeMark[] = [];
      for (const a of args) {
        const spec = required(a) ?? (ts.isCallExpression(a) && chain(a.expression) === 'import' ? literal(a.arguments[0]) : undefined);
        const name = chain(a);
        if (spec) children.push(spec);
        else if (name.endsWith('.routes')) children.push(name.split('.')[0]);
        else if (ts.isIdentifier(a) && (out.imports[name] || routers.has(name))) children.push(name);
        else marks.push(mark(a));
      }
      if (children.length || marks.length) out.routes.push({ router: owner, use: true, verb: '', path: path ?? '', marks, children, line: line(n), code: code(n) });
      return;
    }
    let verb = method, path: string | undefined;
    if (method === 'route' && args[0] && ts.isObjectLiteralExpression(args[0])) {
      const o = args[0], marks = ['onRequest', 'preHandler', 'preValidation'].flatMap(k => items(prop(o, k))).map(e => mark(e));
      path = literal(prop(o, 'url'));
      if (path !== undefined) for (const m of items(prop(o, 'method'))) out.routes.push({ router: owner, use: false, verb: (literal(m) ?? 'ANY').toUpperCase(), path, marks, children: [], line: line(n), code: code(n) });
      return;
    }
    if (!VERB.test(verb)) return;
    if (fixed) path = literal(fixed);
    else { path = literal(args[0]); args.shift(); }
    if (path === undefined || (path !== '' && !path.startsWith('/') && path !== '*') || !args.length) return;
    const middle = args.slice(0, -1).flatMap(a => ts.isObjectLiteralExpression(a) ? ['onRequest', 'preHandler', 'preValidation'].flatMap(k => items(prop(a, k))) : items(a));
    out.routes.push({ router: owner, use: false, verb: verb.toUpperCase().replace('DEL', 'DELETE').replace('DELETEETE', 'DELETE').replace('ALL', 'ANY'), path, marks: middle.map(e => mark(e)), children: [], line: line(n), code: code(n) });
  };

  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text, c = n.importClause;
      if (c?.name) out.imports[c.name.text] = spec;
      if (c?.namedBindings) {
        if (ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) out.imports[e.name.text] = spec;
        else out.imports[c.namedBindings.name.text] = spec;
      }
    }
    if (ts.isVariableDeclaration(n) && n.initializer) {
      const spec = required(n.initializer);
      if (spec) {
        if (ts.isIdentifier(n.name)) out.imports[n.name.text] = spec;
        else if (ts.isObjectBindingPattern(n.name)) for (const e of n.name.elements) out.imports[e.name.getText(source)] = spec;
      } else if (ts.isIdentifier(n.name)) {
        const made = chain(n.initializer);
        if (framework && /^(express|express\.Router|Router|fastify|Fastify|KoaRouter|Koa)$/.test(made) && (ts.isCallExpression(n.initializer) || ts.isNewExpression(n.initializer))) { routers.add(n.name.text); out.routers.push(n.name.text); }
        // export const Auth = (...roles) => applyDecorators(Roles(...roles), UseGuards(RolesGuard))
        const body = ts.isArrowFunction(n.initializer) ? n.initializer.body : undefined;
        if (body && ts.isCallExpression(body) && chain(body.expression) === 'applyDecorators') out.composed[n.name.text] = body.arguments.map(a => mark(a));
      }
    }
    if (ts.isFunctionDeclaration(n) && n.name && n.body) for (const s of n.body.statements)
      if (ts.isReturnStatement(s) && s.expression && ts.isCallExpression(s.expression) && chain(s.expression.expression) === 'applyDecorators') out.composed[n.name.text] = s.expression.arguments.map(a => mark(a));
    // export default router; module.exports = router
    if (ts.isExportAssignment(n) && ts.isIdentifier(n.expression)) out.exported.push(n.expression.text);
    if (ts.isBinaryExpression(n) && chain(n.left) === 'module.exports' && ts.isIdentifier(n.right)) out.exported.push(n.right.text);

    if ((ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n)) && n.name) {
      const name = n.name.text;
      const members = n.members.filter(m => ts.isPropertyDeclaration(m) || ts.isPropertySignature(m));
      if (DATA.test(name) && members.length) out.data.push({ name, line: line(n), fields: members.map(m => `${(m as ts.PropertySignature).type?.getText(source) ?? 'any'} ${m.name!.getText(source)}`) });
    }
    if (ts.isClassDeclaration(n) && n.name) {
      const marks = decorators(n);
      const controller = marks.find(m => m.name === 'Controller');
      if (controller) {
        const raw = ts.getDecorators(n)!.map(d => d.expression).find(e => ts.isCallExpression(e) && chain(e.expression) === 'Controller') as ts.CallExpression;
        const first = raw.arguments[0];
        const paths = first && ts.isObjectLiteralExpression(first) ? items(prop(first, 'path')) : items(first);
        const version = first && ts.isObjectLiteralExpression(first) ? literal(prop(first, 'version')) : undefined;
        const methods = n.members.filter(ts.isMethodDeclaration).flatMap(m => {
          const own = decorators(m);
          const verb = own.find(d => /^(Get|Post|Put|Patch|Delete|All)$/.test(d.name));
          return verb ? [{ name: m.name.getText(source), verb: verb.name === 'All' ? 'ANY' : verb.name.toUpperCase(), routes: verb.args.length ? verb.args : [''], marks: own.filter(d => d !== verb), version: own.find(d => d.name === 'Version')?.args[0], line: line(m) }] : [];
        });
        out.controllers.push({ name: n.name.text, prefixes: paths.length ? paths.map(p => literal(p) ?? '{' + chain(p) + '}') : [''], version, marks, methods });
      }
      for (const m of n.members.filter(ts.isMethodDeclaration)) for (const d of decorators(m)) if (/^(MessagePattern|EventPattern)$/.test(d.name)) out.messages.push({ sends: false, channel: d.args[0] ?? d.inner[0] ?? d.name, line: d.line, code: d.code });
    }
    if (ts.isCallExpression(n)) {
      registration(n);
      const name = chain(n.expression), method = name.split('.').pop()!;
      if (method === 'setGlobalPrefix') { const value = literal(n.arguments[0]); if (value !== undefined) out.prefix = value; }
      if (method === 'enableVersioning') out.versioning = true;
      if (method === 'useGlobalGuards') out.globalGuards.push(...n.arguments.map(a => mark(a, n)));
      // consumer.apply(AuthMiddleware).exclude('health').forRoutes('*')
      if (method === 'forRoutes' && ts.isPropertyAccessExpression(n.expression)) {
        let t: ts.Expression = n.expression.expression, excluded: string[] = [], applied: NodeMark[] = [];
        while (ts.isCallExpression(t) && ts.isPropertyAccessExpression(t.expression)) {
          if (t.expression.name.text === 'exclude') excluded = t.arguments.flatMap(a => ts.isObjectLiteralExpression(a) ? [literal(prop(a, 'path')) ?? ''] : [literal(a) ?? '']).filter(Boolean);
          if (t.expression.name.text === 'apply') applied = t.arguments.map(a => mark(a, t));
          t = t.expression.expression;
        }
        const targets = n.arguments.map(a => ts.isObjectLiteralExpression(a) ? literal(prop(a, 'path')) ?? '' : literal(a) ?? chain(a)).filter(Boolean);
        if (applied.length) out.middleware.push({ marks: applied, targets, excluded });
      }
      if (messaging && /^(emit|send)$/.test(method) && /(client|proxy|kafka|rmq|broker|producer)/i.test(name)) {
        const first = n.arguments[0];
        const channel = literal(first) ?? (first && ts.isObjectLiteralExpression(first) ? literal(prop(first, 'topic')) ?? literal(prop(first, 'cmd')) : undefined);
        if (channel) out.messages.push({ sends: true, channel, line: line(n), code: code(n) });
      }
      if (messaging && method === 'subscribe' && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) {
        const topic = literal(prop(n.arguments[0], 'topic'));
        if (topic) out.messages.push({ sends: false, channel: topic, line: line(n), code: code(n) });
      }
    }
    // { provide: APP_GUARD, useClass: JwtAuthGuard }
    if (ts.isObjectLiteralExpression(n) && chain(prop(n, 'provide') ?? n) === 'APP_GUARD') { const used = prop(n, 'useClass') ?? prop(n, 'useExisting'); if (used) out.globalGuards.push(mark(used, n)); }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return out;
}

// ---------------------------------------------------------------- Combining files

export interface NodeFile { file: string; name: string; unit: string; dir: string; facts: NodeAccess; }
type Use = (name: string, proof: Proof) => void;

const HARMLESS = /(valid|upload|multer|logg|^log|cors|helmet|rate|limit|throttl|body|parser|json|urlencoded|cache|error|static|cookie|compress|sanitiz|morgan|swagger|interceptor|pipe|filter|serializ|metric|trace|asyncHandler|catchAsync|optional)/i;
const ROLE = /(role|permission|authori[sz]|scope|^can$|\.can$|acl|polic|admin|abilit)/i;
const AUTH = /(auth|jwt|token|login|logged|session|protect|passport|bearer|secur|guard|verifyUser|requireUser)/i;
const PUBLIC = /^(Public|SkipAuth|AllowAnonymous|IsPublic|NoAuth|Anonymous)$/;
const PERMS = /^(Roles?|HasRoles?|Permissions?|RequirePermissions?|RequireRoles?|Scopes?|RequireScopes?|CheckPolicies|CheckAbilit(y|ies))$/;
type Kind = 'role' | 'auth' | 'harmless' | 'unknown';
const kindOf = (m: NodeMark, custom: string[]): Kind => !m.name ? 'unknown' : custom.includes(m.name) ? 'auth' : HARMLESS.test(m.name) ? 'harmless' : ROLE.test(m.name) ? 'role' : AUTH.test(m.name) ? 'auth' : 'unknown';
const unique = <T>(list: T[]) => [...new Set(list)];
const join = (...parts: string[]) => ('/' + parts.join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1').replace(/:(\w+)\??/g, '{$1}');

export function buildNode(files: NodeFile[], resolve: (from: string, spec: string) => string | undefined, custom: string[], access: Access, use: Use) {
  if (!files.length) return;
  const byFile = new Map(files.map(f => [f.file, f]));
  interface Found extends Omit<NodeRoute, 'children' | 'marks'> { file: NodeFile; marks: { mark: NodeMark; file: NodeFile }[]; full: string; }
  const found: (Found | (Gate & { verb: string; full: string; name: string; file: NodeFile; line: number; pending: true }))[] = [];

  // Express, Fastify and Koa: follow app.use('/prefix', guard, router) from file to file.
  const mounted = new Set<string>();
  const childFile = (f: NodeFile, child: string) => { const spec = f.facts.imports[child] ?? (/^[./]/.test(child) ? child : undefined); return spec ? byFile.get(resolve(f.file, spec) ?? '') : undefined; };
  for (const f of files) for (const r of f.facts.routes) for (const c of r.children) { const t = childFile(f, c); if (t && t !== f) mounted.add(t.file); }
  const routes: Found[] = [];
  const walk = (f: NodeFile, only: string | undefined, prefix: string, inherited: Found['marks'], seen: Set<string>) => {
    const used: { path: string; marks: Found['marks']; router: string }[] = [];
    for (const r of f.facts.routes) {
      if (only && r.router !== only) continue;
      const marks = r.marks.map(mark => ({ mark, file: f }));
      const before = used.filter(u => u.router === r.router && (!u.path || r.path === u.path || r.path.startsWith(u.path + '/'))).flatMap(u => u.marks);
      if (r.use) {
        if (!r.children.length) { used.push({ path: r.path, marks, router: r.router }); continue; }
        for (const child of r.children) {
          const target = childFile(f, child);
          const local = !target && f.facts.routers.includes(child);
          const next = target ?? (local ? f : undefined);
          const id = next && next.file + '#' + (local ? child : '');
          if (next && !seen.has(id!)) walk(next, local ? child : undefined, join(prefix, r.path), [...inherited, ...before, ...marks], new Set([...seen, id!]));
        }
      } else routes.push({ ...r, file: f, full: join(prefix, r.path), marks: [...inherited, ...before, ...marks] });
    }
  };
  for (const f of files) {
    if (mounted.has(f.file) || !f.facts.routes.length) continue;
    // Routers declared here and mounted here are reached through their parent.
    const local = new Set(f.facts.routes.flatMap(r => r.children).filter(c => f.facts.routers.includes(c)));
    for (const router of unique(f.facts.routes.map(r => r.router))) if (!local.has(router)) walk(f, router, '', [], new Set([f.file + '#' + router]));
  }

  const units = unique(files.map(f => f.unit));
  for (const unit of units) {
    const mine = files.filter(f => f.unit === unit);
    const prefix = mine.find(f => f.facts.prefix !== undefined)?.facts.prefix ?? '';
    const versioning = mine.some(f => f.facts.versioning);
    const global = mine.flatMap(f => f.facts.globalGuards.map(mark => ({ mark, file: f }))).filter(g => kindOf(g.mark, custom) !== 'harmless');
    const middleware = mine.flatMap(f => f.facts.middleware.map(m => ({ ...m, file: f })));
    const composed: Record<string, NodeMark[]> = Object.assign({}, ...mine.map(f => f.facts.composed));
    const express = routes.filter(r => r.file.unit === unit);
    const guardedExpress = express.some(r => r.marks.some(m => ['auth', 'role'].includes(kindOf(m.mark, custom))));
    const hasGuards = guardedExpress || global.length > 0 || middleware.length > 0 || mine.some(f => f.facts.controllers.some(c => [c.marks, ...c.methods.map(m => m.marks)].some(list => list.some(m => m.name === 'UseGuards' || composed[m.name]))));
    const proof = (f: NodeFile, m: NodeMark, label = m.name): Proof => ({ label, path: f.name, line: m.line, code: m.code });

    /** The level that a list of guards and middleware proves. */
    const gate = (list: { mark: NodeMark; file: NodeFile; kind: Kind; perms: string[] }[], open: { mark: NodeMark; file: NodeFile } | undefined): Gate => {
      const notes: Gate['notes'] = [], proofs: Proof[] = [], perms: string[] = [];
      let level: Level;
      const guards = list.filter(g => g.kind === 'auth' || g.kind === 'role');
      for (const g of list) {
        if (g.kind === 'harmless') continue;
        proofs.push(proof(g.file, g.mark));
        for (const p of g.perms) { perms.push(p); use(p, proof(g.file, g.mark)); }
      }
      const unread = list.filter(g => g.kind === 'unknown' && !g.perms.length);
      if (guards.length) level = perms.length || guards.some(g => g.kind === 'role') ? 'restricted' : 'authenticated';
      else if (open) { level = 'public'; proofs.push(proof(open.file, open.mark)); }
      else if (perms.length) { level = 'unknown'; notes.push({ key: 'A permission is declared but no guard was found to enforce it', args: [] }); }
      else if (unread.length) { level = 'unknown'; notes.push({ key: 'Could not tell what {0} does. If it checks access, add it to .architecture-studio.json', args: [unique(unread.map(g => g.mark.name || 'inline')).join(', ')] }); }
      else if (hasGuards) { level = 'public'; notes.push({ key: 'No guard on this route, while other routes have one', args: [] }); }
      else { level = 'unknown'; notes.push({ key: 'No guard was found on this route', args: [] }); }
      return { access: level, perms: unique(perms), proofs, notes };
    };
    const add = (verb: string, route: string, name: string, f: NodeFile, line: number, g: Gate) =>
      access.endpoints.push({ verb, route, name, path: f.name, line, unit: f.dir, ...g });

    for (const r of express) {
      const list = r.marks.map(m => { const kind = kindOf(m.mark, custom); return { ...m, kind, perms: kind === 'role' ? (m.mark.args.length ? m.mark.args : /admin/i.test(m.mark.name) ? ['admin'] : []) : [] }; });
      add(r.verb, r.full, r.router, r.file, r.line, gate(list, undefined));
    }

    // NestJS.
    const expand = (marks: NodeMark[]): NodeMark[] => marks.flatMap(m => composed[m.name] ? composed[m.name].map(inner => ({ ...inner, args: inner.args.length ? inner.args : m.args, line: m.line, code: m.code })) : [m]);
    for (const f of mine) for (const c of f.facts.controllers) for (const method of c.methods) {
      const version = method.version ?? c.version;
      for (const base of c.prefixes) for (const sub of method.routes) {
        const route = join(prefix, versioning && version ? 'v' + version : '', base, sub);
        const marks = expand([...c.marks, ...method.marks]);
        const list: { mark: NodeMark; file: NodeFile; kind: Kind; perms: string[] }[] = [];
        const open = marks.find(m => PUBLIC.test(m.name) || (m.name === 'SetMetadata' && /public/i.test(m.args[0] ?? '')));
        for (const m of marks) {
          if (m.name === 'UseGuards') for (const inner of m.inner) {
            const guard = { ...m, name: inner.split('.').pop()! };
            const kind = kindOf(guard, custom);
            list.push({ mark: guard, file: f, kind: kind === 'harmless' ? kind : kind === 'role' ? 'role' : 'auth', perms: [] });
          }
          else if (PERMS.test(m.name)) list.push({ mark: m, file: f, kind: 'unknown', perms: m.args });
        }
        if (!open) for (const g of global) list.push({ ...g, kind: 'auth', perms: [] });
        for (const m of middleware) {
          const hit = m.targets.some(t => t === '*' || t === c.name || (/^[\/a-z]/.test(t) && route.endsWith(join(t))) || t === '(.*)' || t === '{*path}');
          if (hit && !m.excluded.some(e => route.endsWith(join(e)))) for (const mark of m.marks) list.push({ mark, file: m.file, kind: kindOf(mark, custom), perms: [] });
        }
        // A RolesGuard with no role to require does not restrict anything by itself.
        if (!list.some(g => g.perms.length)) for (const g of list) if (g.kind === 'role') g.kind = 'auth';
        add(method.verb, route, c.name + '.' + method.name, f, method.line, gate(list, open && { mark: open, file: f }));
      }
    }
  }
}
