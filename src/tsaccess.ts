// Facts about pages, guards, permissions and HTTP calls in one TypeScript or JavaScript file.
import * as ts from 'typescript';
import type { Guard, TsAccess, TsRoute, Value } from './types';

const WANTED = /(?:import\.meta|process)\.env\.\w|_PATHS\b|_URLS?\b|ENDPOINTS\b|\w*(?:[Rr]equest|[Ff]etch)\w*\s*[<(]|@react-router\/dev|route-config|\bchildren\b|<Outlet\b|Layout\b|path\s*:|<Route\b|\bfetch\(|axios|\.(get|post|put|patch|delete|request)\s*(<[^()]*>)?\(|[Rr]ole|ROLE|[Pp]ermission|PERMISSION|Guard|Protected|canActivate|Authori[sz]|\bpaths?\b|redirect\(|middleware|POLIC/;
const GUARD = /^(Protected|Private|Require[sd]?|Restricted|Secured?|Authenticated|Auth|Authori[sz]ed?|Authori[sz]ation|Permission|Role)(\w*(Route|Guard|Gate|Wrapper|Only|Check|Boundary|Required))?$|^(Protected|Private|Authenticated|Require[sd]?)\w*Layout$|Guard$|^Require[A-Z]\w*|^Can$|^Has(Role|Permission|Access|Authority)\w*|^With(Auth|Role|Permission)\w*|^Authori[sz](e|ed|ation)$|^Restrict\w*|^AccessControl$/i;
const PUBLIC = /^(Public|Guest|Anonymous|Unauthenticated)\w*(Route|Guard|Only|Layout|Gate)?$/;
const NOT_GUARD = /(Provider|Context|Boundary|Error|Loader|Form|Button|Page|Dialog|Modal|Service|Store|Schema)$/;
const PROPS = /^(allowedRoles?|roles?|permissions?|requiredPermissions?|requiredRoles?|requiredRole|anyOf|allOf|authorit(y|ies)|scopes?|claims?|policy|policies|policyCheck|can|perm)$/i;
const CHECK = /^(has|check|use|require[sd]?|with)?_?(any|all)?_?(permissions?|roles?|authorit(y|ies)|access|claims?|scopes?|polic(y|ies))(for)?$|^(can|cannot|hasAnyRole|hasRole|isAllowed|isGranted|authori[sz]e)$/i;
// Building blocks of a design system say nothing about what they do.
const UI = /^(Fragment|Suspense|React|Button|IconButton|Typography|Text|Box|Stack|Flex|Grid|Card|Icon|Link|Tooltip|Dialog|Modal|Menu|MenuItem|DropdownMenu|Popover|Tag|Tags|Badge|Label|Input|Select|Checkbox|Switch|Table|Form)(\.|$)/;
const CLIENT = /(api|http|client|axios|request|rest|fetcher)\w*$/i;
export const DECLARES = /role|permission|scope|authorit|polic|claim/i;

export const isGuard = (name: string, extra: string[] = []) => extra.includes(name) || (GUARD.test(name) && !NOT_GUARD.test(name) && !PUBLIC.test(name));

export function readTsAccess(text: string, file: string, custom: string[] = []): TsAccess | undefined {
  if (!WANTED.test(text) && !custom.some(c => text.includes(c)) && !/[\\/](app|pages)[\\/]/.test(file)) return;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : /\.m?js$/.test(file) ? ts.ScriptKind.JSX : undefined);
  const rows = text.split('\n');
  const line = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
  const code = (n: ts.Node) => (rows[line(n) - 1] ?? '').trim().slice(0, 200);
  const out: TsAccess = { imports: {}, constants: {}, declared: [], routes: [], checks: [], calls: [], guards: [], wrappers: [], handlers: [], exportsDefault: false, server: false, renders: [] };

  const unwrap = (n: ts.Expression): ts.Expression => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) ? unwrap(n.expression) : n;
  const chain = (n: ts.Expression): string | undefined => ts.isIdentifier(n) ? n.text
    : ts.isPropertyAccessExpression(n) ? (n.expression.kind === ts.SyntaxKind.ThisKeyword ? n.name.text : chain(n.expression) && chain(n.expression) + '.' + n.name.text)
    : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) ? chain(n.expression) && chain(n.expression) + '.' + n.argumentExpression.text : undefined;
  /** Literal strings, or "$name" references that are resolved across files later. */
  const values = (n: ts.Expression | undefined): Value[] => {
    if (!n) return [];
    n = unwrap(n);
    if (ts.isStringLiteralLike(n)) return [n.text];
    if (ts.isArrayLiteralExpression(n)) return n.elements.flatMap(values);
    if (ts.isConditionalExpression(n)) return [...values(n.whenTrue), ...values(n.whenFalse)];
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && DECLARES.test(chain(n.expression) ?? '')) return [n.argumentExpression.text];
    if (ts.isCallExpression(n) && ts.isElementAccessExpression(n.expression)) return values(n.expression);
    const name = chain(n);
    return name && name.includes('.') ? ['$' + name] : name && /^[A-Z][A-Z0-9_]+$/.test(name) ? ['$' + name] : [];
  };
  /** A URL or route text; unknown parts become {name}. */
  const template = (n: ts.Expression | undefined): string | undefined => {
    if (!n) return;
    n = unwrap(n);
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map(s => '${' + (chain(s.expression) ?? 'value') + '}' + s.literal.text).join('');
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = template(n.left) ?? '${' + (chain(n.left) ?? 'value') + '}', b = template(n.right) ?? '${' + (chain(n.right as ts.Expression) ?? 'value') + '}';
      return a + b;
    }
    const name = chain(n);
    if (name?.includes('.') || (name && /^[A-Z][A-Z0-9_]+$/.test(name))) return '${' + name + '}';
    if (ts.isCallExpression(n) && /(path|route|url|href|link|endpoint)/i.test(chain(n.expression) ?? '')) return '${' + chain(n.expression) + '}';
    return;
  };
  const prop = (o: ts.ObjectLiteralExpression, name: string) => {
    for (const p of o.properties) {
      if (p.name?.getText(source).replace(/["']/g, '') !== name) continue;
      if (ts.isPropertyAssignment(p)) return p.initializer;
      if (ts.isShorthandPropertyAssignment(p)) return p.name;
      if (ts.isMethodDeclaration(p)) return p.name as unknown as ts.Expression;
    }
  };

  /** What a permission check protects: the element it shows, or the name given to its result. */
  const contextOf = (n: ts.Node): string | undefined => {
    const generic = /^(has\w*(permission|role|access)\w*|result|value|allowed|enabled|visible|is\w{0,3}|can|check|render|default)$/i;
    // The words a user would see, or the handler that runs, say what is protected: "Add user", "Resend invite".
    const shows = (root: ts.Node): string | undefined => {
      const keys: string[] = [], texts: string[] = [], handlers: string[] = [], parts: string[] = [];
      const scan = (x: ts.Node) => {
        if (ts.isJsxOpeningElement(x) || ts.isJsxSelfClosingElement(x)) {
          const tag = tagOf(x);
          if (/^[A-Z]/.test(tag) && !UI.test(tag) && !isGuard(tag, custom)) parts.push(tag);
          for (const a of attribute(x, /^on(Click|Press|Select|Submit|Confirm|Delete|Edit|Remove)$/)) {
            let v = attrValue(a);
            if (v && ts.isArrowFunction(v) && ts.isCallExpression(v.body)) v = v.body.expression;
            const name = v && chain(v)?.split('.').pop();
            if (name && !/^(set[A-Z]|toggle|open|close|handle(Click|Press|Open|Close|Submit)?$|on(Click|Open|Close)$)/.test(name)) handlers.push(name.replace(/^(handle|on)(?=[A-Z])/, ''));
          }
        } else if (ts.isJsxText(x) && x.text.trim().length > 1) texts.push(x.text.trim());
        else if (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && /^(t|\$t|translate)$/.test(x.expression.text) && x.arguments[0] && ts.isStringLiteralLike(x.arguments[0])) keys.push((x.arguments[0] as ts.StringLiteralLike).text);
        ts.forEachChild(x, scan);
      };
      scan(root);
      // "userManager.addUser.button" names the action in the part before "button".
      const WRAP = /^(button|label|title|text|cta|action|description|tooltip|message|sending|loading|placeholder)$/i;
      const key = [...keys.filter(k => /\.(button|cta|action)$/i.test(k)), ...keys][0]?.split(/[.:]/).filter(p => !WRAP.test(p)).pop();
      const text = texts.find(x => x.length <= 40 && /[A-Za-z]/.test(x));
      return handlers[0] ?? key ?? text ?? parts[0];
    };
    for (let p: ts.Node | undefined = n.parent, child: ts.Node = n; p && p !== source; child = p, p = p.parent) {
      if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && child === p.left) { const s = shows(p.right); if (s) return s; }
      if (ts.isConditionalExpression(p) && child === p.condition) { const s = shows(p.whenTrue); if (s) return s; }
      const named = ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p) ? p.name?.getText(source) : undefined;
      if (named && !generic.test(named) && /^[\w$]+$/.test(named)) return named;
    }
  };

  const tagOf = (n: ts.JsxOpeningLikeElement) => n.tagName.getText(source);
  const attribute = (n: ts.JsxOpeningLikeElement, name: RegExp) => n.attributes.properties.filter((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && name.test(a.name.getText(source)));
  const attrValue = (a: ts.JsxAttribute): ts.Expression | undefined => !a.initializer ? undefined : ts.isStringLiteral(a.initializer) ? a.initializer : ts.isJsxExpression(a.initializer) ? a.initializer.expression : undefined;
  const guardFrom = (name: string, at: ts.Node, perms: Value[]): Guard => ({ name, perms, public: PUBLIC.test(name), line: line(at), code: code(at) });
  const jsxGuard = (n: ts.JsxOpeningLikeElement): Guard | undefined => {
    const name = tagOf(n);
    if (!isGuard(name, custom) && !PUBLIC.test(name)) return;
    const perms = attribute(n, PROPS).flatMap(a => values(attrValue(a)));
    if (!perms.length && /Role/.test(name)) perms.push(...attribute(n, /^(mode|type|variant|allow)$/).flatMap(x => values(attrValue(x))));
    if (name === 'Can') {
      const action = attribute(n, /^(I|do|action)$/)[0], subject = attribute(n, /^(a|an|on|subject|this)$/)[0];
      const [x] = action ? values(attrValue(action)) : [], [y] = subject ? values(attrValue(subject)) : [];
      if (x) perms.push(y ? x + ':' + y : x);
    }
    return guardFrom(name, n, perms);
  };
  /** Guards and component names inside a route element such as <Guard><Layout><Page/></Layout></Guard>. */
  const element = (n: ts.Node | undefined, route: TsRoute) => {
    if (!n) return;
    const visit = (x: ts.Node) => {
      if (ts.isJsxOpeningElement(x) || ts.isJsxSelfClosingElement(x)) {
        const guard = jsxGuard(x);
        if (guard) route.guards.push(guard);
        else if (/^[A-Z]/.test(tagOf(x)) && !/^(Suspense|Fragment|React\.|ErrorBoundary|Navigate|Outlet)/.test(tagOf(x))) route.component = tagOf(x);
        if (tagOf(x) === 'Navigate') route.redirect = true;
      }
      ts.forEachChild(x, visit);
    };
    visit(n);
  };
  const lazyOf = (n: ts.Node | undefined): string | undefined => {
    let spec: string | undefined;
    const visit = (x: ts.Node) => {
      if (ts.isCallExpression(x) && x.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(x.arguments[0])) spec ??= (x.arguments[0] as ts.StringLiteralLike).text;
      else ts.forEachChild(x, visit);
    };
    if (n) visit(n);
    return spec;
  };

  // React Router (framework mode) and Remix: routes.ts built with route(), index(), layout() and prefix().
  const arrays = new Map<string, ts.Expression>();
  const join = (a: string, b: string) => [a, b].map(x => x.replace(/^\/|\/$/g, '')).filter(Boolean).join('/');
  const configEntry = (n: ts.Expression, parent: number, base: string) => {
    if (ts.isSpreadElement(n)) return configEntry(n.expression, parent, base);
    n = unwrap(n);
    if (ts.isArrayLiteralExpression(n)) n.elements.forEach(e => configEntry(e, parent, base));
    else if (ts.isConditionalExpression(n)) { configEntry(n.whenTrue, parent, base); configEntry(n.whenFalse, parent, base); }
    else if (ts.isIdentifier(n)) {
      const local = arrays.get(n.text);
      if (local) configEntry(local, parent, base);
      else if (out.imports[n.text]) out.routes.push({ path: base, parent, guards: [], lazy: out.imports[n.text], line: line(n), code: code(n) });
    } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const helper = n.expression.text, [first, second] = n.arguments;
      if (helper === 'prefix') { if (second) configEntry(second, parent, join(base, template(first) ?? '')); return; }
      if (!/^(route|index|layout)$/.test(helper)) return;
      const file = template(helper === 'route' ? second : first);
      const route: TsRoute = { path: helper === 'route' ? join(base, template(first) ?? '') : base, parent, guards: [], layout: helper === 'layout', line: line(n), code: code(n) };
      if (file) route.module = file.startsWith('.') ? file : './' + file;
      const index = out.routes.push(route) - 1;
      const children = [...n.arguments].slice(helper === 'route' ? 2 : 1).find(x => ts.isArrayLiteralExpression(unwrap(x)));
      // A layout adds no path of its own, but a prefix around it still applies to its children.
      if (children) configEntry(children, index, '');
    }
  };
  const routeConfig = () => {
    let main: ts.Expression | undefined;
    const exported: ts.Expression[] = [];
    for (const s of source.statements) {
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        arrays.set(d.name.text, d.initializer);
        if (ts.getModifiers(s)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) exported.push(d.initializer);
      }
      if (ts.isExportAssignment(s)) main = s.expression;
    }
    for (const list of main ? [main] : exported) configEntry(list, -1, '');
  };

  const ROUTEY = ['element', 'component', 'Component', 'lazy', 'loadComponent', 'loadChildren', 'children', 'canActivate', 'canMatch', 'redirectTo', 'loader', 'index'];
  const routeObject = (o: ts.ObjectLiteralExpression, parent: number) => {
    const p = prop(o, 'path'), path = template(p);
    const has = ROUTEY.filter(k => prop(o, k));
    const isRoute = has.length && (path !== undefined || has.includes('children') || has.includes('index'));
    if (!isRoute) return false;
    const route: TsRoute = { path: path ?? '', parent, guards: [], line: line(o), code: code(p ? p.parent : o) };
    const index = out.routes.push(route) - 1;
    element(prop(o, 'element'), route);
    const component = prop(o, 'component') ?? prop(o, 'Component');
    if (component) route.component = chain(unwrap(component)) ?? route.component;
    route.lazy = lazyOf(prop(o, 'lazy') ?? prop(o, 'loadComponent') ?? prop(o, 'loadChildren') ?? component);
    if (prop(o, 'redirectTo')) route.redirect = true;
    for (const key of ['canActivate', 'canActivateChild', 'canMatch', 'canLoad', 'beforeEnter', 'middleware']) {
      const list = prop(o, key);
      if (!list) continue;
      for (const item of ts.isArrayLiteralExpression(list) ? list.elements : [list]) {
        const call = ts.isCallExpression(item) ? item : undefined;
        const name = chain(unwrap(call ? call.expression : item)) ?? key;
        route.guards.push(guardFrom(name, item, call ? call.arguments.flatMap(a => values(a)) : []));
      }
    }
    // Angular data, Vue meta and React Router handle carry the rules of a route.
    for (const key of ['data', 'meta', 'handle']) {
      const bag = prop(o, key);
      if (!bag || !ts.isObjectLiteralExpression(bag)) continue;
      const perms = bag.properties.flatMap(x => ts.isPropertyAssignment(x) && PROPS.test(x.name.getText(source)) ? values(x.initializer) : []);
      const required = bag.properties.some(x => ts.isPropertyAssignment(x) && /^(requiresAuth|auth|private|protected)$/i.test(x.name.getText(source)) && x.initializer.kind === ts.SyntaxKind.TrueKeyword);
      if (perms.length || required) route.guards.push(guardFrom(key, bag, perms));
      if (bag.properties.some(x => ts.isPropertyAssignment(x) && /^(public|isPublic)$/i.test(x.name.getText(source)) && x.initializer.kind === ts.SyntaxKind.TrueKeyword)) route.guards.push({ name: key, perms: [], public: true, line: line(bag), code: code(bag) });
    }
    const children = prop(o, 'children');
    if (children) {
      if (ts.isArrayLiteralExpression(children)) for (const c of children.elements) visit(c, index);
      else {
        visit(children, index);
        // children: userRoutes, imported from another file.
        if (ts.isIdentifier(children) && out.imports[children.text]) route.lazy = out.imports[children.text];
      }
    }
    return true;
  };

  const constants = (name: string, n: ts.Expression) => {
    const value = unwrap(n);
    if (ts.isStringLiteralLike(value)) out.constants[name] = value.text;
    else if (ts.isTemplateExpression(value)) out.constants[name] = template(value)!;
    else if (ts.isObjectLiteralExpression(value)) {
      for (const p of value.properties) if (ts.isPropertyAssignment(p)) constants(name + '.' + p.name.getText(source).replace(/["']/g, ''), p.initializer);
    } else if (ts.isCallExpression(value) && value.arguments.length && ts.isObjectLiteralExpression(value.arguments[0])) constants(name, value.arguments[0]);
    else if (ts.isArrowFunction(value) && !ts.isBlock(value.body)) { const t = template(value.body); if (t !== undefined) out.constants[name] = t; }
  };
  const declare = (group: string, value: ts.Expression) => {
    const v = unwrap(value);
    if (ts.isObjectLiteralExpression(v)) for (const p of v.properties) {
      if (!p.name) continue;
      const key = p.name.getText(source).replace(/["']/g, '');
      const literal = ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer) ? p.initializer.text : undefined;
      // Keys such as 'comment:delete' are the permission itself; a map of role to list declares its items too.
      if (literal !== undefined) out.declared.push({ name: literal, group, line: line(p), code: code(p) });
      else if (ts.isPropertyAssignment(p) && ts.isArrayLiteralExpression(p.initializer)) for (const item of p.initializer.elements) { if (ts.isStringLiteralLike(item)) out.declared.push({ name: item.text, group, line: line(item), code: code(item) }); }
      else if (ts.isPropertyAssignment(p) && ts.isObjectLiteralExpression(p.initializer)) declare(group, p.initializer);
      else if (/polic|permission/i.test(group)) out.declared.push({ name: key, group, line: line(p), code: code(p) });
    } else if (ts.isArrayLiteralExpression(v)) for (const item of v.elements) if (ts.isStringLiteralLike(item)) out.declared.push({ name: item.text, group, line: line(item), code: code(item) });
  };

  /** The value a local const holds, looking outwards from where it is used. */
  const local = (at: ts.Node, name: string): ts.Expression | undefined => {
    for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
      if (!ts.isBlock(p) && !ts.isSourceFile(p)) continue;
      for (const s of p.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === name) return d.initializer;
      }
    }
  };
  /** A URL written across several constants and helpers: `${baseUrl}/x`, buildUrlWithParams(baseUrl, q). */
  const urlOf = (n: ts.Expression | undefined, depth = 0): string | undefined => {
    if (!n || depth > 5) return;
    n = unwrap(n);
    const env = n.getText(source).match(/^(?:import\.meta|process)\.env\.(\w+)/);
    if (env) return '${env.' + env[1] + '}';
    if (ts.isStringLiteralLike(n)) return n.text;
    const part = (x: ts.Expression) => urlOf(x, depth + 1) ?? '${' + (chain(x) ?? 'value') + '}';
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map(s => part(s.expression) + s.literal.text).join('');
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return part(n.left) + part(n.right);
    if (ts.isBinaryExpression(n) && /^(\?\?|\|\|)$/.test(n.operatorToken.getText(source))) return urlOf(n.left, depth + 1);
    if (ts.isConditionalExpression(n)) return urlOf(n.whenTrue, depth + 1);
    if (ts.isIdentifier(n)) { const value = local(n, n.text); if (value) return urlOf(value, depth + 1); }
    // A helper that adds a query keeps the URL in its first argument.
    if (ts.isCallExpression(n) && /(build|with|params|query)/i.test(chain(n.expression)?.split('.').pop() ?? '') && n.arguments[0]) return urlOf(n.arguments[0], depth + 1);
    if (ts.isCallExpression(n)) {
      const name = chain(n.expression);
      if (name && /^(encodeURIComponent|encodeURI|String)$/.test(name) && n.arguments[0]) return urlOf(n.arguments[0], depth + 1);
      // A function of this file that only returns a URL: getTaskUrl(id).
      const fn = name && !name.includes('.') ? local(n, name) : undefined;
      if (fn && ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return urlOf(fn.body, depth + 1);
      // PATHS.tasks(id) from another file, filled in once all files are read.
      if (name && out.imports[name.split('.')[0]] && /(url|path|route|endpoint)/i.test(name)) return '${call:' + name + '}';
    }
    return template(n);
  };
  /** The function that makes the call, which is usually the name of the API: getInvoices. */
  const owner = (n: ts.Node): string | undefined => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText(source);
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && (ts.isVariableDeclaration(p.parent) || ts.isPropertyAssignment(p.parent))) {
        const name = p.parent.name.getText(source);
        if (!/^(queryFn|mutationFn|fn|handler)$/.test(name)) return name;
      }
    }
  };
  const VERB = /^(get|post|put|patch|delete|head)$/i;
  /** What a function of this file can return, for a URL or a method chosen by a switch or a condition. */
  const returned = (n: ts.Expression | undefined, depth = 0): ts.Expression[] => {
    if (!n || depth > 5) return [];
    n = unwrap(n);
    if (ts.isIdentifier(n)) { const value = local(n, n.text); return value ? returned(value, depth + 1) : [n]; }
    if (ts.isConditionalExpression(n)) return [...returned(n.whenTrue, depth + 1), ...returned(n.whenFalse, depth + 1)];
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return [n];
    const fn = local(n, n.expression.text);
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return [n];
    if (!ts.isBlock(fn.body)) return returned(fn.body, depth + 1);
    const found: ts.Expression[] = [];
    const scan = (x: ts.Node) => { if (ts.isReturnStatement(x) && x.expression) found.push(...returned(x.expression, depth + 1)); else if (!ts.isFunctionLike(x)) ts.forEachChild(x, scan); };
    scan(fn.body);
    return found;
  };

  const http = (n: ts.CallExpression) => {
    let callee = unwrap(n.expression);
    let verb = '', url: ts.Expression | undefined = n.arguments[0];
    const options = (o: ts.Expression | undefined) => o && ts.isObjectLiteralExpression(o) ? { url: prop(o, 'url'), method: template(prop(o, 'method')) } : undefined;
    if (ts.isIdentifier(callee) && /^(fetch|\$fetch|ofetch|useFetch|ky)$/.test(callee.text)) verb = options(n.arguments[1])?.method ?? 'GET';
    else if (ts.isIdentifier(callee) && CLIENT.test(callee.text)) { const o = options(n.arguments[0]) ?? options(n.arguments[1]); url = options(n.arguments[0])?.url ?? url; verb = o?.method ?? ''; }
    else if (ts.isPropertyAccessExpression(callee)) {
      const owner = chain(callee.expression) ?? (ts.isCallExpression(callee.expression) ? chain(callee.expression.expression) : '') ?? '';
      const method = callee.name.text;
      if (!CLIENT.test(owner)) return;
      if (/^(get|post|put|patch|delete|head)$/.test(method)) verb = method;
      else if (method === 'request') { const o = options(n.arguments[0]); url = o?.url; verb = o?.method ?? ''; }
      else return;
    } else if (!ts.isIdentifier(callee)) return;
    // A project's own helper: createApiRequest(url, 'get', body) or apiRequest({ url, method }).
    if (!verb) {
      if (!ts.isIdentifier(callee) || !/(request|fetch|api|http|ajax)/i.test(callee.text)) return;
      const o = options(n.arguments[0]);
      if (o?.url && o.method && VERB.test(o.method)) { url = o.url; verb = o.method; }
      else {
        const verbs = n.arguments.map(a => returned(a).flatMap(x => ts.isStringLiteralLike(x) && VERB.test(x.text) ? [x.text.toUpperCase()] : []));
        const at = verbs.findIndex(v => v.length);
        if (at < 0) return;
        // Two possible methods cannot be matched to their URLs from here.
        verb = new Set(verbs[at]).size > 1 ? 'ANY' : verbs[at][0];
        url = n.arguments[at === 0 ? 1 : 0];
      }
    }
    for (const one of returned(url)) {
      const value = urlOf(one);
      if (value && (value.includes('/') || value.startsWith('${'))) out.calls.push({ verb: verb.toUpperCase(), url: value, line: line(n), code: code(n), name: owner(n) });
    }
  };

  /** URL builders other files can call, alone or inside an object: PATHS.tasks(id). */
  const builders = () => {
    const add = (key: string, node: ts.Expression, depth = 0): void => {
      let value = unwrap(node);
      if (ts.isIdentifier(value) && depth < 3) { const held = local(value, value.text); if (held) return add(key, held, depth + 1); }
      if (ts.isObjectLiteralExpression(value)) {
        for (const p of value.properties) if (ts.isPropertyAssignment(p) && depth < 3) add(key + '.' + p.name.getText(source), p.initializer, depth + 1);
        return;
      }
      if (!ts.isArrowFunction(value) || ts.isBlock(value.body)) return;
      const url = urlOf(value.body);
      if (url && /^(\$\{[^}]*\})?\//.test(url)) out.constants['call:' + key] = url;
    };
    for (const s of source.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) add(d.name.text, d.initializer);
  };

  const visit = (n: ts.Node, parent: number) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const spec = n.moduleSpecifier.text, clause = n.importClause;
      if (clause?.name) out.imports[clause.name.text] = spec;
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const e of clause.namedBindings.elements) out.imports[e.name.text] = spec;
    } else if (ts.isExportAssignment(n) || (ts.canHaveModifiers(n) && ts.getModifiers(n)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword))) out.exportsDefault = true;
    if (ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression) && n.expression.text === 'use server') out.server = true;

    if (ts.isFunctionDeclaration(n) && n.name && /^(GET|POST|PUT|PATCH|DELETE)$/.test(n.name.text)) out.handlers.push({ verb: n.name.text, line: line(n), code: code(n) });

    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const name = n.name.text;
      if (n.parent.parent.parent === source) {
        constants(name, n.initializer);
        const spec = lazyOf(n.initializer);
        if (spec) out.imports[name] = spec;
        if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(name)) out.handlers.push({ verb: name, line: line(n), code: code(n) });
      }
      if (DECLARES.test(name) && /^[A-Z_]+$|^[A-Z]|[Mm]ap$|Config$/.test(name)) declare(name, n.initializer);
      // export const getUsers = withAuth(Page)
      const init = unwrap(n.initializer);
      if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && /^with[A-Z]/.test(init.expression.text) && isGuard(init.expression.text, custom)) out.wrappers.push(guardFrom(init.expression.text, init, init.arguments.flatMap(a => values(a))));
    } else if (ts.isExportAssignment(n)) {
      const e = unwrap(n.expression);
      if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && isGuard(e.expression.text, custom)) out.wrappers.push(guardFrom(e.expression.text, e, e.arguments.flatMap(a => values(a))));
    } else if (ts.isEnumDeclaration(n)) {
      for (const m of n.members) {
        const value = m.initializer && ts.isStringLiteral(m.initializer) ? m.initializer.text : m.name.getText(source);
        out.constants[n.name.text + '.' + m.name.getText(source)] = value;
        if (DECLARES.test(n.name.text)) out.declared.push({ name: value, group: n.name.text, line: line(m), code: code(m) });
      }
    } else if (ts.isTypeAliasDeclaration(n) && DECLARES.test(n.name.text) && ts.isUnionTypeNode(n.type)) {
      for (const t of n.type.types) if (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)) out.declared.push({ name: t.literal.text, group: n.name.text, line: line(t), code: code(t) });
    }

    if (ts.isObjectLiteralExpression(n) && routeObject(n, parent)) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const open = ts.isJsxElement(n) ? n.openingElement : n;
      if (tagOf(open) === 'Route' || /^(Private|Protected|Public|Guest)Route$/.test(tagOf(open)) && attribute(open, /^path$/).length) {
        const path = attribute(open, /^path$/)[0];
        const route: TsRoute = { path: path ? template(attrValue(path)) ?? '' : '', parent, guards: [], line: line(open), code: code(open) };
        const own = jsxGuard(open);
        if (own) route.guards.push(own);
        const index = out.routes.push(route) - 1;
        for (const a of attribute(open, /^(element|component|render|Component)$/)) element(attrValue(a), route);
        const component = attribute(open, /^(component|Component)$/)[0];
        if (component) route.component = chain(attrValue(component)!) ?? route.component;
        if (ts.isJsxElement(n)) for (const c of n.children) visit(c, index);
        return;
      }
      const guard = jsxGuard(open);
      if (guard) {
        const inside = ts.isJsxElement(n) ? n.children.map(c => ts.isJsxElement(c) ? tagOf(c.openingElement) : ts.isJsxSelfClosingElement(c) ? tagOf(c) : '').find(x => /^[A-Z]/.test(x)) : undefined;
        out.guards.push({ ...guard, root: isRoot(n), wraps: passesChildren(n), context: inside ?? contextOf(n) });
      }
      else if (out.imports[tagOf(open).split('.')[0]]) { const spec = out.imports[tagOf(open).split('.')[0]]; if (/^[.@~]/.test(spec) && !out.renders.includes(spec)) out.renders.push(spec); }
    }
    if (ts.isCallExpression(n)) {
      http(n);
      const name = chain(n.expression)?.split('.').pop() ?? '';
      if (CHECK.test(name)) {
        let perms = n.arguments.flatMap(a => ts.isObjectLiteralExpression(a) ? a.properties.flatMap(p => ts.isPropertyAssignment(p) && PROPS.test(p.name.getText(source)) ? values(p.initializer) : []) : values(a));
        if (/^(can|cannot)$/i.test(name) && perms.length === 2) perms = [perms[0] + ':' + perms[1]];
        if (perms.length) out.checks.push({ name, perms, line: line(n), code: code(n), context: contextOf(n) });
      }
      if (/^(redirect|useAuth\w*|getServerSession|auth|requireAuth|requireUser|getCurrentUser)$/.test(name)) out.guards.push({ name, perms: [], public: false, line: line(n), code: code(n), hook: true });
    } else if (ts.isBinaryExpression(n) && /^[!=]==?$/.test(n.operatorToken.getText(source))) {
      // user.role === ROLES.ADMIN
      for (const [a, b] of [[n.left, n.right], [n.right, n.left]]) {
        if (!/(^|\.)(role|userRole|permission)$/i.test(chain(a) ?? '')) continue;
        const perms = values(b);
        if (perms.length) out.checks.push({ name: 'compare', perms, line: line(n), code: code(n) });
      }
    } else if (ts.isCallExpression(n) === false && ts.isPropertyAccessExpression(n) && n.name.text === 'includes' && ts.isCallExpression(n.parent) && /(roles|permissions|authorities|scopes)$/i.test(chain(n.expression) ?? '')) {
      const perms = n.parent.arguments.flatMap(a => values(a));
      if (perms.length) out.checks.push({ name: 'includes', perms, line: line(n), code: code(n), context: contextOf(n) });
    }
    ts.forEachChild(n, c => visit(c, parent));
  };

  function passesChildren(n: ts.Node): boolean {
    return (ts.isIdentifier(n) && n.text === 'children') || ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && tagOf(n) === 'Outlet') || !!ts.forEachChild(n, c => passesChildren(c) || undefined);
  }

  /** True when the guard wraps the whole component: it is what the component returns, directly or inside one layout. */
  function isRoot(n: ts.Node): boolean {
    let p: ts.Node = n.parent, layers = 0;
    while (p && (ts.isParenthesizedExpression(p) || ts.isJsxElement(p) || ts.isJsxFragment(p))) {
      if (ts.isJsxElement(p) && ++layers > 1) return false;
      if (ts.isJsxElement(p) && p.children.filter(c => !ts.isJsxText(c) || c.text.trim()).length > 1) return false;
      p = p.parent;
    }
    return !!p && (ts.isReturnStatement(p) || ts.isArrowFunction(p));
  }

  visit(source, -1);
  builders();
  if (Object.values(out.imports).some(s => s === '@react-router/dev/routes' || s === '@remix-run/route-config')) routeConfig();
  return out;
}
