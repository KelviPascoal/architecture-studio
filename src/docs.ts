// What each endpoint receives and answers, read from the code. Only files tied to a route or a call are opened.
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import type { Access, Call, Doc, DocParam, Field, Route } from './types';
import type { Input } from './access';

const DEPTH = 3, WIDE = 60;
type Env = Map<string, Field>;
interface Book { file: string; source: ts.SourceFile; decls: Map<string, ts.Node>; imports: Map<string, { spec: string; name: string }>; again: string[]; }

const lineOf = (b: Book, n: ts.Node) => b.source.getLineAndCharacterOfPosition(n.getStart(b.source)).line + 1;
const unwrap = (n: ts.Expression): ts.Expression => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) ? unwrap(n.expression) : n;
const chain = (n: ts.Node): string => ts.isIdentifier(n) ? n.text
  : ts.isPropertyAccessExpression(n) ? (n.expression.kind === ts.SyntaxKind.ThisKeyword ? n.name.text : chain(n.expression) + '.' + n.name.text)
  : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) ? chain(n.expression) + '.' + n.argumentExpression.text
  : ts.isCallExpression(n) || ts.isNewExpression(n) ? chain(n.expression) : '';
const text = (n: ts.Node | undefined) => n && ts.isStringLiteralLike(n) ? n.text : undefined;
const keyOf = (n: ts.PropertyName) => ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) ? n.text : n.getText();
const prop = (o: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined => {
  for (const p of o.properties) if (p.name && keyOf(p.name) === name) return ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
};
const find = (root: ts.Node, visit: (n: ts.Node) => void) => { const walk = (n: ts.Node) => { visit(n); ts.forEachChild(n, walk); }; walk(root); };
const merge = (into: DocParam[], add: DocParam) => {
  const same = into.find(p => p.in === add.in && p.name.toLowerCase() === add.name.toLowerCase());
  if (!same) into.push(add);
  else { if (same.type === 'string' || !same.type) same.type = add.type || same.type; same.required ||= add.required; same.fields ||= add.fields; }
};

class Reader {
  private books = new Map<string, Book | undefined>();
  constructor(private resolve: Input['resolve']) {}

  book(file: string): Book | undefined {
    if (this.books.has(file)) return this.books.get(file);
    let book: Book | undefined;
    try {
      if (/\.[cm]?[jt]sx?$/.test(file) && fs.statSync(file).size < 600_000) {
        const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : /js$/.test(file) ? ts.ScriptKind.JS : undefined);
        book = { file, source, decls: new Map(), imports: new Map(), again: [] };
        for (const s of source.statements) {
          if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
            const spec = s.moduleSpecifier.text, c = s.importClause;
            if (c?.name) book.imports.set(c.name.text, { spec, name: 'default' });
            if (c?.namedBindings) {
              if (ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) book.imports.set(e.name.text, { spec, name: (e.propertyName ?? e.name).text });
              else book.imports.set(c.namedBindings.name.text, { spec, name: '*' });
            }
          }
          if (ts.isExportDeclaration(s) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)) {
            if (s.exportClause && ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) book.imports.set(e.name.text, { spec: s.moduleSpecifier.text, name: (e.propertyName ?? e.name).text });
            else book.again.push(s.moduleSpecifier.text);
          }
          if ((ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s) || ts.isFunctionDeclaration(s)) && s.name) book.decls.set(s.name.text, s);
          if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) book.decls.set(d.name.text, d);
          if (ts.isExportAssignment(s)) book.decls.set('default', s.expression);
        }
        for (const s of source.statements) if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s)) && s.name && ts.getModifiers(s)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) book.decls.set('default', s);
      }
    } catch { /* unreadable file */ }
    this.books.set(file, book);
    return book;
  }

  /** The declaration a name stands for, following imports and re-exports. */
  declared(b: Book, name: string, seen = new Set<string>()): { node: ts.Node; book: Book } | undefined {
    const key = b.file + '#' + name;
    if (seen.has(key)) return;
    seen.add(key);
    const own = b.decls.get(name);
    if (own) return ts.isIdentifier(own) && own.text !== name ? this.declared(b, own.text, seen) : { node: own, book: b };
    const from = b.imports.get(name);
    const specs = from ? [from.spec] : b.again;
    for (const spec of specs) {
      const file = this.resolve(b.file, spec), next = file ? this.book(file) : undefined;
      const hit = next && this.declared(next, from ? from.name : name, seen);
      if (hit) return hit;
    }
  }

  // ---------------------------------------------------------------- shapes

  type(b: Book, node: ts.TypeNode | undefined, env: Env = new Map(), depth = 0, seen = new Set<string>()): Field | undefined {
    if (!node) return;
    const plain = (): Field => ({ name: '', type: node.getText(b.source).replace(/\s+/g, ' ').slice(0, 120) });
    if (ts.isParenthesizedTypeNode(node)) return this.type(b, node.type, env, depth, seen);
    if (ts.isArrayTypeNode(node)) { const item = this.type(b, node.elementType, env, depth, seen); return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
    if (ts.isTypeLiteralNode(node)) return { name: '', type: 'object', fields: this.members(b, node.members, env, depth, seen) };
    if (ts.isIntersectionTypeNode(node)) {
      const parts = node.types.map(t => this.type(b, t, env, depth, seen));
      return { name: '', type: parts.map(p => p?.type).filter(Boolean).join(' & '), fields: parts.flatMap(p => p?.fields ?? []) };
    }
    if (ts.isUnionTypeNode(node)) {
      const real = node.types.filter(t => t.kind !== ts.SyntaxKind.UndefinedKeyword && !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword));
      if (real.length === 1) return this.type(b, real[0], env, depth, seen);
      // A | B of objects: each shape it can take.
      if (real.every(ts.isTypeReferenceNode) && real.length <= 6 && depth < DEPTH) {
        const options = real.map(t => this.type(b, t, env, depth + 1, seen));
        if (options.some(o => o?.fields?.length)) return { name: '', type: plain().type, fields: options.map((o, i) => ({ name: real[i].getText(b.source), type: 'one of these shapes', fields: o?.fields })) };
      }
      return plain();
    }
    if (!ts.isTypeReferenceNode(node)) return plain();
    const name = node.typeName.getText(b.source), args = node.typeArguments;
    const arg = (i = 0) => this.type(b, args?.[i], env, depth, seen);
    if (env.has(name)) return env.get(name);
    if (/^(Promise|Observable|Readonly|NonNullable|AxiosResponse)$/.test(name)) return arg();
    if (/^(Array|ReadonlyArray)$/.test(name)) { const item = arg(); return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
    if (/^(Partial|Required)$/.test(name)) { const inner = arg(); return inner && { ...inner, type: name + '<' + inner.type + '>', fields: inner.fields?.map(f => ({ ...f, required: name === 'Required' })) }; }
    if (/^(Pick|Omit)$/.test(name) && args?.[1]) {
      const inner = arg(), keys = new Set([...args[1].getText(b.source).matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]));
      return inner && { ...inner, type: node.getText(b.source).slice(0, 80), fields: inner.fields?.filter(f => keys.has(f.name) === (name === 'Pick')) };
    }
    if (name === 'z.infer' || name === 'zod.infer' || name === 'z.input') {
      const query = args?.[0];
      if (query && ts.isTypeQueryNode(query)) { const hit = this.declared(b, query.exprName.getText(b.source)); if (hit && ts.isVariableDeclaration(hit.node) && hit.node.initializer) return this.schema(hit.book, hit.node.initializer); }
    }
    const generics = (args ?? []).map((_, i) => arg(i));
    const label = name + (generics.length ? '<' + generics.map(g => g?.type ?? 'unknown').join(', ') + '>' : '');
    const hit = this.declared(b, name);
    // A generic wrapper that cannot be opened still shows what it carries.
    if (!hit) return { name: '', type: label, fields: generics.length === 1 ? generics[0]?.fields : undefined };
    const id = hit.book.file + '#' + label;
    if (depth >= DEPTH || seen.has(id)) return { name: '', type: label };
    const next = new Set([...seen, id]);
    const decl = hit.node;
    const params: Env = new Map();
    if (ts.isInterfaceDeclaration(decl) || ts.isTypeAliasDeclaration(decl) || ts.isClassDeclaration(decl))
      decl.typeParameters?.forEach((p, i) => { const given = generics[i] ?? this.type(hit.book, p.default, new Map(), depth, next); if (given) params.set(p.name.text, given); });
    if (ts.isEnumDeclaration(decl)) return { name: '', type: decl.members.map(m => text(m.initializer) ?? keyOf(m.name)).slice(0, 12).join(' | ') };
    if (ts.isTypeAliasDeclaration(decl)) { const value = this.type(hit.book, decl.type, params, depth, next); return value && { ...value, type: value.type === 'object' || value.type.length > 60 ? label : value.type }; }
    if (ts.isInterfaceDeclaration(decl) || ts.isClassDeclaration(decl)) {
      const inherited = (decl.heritageClauses ?? []).filter(h => h.token === ts.SyntaxKind.ExtendsKeyword).flatMap(h => h.types).flatMap(t =>
        this.type(hit.book, ts.factory.createTypeReferenceNode(t.expression.getText(hit.book.source)), params, depth, next)?.fields ?? []);
      const own = this.members(hit.book, decl.members as ts.NodeArray<ts.Node>, params, depth + 1, next);
      return { name: '', type: label, fields: [...inherited.filter(f => !own.some(o => o.name === f.name)), ...own].slice(0, WIDE) };
    }
    return { name: '', type: label };
  }

  private members(b: Book, members: ts.NodeArray<ts.Node>, env: Env, depth: number, seen: Set<string>): Field[] {
    return members.filter((m): m is ts.PropertySignature | ts.PropertyDeclaration => ts.isPropertySignature(m) || ts.isPropertyDeclaration(m)).slice(0, WIDE).flatMap(m => {
      if (ts.getModifiers(m)?.some(x => x.kind === ts.SyntaxKind.StaticKeyword || x.kind === ts.SyntaxKind.PrivateKeyword)) return [];
      const marks = (ts.canHaveDecorators(m) ? ts.getDecorators(m) ?? [] : []).map(d => chain(d.expression));
      if (marks.includes('Exclude')) return [];
      const inner = m.type ? this.type(b, m.type, env, depth, seen) : undefined;
      return [{ name: keyOf(m.name), type: inner?.type ?? 'unknown', fields: inner?.fields, required: !m.questionToken && !marks.includes('IsOptional') }];
    });
  }

  /** zod and Joi schemas, and the JSON schema Fastify takes. */
  schema(b: Book, node: ts.Expression, depth = 0): Field | undefined {
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      const hit = this.declared(b, node.text);
      return hit && ts.isVariableDeclaration(hit.node) && hit.node.initializer && depth <= DEPTH ? this.schema(hit.book, hit.node.initializer, depth + 1) : undefined;
    }
    if (ts.isObjectLiteralExpression(node)) {
      const properties = prop(node, 'properties'), type = text(prop(node, 'type'));
      if (type === 'array') { const items = prop(node, 'items'), item = items && this.schema(b, items, depth + 1); return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
      if (!properties || !ts.isObjectLiteralExpression(properties)) return type ? { name: '', type } : undefined;
      const list = prop(node, 'required'), needed = list && ts.isArrayLiteralExpression(list) ? list.elements.map(text) : [];
      return { name: '', type: 'object', fields: properties.properties.filter(ts.isPropertyAssignment).slice(0, WIDE).map(p => {
        const inner = depth < DEPTH ? this.schema(b, p.initializer, depth + 1) : undefined;
        return { name: keyOf(p.name), type: inner?.type ?? 'unknown', fields: inner?.fields, required: needed.includes(keyOf(p.name)) };
      }) };
    }
    if (!ts.isCallExpression(node)) return;
    // Walk z.string().min(1).optional() from the outside in.
    const methods: string[] = [];
    let call: ts.Expression = node, base: ts.CallExpression | undefined;
    while (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)) {
      const owner: ts.Expression = call.expression.expression;
      methods.push(call.expression.name.text);
      if (ts.isIdentifier(owner) && /^(z|zod|Joi|joi|yup|y)$/.test(owner.text)) { base = call; break; }
      call = owner;
    }
    if (!base) return;
    const kind = methods[methods.length - 1], first = base.arguments[0];
    let out: Field = { name: '', type: kind };
    if (kind === 'object' && first && ts.isObjectLiteralExpression(first)) {
      const joi = /^[Jj]oi$|^y/.test((base.expression as ts.PropertyAccessExpression).expression.getText(b.source));
      out = { name: '', type: 'object', fields: first.properties.filter(ts.isPropertyAssignment).slice(0, WIDE).map(p => {
        const inner = depth < DEPTH ? this.schema(b, p.initializer, depth + 1) : undefined;
        const said = p.initializer.getText(b.source);
        return { name: keyOf(p.name), type: inner?.type ?? 'unknown', fields: inner?.fields, required: joi ? /\.required\(/.test(said) : !/\.(optional|nullish|default)\(/.test(said) };
      }) };
    } else if (kind === 'array' && first) { const item = this.schema(b, first, depth + 1); out = { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
    else if (kind === 'enum' && first && ts.isArrayLiteralExpression(first)) out = { name: '', type: first.elements.map(text).join(' | ') };
    return out;
  }

  /** What an expression holds: a typed parameter or variable, or an object written in place. */
  value(b: Book, node: ts.Expression | undefined, depth = 0): Field | undefined {
    if (!node || depth > 4) return;
    if (ts.isAsExpression(node)) return this.type(b, node.type);
    node = unwrap(node);
    if (ts.isStringLiteralLike(node)) return { name: '', type: 'string' };
    if (ts.isNumericLiteral(node)) return { name: '', type: 'number' };
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return { name: '', type: 'boolean' };
    if (ts.isArrayLiteralExpression(node)) { const item = this.value(b, node.elements[0] as ts.Expression | undefined, depth + 1); return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
    if (ts.isObjectLiteralExpression(node)) {
      return { name: '', type: 'object', fields: node.properties.slice(0, WIDE).flatMap(p => {
        if (ts.isSpreadAssignment(p)) return this.value(b, p.expression, depth + 1)?.fields ?? [];
        if (!p.name) return [];
        const held = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
        const inner = held && this.value(b, held, depth + 1);
        return [{ name: keyOf(p.name), type: inner?.type ?? 'unknown', fields: inner?.fields }];
      }) };
    }
    if (ts.isCallExpression(node) && chain(node.expression) === 'JSON.stringify') return this.value(b, node.arguments[0], depth + 1);
    if (ts.isNewExpression(node) && chain(node.expression) === 'FormData') return { name: '', type: 'FormData' };
    if (ts.isPropertyAccessExpression(node)) {
      const owner = this.value(b, node.expression, depth + 1), name = node.name.text;
      return owner?.fields?.find(f => f.name === name);
    }
    if (!ts.isIdentifier(node)) return;
    const name = node.text;
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
      if (ts.isFunctionLike(p)) for (const param of p.parameters) {
        if (ts.isIdentifier(param.name) && param.name.text === name) return this.type(b, param.type);
        if (ts.isObjectBindingPattern(param.name)) {
          const element = param.name.elements.find(e => ts.isIdentifier(e.name) && e.name.text === name);
          if (!element) continue;
          const whole = this.type(b, param.type), key = (element.propertyName ?? element.name).getText(b.source);
          return element.dotDotDotToken ? whole : whole?.fields?.find(f => f.name === key);
        }
      }
      if (ts.isBlock(p) || ts.isSourceFile(p)) for (const s of p.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) {
        const made = d.initializer && this.value(b, d.initializer, depth + 1);
        // const params = {}; if (search) params.search = search
        if (made?.type === 'object' && !made.fields?.length) {
          const added = new Map<string, Field>();
          find(p, n => { if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && chain(n.left.expression) === name) added.set(n.left.name.text, { name: n.left.name.text, type: this.value(b, n.right, depth + 1)?.type ?? 'unknown' }); });
          if (added.size) return { ...made, fields: [...added.values()] };
        }
        if (d.type) return this.type(b, d.type);
        // const form = new FormData(); form.append('file', file)
        if (made?.type === 'FormData') { const fields: Field[] = []; find(p, n => { if (ts.isCallExpression(n) && chain(n.expression) === name + '.append' && text(n.arguments[0])) fields.push({ name: text(n.arguments[0])!, type: 'form field' }); }); return { ...made, fields }; }
        return made;
      }
    }
    const hit = this.declared(b, name);
    return hit && hit.book !== b && ts.isVariableDeclaration(hit.node) && hit.node.initializer ? this.value(hit.book, hit.node.initializer, depth + 1) : undefined;
  }

  // ---------------------------------------------------------------- calls made by a client

  call(b: Book, c: Call): Doc | undefined {
    let node: ts.CallExpression | undefined;
    find(b.source, n => { if (!node && ts.isCallExpression(n) && lineOf(b, n) === c.line && n.arguments.length) node = n; });
    if (!node) return;
    const doc: Doc = { params: [], returns: [], statuses: [] };
    for (const m of c.url.matchAll(/\{(\w+)\}/g)) merge(doc.params, { name: m[1], in: 'path', type: 'string', required: true });
    let fn: ts.SignatureDeclaration | undefined;
    for (let p: ts.Node | undefined = node.parent; p && !fn; p = p.parent) if (ts.isFunctionLike(p)) fn = p as ts.SignatureDeclaration;
    doc.response = node.typeArguments?.[0] ? this.type(b, node.typeArguments[0]) : this.type(b, fn?.type);
    for (const p of doc.params) { const typed = fn && this.param(b, fn, p.name); if (typed) p.type = typed.type; }

    const callee = unwrap(node.expression), args = [...node.arguments];
    const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    const object = (a: ts.Expression | undefined, depth = 0): { o: ts.ObjectLiteralExpression; book: Book } | undefined => {
      if (!a || depth > 3) return;
      a = unwrap(a);
      if (ts.isObjectLiteralExpression(a)) return { o: a, book: b };
      if (!ts.isIdentifier(a)) return;
      const hit = this.declared(b, a.text);
      const held = hit && ts.isVariableDeclaration(hit.node) ? hit.node.initializer : undefined;
      return held && ts.isObjectLiteralExpression(unwrap(held)) ? { o: unwrap(held) as ts.ObjectLiteralExpression, book: hit!.book } : undefined;
    };
    let body: ts.Expression | undefined, config: ts.Expression | undefined;
    const writes = /^(POST|PUT|PATCH|ANY)$/.test(c.verb);
    const verbAt = args.findIndex((a, i) => i > 0 && (/^['"](get|post|put|patch|delete)['"]$/i.test(a.getText(b.source)) || /method|verb/i.test(chain(a))));
    const whole = object(args[0]);
    if (whole && prop(whole.o, 'url')) config = args[0];
    else if (verbAt >= 0) { body = args[verbAt === 0 ? 1 : verbAt + 1]; config = args[verbAt + 2]; }
    else if (/^(post|put|patch)$/.test(method)) { body = args[1]; config = args[2]; }
    else config = args[1];
    const options = object(config);
    if (options) {
      const data = prop(options.o, 'data') ?? prop(options.o, 'json') ?? prop(options.o, 'body');
      if (data) body = data;
      const query = prop(options.o, 'params') ?? prop(options.o, 'searchParams') ?? prop(options.o, 'query');
      if (query) this.spread(options.book, query, 'query', doc);
      const headers = object(prop(options.o, 'headers'));
      if (headers) for (const h of headers.o.properties) {
        if (!h.name) continue;
        let name: string | undefined = ts.isComputedPropertyName(h.name) ? undefined : keyOf(h.name);
        if (ts.isComputedPropertyName(h.name)) { const hit = this.declared(options.book, chain(h.name.expression)); name = hit && ts.isVariableDeclaration(hit.node) ? text(hit.node.initializer) : undefined; name ??= chain(h.name.expression); }
        if (name) merge(doc.params, { name, in: 'header', type: (ts.isPropertyAssignment(h) ? text(h.initializer) : undefined) ?? 'string' });
      }
    }
    if (body && writes) {
      const raw = unwrap(body);
      if (!(ts.isIdentifier(raw) && /^(undefined|NO_REQUEST_BODY|NO_BODY)$/i.test(raw.text)) && raw.kind !== ts.SyntaxKind.NullKeyword) doc.body = this.value(b, body) ?? { name: '', type: chain(raw) || 'unknown' };
    }
    // Query added by a helper, such as buildUrlWithParams(url, { page }).
    find(fn ?? node, n => {
      if (ts.isCallExpression(n) && /(build|with).*(param|query)|(param|query).*(url)|stringify/i.test(chain(n.expression).split('.').pop() ?? '') && n.arguments.length) {
        const q = chain(n.expression).endsWith('stringify') ? (/^(qs|queryString)/.test(chain(n.expression)) ? n.arguments[0] : undefined) : n.arguments[1];
        if (q) this.spread(b, q, 'query', doc);
      }
      if (ts.isCallExpression(n) && /(params|searchParams|query)\.(append|set)$/i.test(chain(n.expression)) && text(n.arguments[0])) merge(doc.params, { name: text(n.arguments[0])!, in: 'query', type: 'string' });
      if (ts.isTemplateExpression(n)) for (const m of n.getText(b.source).matchAll(/[?&]([\w.-]+)=/g)) merge(doc.params, { name: m[1], in: 'query', type: 'string' });
    });
    if (options) {
      const credentials = prop(options.o, 'withCredentials')?.kind === ts.SyntaxKind.TrueKeyword || text(prop(options.o, 'credentials')) === 'include';
      if (credentials) merge(doc.params, { name: '(session cookies)', in: 'cookie', type: 'sent by the browser' });
      const format = text(prop(options.o, 'responseType'));
      if (format === 'blob' || format === 'arraybuffer' || format === 'stream') doc.response ??= { name: '', type: 'file (' + format + ')' };
    }
    // What the caller reads from the answer besides its body.
    if (fn) find(fn, n => {
      const read = ts.isElementAccessExpression(n) && /(^|\.)headers$/.test(chain(n.expression)) ? text(n.argumentExpression)
        : ts.isCallExpression(n) && /(res|response|result)\w*\.headers\.get$/i.test(chain(n.expression)) ? text(n.arguments[0])
        : ts.isPropertyAccessExpression(n) && /^(res|response|result)\w*\.headers$/i.test(chain(n.expression)) && n.name.text !== 'get' ? n.name.text : undefined;
      if (read) merge(doc.returns, { name: read, in: 'header', type: 'read by the client' });
    });
    if (doc.body) merge(doc.params, { name: 'Content-Type', in: 'header', type: doc.body.type === 'FormData' ? 'multipart/form-data' : 'application/json' });
    return doc;
  }

  private param(b: Book, fn: ts.SignatureDeclaration, name: string): Field | undefined {
    for (const p of fn.parameters) {
      if (ts.isIdentifier(p.name) && p.name.text === name) return this.type(b, p.type);
      const field = this.type(b, p.type)?.fields?.find(f => f.name === name);
      if (field) return field;
    }
  }

  private spread(b: Book, node: ts.Expression, place: 'query' | 'header', doc: Doc) {
    const shape = this.value(b, node);
    for (const f of shape?.fields ?? []) merge(doc.params, { ...f, in: place });
    if (!shape?.fields?.length && shape) merge(doc.params, { name: chain(unwrap(node)) || '…', in: place, type: shape.type });
  }

  /** Headers, cookies and redirects a function reads or writes on the wire. */
  private wire(b: Book, fn: ts.Node, doc: Doc, req: string, res: string) {
    const back = (name: string, place: DocParam['in'] = 'header', type = 'string') => merge(doc.returns, { name, in: place, type });
    find(fn, n => {
      if (!ts.isCallExpression(n)) return;
      const c = chain(n.expression), key = text(n.arguments[0]), status = n.arguments[1]?.getText(b.source);
      if (key && (c === `${req}.cookies.get` || c === 'ctx.cookies.get' || c === 'cookies.get' || c === 'cookieStore.get')) merge(doc.params, { name: key, in: 'cookie', type: 'string' });
      if (key && (new RegExp(`^(${res}|reply|response)(\\.status)?\\.(setHeader|set|header|append)$`).test(c) || (/\.headers\.(set|append)$/.test(c) && !c.startsWith(req + '.')) || c === 'ctx.set' || c === 'ctx.response.set')) back(key, 'header', text(n.arguments[1]) ?? 'string');
      if (key && (new RegExp(`^(${res}|reply|response)(\\.status)?\\.(cookie|setCookie|clearCookie)$`).test(c) || /(^|\.)cookies\.set$/.test(c))) back(key, 'cookie', /clearCookie$/.test(c) ? 'removed' : 'Set-Cookie');
      if (new RegExp(`^(${res}|reply|ctx|NextResponse|Response)\\.redirect$`).test(c)) { back('Location', 'header', key ?? 'address'); doc.statuses.push(c.includes('Response.') ? status ?? '307' : '302'); }
      if (new RegExp(`^${res}\\.(download|sendFile|attachment)$`).test(c)) back('Content-Disposition', 'header', 'file');
      if (key && (c === `${res}.type` || c === `${res}.contentType` || c === 'reply.type')) back('Content-Type', 'header', key);
    });
  }

  // ---------------------------------------------------------------- routes of a Node server

  route(b: Book, e: Route): Doc | undefined {
    const doc: Doc = { params: [], returns: [], statuses: [] };
    for (const m of e.route.matchAll(/\{(\w+)\}/g)) merge(doc.params, { name: m[1], in: 'path', type: 'string', required: true });
    let method: ts.MethodDeclaration | undefined, registration: ts.CallExpression | undefined, exported: ts.FunctionLikeDeclaration | undefined;
    find(b.source, n => {
      if (!method && ts.isMethodDeclaration(n) && lineOf(b, n) === e.line && ts.getDecorators(n)?.length) method = n;
      if (!registration && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(get|post|put|patch|delete|del|all|route)$/.test(n.expression.name.text) && n.arguments.length && lineOf(b, n) <= e.line && b.source.getLineAndCharacterOfPosition(n.end).line + 1 >= e.line && lineOf(b, n) === e.line) registration = n;
      const name = ts.isFunctionDeclaration(n) ? n.name?.text : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) ? n.name.text : '';
      if (name === e.verb && lineOf(b, n) <= e.line) exported = ts.isFunctionDeclaration(n) ? n : (n as ts.VariableDeclaration).initializer as ts.ArrowFunction | undefined;
    });
    if (method) this.nest(b, method, e, doc);
    else if (registration) this.express(b, registration, doc);
    else if (exported && ts.isFunctionLike(exported)) this.handler(b, exported, doc);
    else if (b.decls.get('default')) { const fn = this.fn(b, b.decls.get('default') as ts.Expression); if (fn) this.handler(fn.book, fn.node, doc); }
    else return;
    return doc;
  }

  private nest(b: Book, method: ts.MethodDeclaration, e: Route, doc: Doc) {
    for (const p of method.parameters) for (const d of ts.getDecorators(p) ?? []) {
      const call = ts.isCallExpression(d.expression) ? d.expression : undefined;
      const kind = chain(d.expression), key = text(call?.arguments[0]);
      const shape = this.type(b, p.type);
      const optional = !!p.questionToken || !!p.initializer;
      const place = kind === 'Param' ? 'path' : kind === 'Query' ? 'query' : kind === 'Headers' ? 'header' : undefined;
      if (place) {
        if (key) merge(doc.params, { name: key, in: place, type: shape?.type ?? 'string', fields: shape?.fields, required: place === 'path' || !optional });
        else for (const f of shape?.fields ?? []) merge(doc.params, { ...f, in: place });
      } else if (kind === 'Body') {
        if (key) { doc.body ??= { name: '', type: 'object', fields: [] }; doc.body.fields!.push({ name: key, type: shape?.type ?? 'unknown', fields: shape?.fields, required: !optional }); }
        else doc.body = shape ?? { name: '', type: 'unknown' };
      } else if (/^UploadedFiles?$/.test(kind)) doc.body = { name: '', type: 'FormData', fields: [...(doc.body?.fields ?? []), { name: 'file', type: 'file' }] };
    }
    doc.response = this.type(b, method.type);
    const injected = (kind: RegExp) => method.parameters.find(p => ts.getDecorators(p)?.some(d => kind.test(chain(d.expression))))?.name.getText(b.source);
    const req = injected(/^Req(uest)?$/), res = injected(/^Res(ponse)?$/);
    if (req) find(method, n => {
      if (!ts.isPropertyAccessExpression(n)) return;
      const m = chain(n).match(new RegExp(`^${req}\\.(cookies|headers)\\.(\\w+)$`));
      if (m) merge(doc.params, { name: m[2], in: m[1] === 'cookies' ? 'cookie' : 'header', type: 'string' });
    });
    this.wire(b, method, doc, req ?? 'req', res ?? 'res');
    for (const d of ts.getDecorators(method) ?? []) {
      if (!ts.isCallExpression(d.expression)) continue;
      const kind = chain(d.expression), [a, value] = d.expression.arguments;
      if (kind === 'Header' && text(a)) merge(doc.returns, { name: text(a)!, in: 'header', type: text(value) ?? 'string' });
      if (kind === 'Redirect') { merge(doc.returns, { name: 'Location', in: 'header', type: text(a) ?? 'address' }); doc.statuses.push(value?.getText(b.source) ?? '302'); }
      if (kind === 'UseInterceptors') find(d, n => { if (ts.isCallExpression(n) && /^Files?Interceptor$/.test(chain(n.expression)) && text(n.arguments[0])) doc.body = { name: '', type: 'FormData', fields: [...(doc.body?.fields ?? []), { name: text(n.arguments[0])!, type: 'file' }] }; });
    }
    const code = (ts.getDecorators(method) ?? []).find(d => chain(d.expression) === 'HttpCode');
    const said = code && ts.isCallExpression(code.expression) ? code.expression.arguments[0]?.getText(b.source).replace(/^HttpStatus\./, '') : undefined;
    doc.statuses.push(said ?? (e.verb === 'POST' ? '201' : '200'));
    this.errors(method, doc);
  }

  private errors(node: ts.Node, doc: Doc) {
    const known: Record<string, string> = { BadRequest: '400', Unauthorized: '401', Forbidden: '403', NotFound: '404', Conflict: '409', UnprocessableEntity: '422', InternalServerError: '500' };
    find(node, n => {
      const code = ts.isNewExpression(n) ? known[chain(n.expression).replace(/(Exception|Error)$/, '')] : undefined;
      if (code && !doc.statuses.includes(code)) doc.statuses.push(code);
    });
  }

  /** The function behind a handler: written in place, named in the file, or imported from a controller. */
  private fn(b: Book, node: ts.Expression, depth = 0): { node: ts.FunctionLikeDeclaration; book: Book } | undefined {
    node = unwrap(node);
    if (depth > 4) return;
    if (ts.isFunctionLike(node)) return { node: node as ts.FunctionLikeDeclaration, book: b };
    if (ts.isFunctionDeclaration(node as ts.Node)) return { node: node as unknown as ts.FunctionDeclaration, book: b };
    // asyncHandler(fn), controller.create.bind(controller)
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'bind') return this.fn(b, node.expression.expression, depth + 1);
      const inner = node.arguments[node.arguments.length - 1];
      return inner ? this.fn(b, inner, depth + 1) : undefined;
    }
    const [head, member] = chain(node).split('.');
    const hit = head ? this.declared(b, head) : undefined;
    let found: ts.Node | undefined = hit?.node, book = hit?.book ?? b;
    if (member) {
      // A method of an object or of a class instance: users.create, usersController.create.
      if (!found || !hit) { const from = b.imports.get(head), file = from && this.resolve(b.file, from.spec); const next = file ? this.book(file) : undefined; const named = next && this.declared(next, member); if (!named) return; found = named.node; book = named.book; }
      else {
        if (ts.isVariableDeclaration(found) && found.initializer && ts.isNewExpression(found.initializer)) { const cls = this.declared(book, chain(found.initializer.expression)); found = cls?.node; book = cls?.book ?? book; }
        if (found && ts.isVariableDeclaration(found) && found.initializer) found = found.initializer;
        if (found && ts.isClassDeclaration(found)) found = found.members.find(m => m.name && keyOf(m.name) === member);
        else if (found && ts.isObjectLiteralExpression(found)) { const held = prop(found, member); found = held ?? found.properties.find(p => p.name && keyOf(p.name) === member); }
      }
    }
    if (!found) return;
    if (ts.isVariableDeclaration(found)) return found.initializer ? this.fn(book, found.initializer, depth + 1) : undefined;
    if (ts.isPropertyDeclaration(found)) return found.initializer ? this.fn(book, found.initializer, depth + 1) : undefined;
    if (ts.isFunctionLike(found)) return { node: found as ts.FunctionLikeDeclaration, book };
    return this.fn(book, found as ts.Expression, depth + 1);
  }

  private express(b: Book, call: ts.CallExpression, doc: Doc) {
    const args = [...call.arguments];
    // Fastify: a schema in the options or in route({...}).
    for (const a of args) {
      if (!ts.isObjectLiteralExpression(a)) continue;
      const schema = prop(a, 'schema');
      if (schema && ts.isObjectLiteralExpression(schema)) this.parts(b, schema, doc);
      const handler = prop(a, 'handler');
      if (handler) args.push(handler);
    }
    // validate(createUserSchema) before the handler.
    for (const a of args.slice(0, -1)) {
      if (!ts.isCallExpression(a) || !/(valid|celebrate|schema|zod|joi)/i.test(chain(a.expression))) continue;
      for (const given of a.arguments) {
        if (ts.isObjectLiteralExpression(given) && ['body', 'query', 'params', 'headers'].some(k => prop(given, k))) { this.parts(b, given, doc); continue; }
        const shape = this.schema(b, given);
        if (!shape) continue;
        const named = shape.fields?.filter(f => /^(body|query|params|headers)$/.test(f.name));
        if (named?.length) for (const f of named) this.place(f.name, f, doc);
        else this.place(/query/i.test(a.getText(b.source)) ? 'query' : 'body', shape, doc);
      }
    }
    const last = [...args].reverse().find(a => !ts.isObjectLiteralExpression(a) && !ts.isStringLiteralLike(a));
    const target = last && this.fn(b, last);
    if (target) this.handler(target.book, target.node, doc);
  }

  private place(where: string, shape: Field, doc: Doc) {
    if (where === 'body') doc.body = shape;
    else for (const f of shape.fields ?? []) merge(doc.params, { ...f, in: where === 'query' || where === 'querystring' ? 'query' : where === 'params' ? 'path' : 'header' });
  }
  private parts(b: Book, o: ts.ObjectLiteralExpression, doc: Doc) {
    for (const key of ['body', 'query', 'querystring', 'params', 'headers']) { const v = prop(o, key), shape = v && this.schema(b, v); if (shape) this.place(key, shape, doc); }
    const response = prop(o, 'response');
    if (response && ts.isObjectLiteralExpression(response)) for (const p of response.properties) if (ts.isPropertyAssignment(p)) {
      doc.statuses.push(keyOf(p.name));
      if (/^2/.test(keyOf(p.name))) doc.response = this.schema(b, p.initializer);
    }
  }

  /** What a handler reads from the request and writes to the response. */
  private handler(b: Book, fn: ts.FunctionLikeDeclaration, doc: Doc) {
    const [first, second] = fn.parameters;
    const req = first && ts.isIdentifier(first.name) ? first.name.text : 'req';
    const res = second && ts.isIdentifier(second.name) ? second.name.text : 'res';
    const koa = req === 'ctx';
    // Request<Params, ResBody, ReqBody, Query>
    const typed = first?.type && ts.isTypeReferenceNode(first.type) ? first.type.typeArguments : undefined;
    if (typed) {
      for (const f of this.type(b, typed[0])?.fields ?? []) merge(doc.params, { ...f, in: 'path' });
      doc.response = this.type(b, typed[1]) ?? doc.response;
      const body = this.type(b, typed[2]); if (body?.fields) doc.body = body;
      for (const f of this.type(b, typed[3])?.fields ?? []) merge(doc.params, { ...f, in: 'query' });
    }
    const places: Record<string, string> = { params: 'path', query: 'query', headers: 'header', cookies: 'cookie', body: 'body' };
    const sectionOf = (n: ts.Node): string | undefined => {
      const c = chain(n);
      const m = c.match(koa ? /^ctx\.(?:request\.)?(params|query|headers|cookies|body)$/ : new RegExp('^' + req + '\\.(params|query|headers|cookies|body|nextUrl\\.searchParams)$'));
      return m ? (koa && c === 'ctx.body' ? undefined : places[m[1]] ?? 'query') : undefined;
    };
    const add = (where: string, name: string, type = 'unknown') => {
      if (where !== 'body') return merge(doc.params, { name, in: where as DocParam['in'], type: type === 'unknown' ? 'string' : type, required: where === 'path' });
      doc.body ??= { name: '', type: 'object', fields: [] };
      if (!/^(object)$/.test(doc.body.type)) return;
      (doc.body.fields ??= []).some(f => f.name === name) || doc.body.fields.push({ name, type });
    };
    find(fn, n => {
      if (ts.isPropertyAccessExpression(n)) { const s = sectionOf(n.expression); if (s && !/^(get|getAll|has|set|append|entries)$/.test(n.name.text)) add(s, n.name.text); }
      if (ts.isElementAccessExpression(n) && text(n.argumentExpression)) { const s = sectionOf(n.expression); if (s) add(s, text(n.argumentExpression)!); }
      if (ts.isVariableDeclaration(n) && n.initializer) {
        let from = unwrap(n.initializer);
        const s = sectionOf(from) ?? (ts.isCallExpression(from) && chain(from.expression) === req + '.json' ? 'body' : undefined);
        if (!s) return;
        const cast = ts.isAsExpression(n.initializer) ? n.initializer.type : ts.isAwaitExpression(n.initializer) && ts.isAsExpression(n.initializer.expression) ? n.initializer.expression.type : n.type;
        const shape = this.type(b, cast);
        if (shape?.fields) { if (s === 'body') doc.body = shape; else this.place(s === 'path' ? 'params' : s, shape, doc); }
        else if (ts.isObjectBindingPattern(n.name)) for (const el of n.name.elements) if (!el.dotDotDotToken) add(s, (el.propertyName ?? el.name).getText(b.source).replace(/['"]/g, ''));
        else if (s === 'body' && !doc.body) doc.body = { name: '', type: 'object', fields: [] };
      }
      if (ts.isCallExpression(n)) {
        const c = chain(n.expression), key = text(n.arguments[0]);
        if (key && (c === req + '.header' || c === req + '.get' || c === req + '.headers.get' || c === 'ctx.get' || c === 'ctx.headers.get')) add('header', key);
        if (key && (c === req + '.nextUrl.searchParams.get' || /(^|\.)searchParams\.(get|getAll)$/.test(c))) add('query', key);
        if (c === req + '.formData') doc.body ??= { name: '', type: 'FormData', fields: [] };
        const parsed = /\.(parse|parseAsync|safeParse|safeParseAsync|validate|validateAsync)$/.test(c) ? n.arguments[0] : undefined;
        const section = parsed && (sectionOf(unwrap(parsed)) ?? (/\.json\(\)/.test(parsed.getText(b.source)) ? 'body' : undefined));
        if (section && ts.isPropertyAccessExpression(n.expression)) { const shape = this.schema(b, n.expression.expression); if (shape) this.place(section === 'path' ? 'params' : section, shape, doc); }
        if (c === res + '.sendStatus' && n.arguments[0]) doc.statuses.push(n.arguments[0].getText(b.source));
        if (new RegExp('^' + res + '(\\.status)?\\.(json|send)$').test(c) || /^(NextResponse|Response)\.json$/.test(c)) {
          const chained = ts.isPropertyAccessExpression(n.expression) ? unwrap(n.expression.expression) : undefined;
          let status = chained && ts.isCallExpression(chained) && chain(chained.expression) === res + '.status' ? chained.arguments[0]?.getText(b.source) : undefined;
          const init = n.arguments[1];
          if (init && ts.isObjectLiteralExpression(init)) status = prop(init, 'status')?.getText(b.source) ?? status;
          const shape = n.arguments[0] && this.value(b, n.arguments[0]);
          doc.statuses.push(status ?? '200');
          if (shape && (!status || /^2|OK|CREATED/i.test(status))) doc.response ??= shape;
        }
        if ((c === res + '.status' || c === res + '.code') && n.arguments[0]) doc.statuses.push(n.arguments[0].getText(b.source));
      }
      if (koa && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (chain(n.left) === 'ctx.status') doc.statuses.push(n.right.getText(b.source));
        if (chain(n.left) === 'ctx.body') doc.response ??= this.value(b, n.right);
      }
    });
    this.wire(b, fn, doc, req, res);
    if (!doc.response && fn.type) doc.response = this.type(b, fn.type);
    this.errors(fn, doc);
    doc.statuses = [...new Set(doc.statuses.map(s => s.replace(/^(HttpStatus|StatusCodes|httpStatus)\./, '')))];
  }
}

// ---------------------------------------------------------------- OpenAPI files

interface Operation { unit: string; verb: string; route: string; id: string; doc: Doc; }
function operations(input: Input): Operation[] {
  const out: Operation[] = [];
  for (const s of input.specs) {
    let spec: any;
    try { const raw = fs.statSync(s.file).size < 3_000_000 ? fs.readFileSync(s.file, 'utf8') : ''; spec = s.path.endsWith('.json') ? JSON.parse(raw) : parseYaml(raw, { maxAliasCount: 200 }); } catch { continue; }
    if (!spec?.paths || !(spec.openapi || spec.swagger)) continue;
    const ref = (node: any) => typeof node?.$ref === 'string' && node.$ref.startsWith('#/') ? node.$ref.slice(2).split('/').reduce((o: any, k: string) => o?.[k], spec) : node;
    const shape = (node: any, depth = 0): Field | undefined => {
      if (!node) return;
      const name = typeof node.$ref === 'string' ? node.$ref.split('/').pop() : undefined, o = ref(node);
      if (!o) return;
      if (o.allOf) { const parts: (Field | undefined)[] = o.allOf.map((p: any) => shape(p, depth)); return { name: '', type: name ?? 'object', fields: parts.flatMap(p => p?.fields ?? []) }; }
      if (o.type === 'array' || o.items) { const item = shape(o.items, depth); return { name: '', type: (item?.type ?? 'unknown') + '[]', fields: item?.fields }; }
      const type = name ?? (o.enum ? o.enum.join(' | ') : o.format ? `${o.type} (${o.format})` : o.type ?? 'object');
      if (!o.properties || depth >= DEPTH) return { name: '', type };
      return { name: '', type, fields: Object.entries<any>(o.properties).slice(0, WIDE).map(([key, value]) => { const inner = shape(value, depth + 1); return { name: key, type: inner?.type ?? 'unknown', fields: inner?.fields, required: (o.required ?? []).includes(key) }; }) };
    };
    for (const [route, item] of Object.entries<any>(spec.paths)) for (const [verb, op] of Object.entries<any>(item ?? {})) {
      if (!/^(get|post|put|patch|delete|head)$/.test(verb) || !op) continue;
      const doc: Doc = { params: [], returns: [], statuses: Object.keys(op.responses ?? {}) };
      for (const raw of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
        const p = ref(raw);
        if (p?.in === 'body') doc.body = shape(p.schema);
        else if (p?.name && p.in !== 'formData') { const inner = shape(p.schema ?? p); merge(doc.params, { name: p.name, in: p.in, type: inner?.type ?? 'string', required: !!p.required }); }
      }
      const content = ref(op.requestBody)?.content;
      if (content) { const [type, media] = Object.entries<any>(content)[0] ?? []; doc.body = shape(media?.schema); merge(doc.params, { name: 'Content-Type', in: 'header', type: type as string }); }
      const ok = ref(Object.entries<any>(op.responses ?? {}).find(([code]) => /^2/.test(code))?.[1]);
      doc.response = shape(ok?.content ? Object.values<any>(ok.content)[0]?.schema : ok?.schema);
      for (const [name, header] of Object.entries<any>(ok?.headers ?? {})) merge(doc.returns, { name, in: 'header', type: shape(ref(header)?.schema ?? ref(header))?.type ?? 'string' });
      out.push({ unit: s.unit, verb: verb.toUpperCase(), route, id: op.operationId ?? '', doc });
    }
  }
  return out;
}

// ---------------------------------------------------------------- headers every request gets

/** Headers added in one place for every call: an axios instance or a request interceptor. */
function sharedHeaders(input: Input, units: Set<string>) {
  const out = new Map<string, DocParam[]>();
  for (const s of input.sources) {
    if (s.test || !units.has(s.unit) || !/\.[cm]?[jt]sx?$/.test(s.file)) continue;
    let code = '';
    try { code = fs.readFileSync(s.file, 'utf8'); } catch { continue; }
    if (!/interceptors\.request\.use|\b(axios|ky|ofetch|\$fetch)\.(create|extend)\(|\.defaults\.(headers|withCredentials)/.test(code)) continue;
    const list = out.get(s.unit) ?? out.set(s.unit, []).get(s.unit)!;
    const from = 'Added to every request by ' + path.basename(s.file);
    const add = (name: string) => { if (!/^(common|get|post|put|patch|delete|set)$/i.test(name)) merge(list, { name, in: 'header', type: 'string', from }); };
    for (const m of code.matchAll(/\bheaders(?:\.common)?(?:\.([A-Z][\w]*)|\[\s*['"]([\w-]+)['"]\s*\])\s*=/g)) add(m[1] ?? m[2]);
    for (const m of code.matchAll(/\bheaders(?:\.common)?\.set\(\s*['"]([\w-]+)['"]/g)) add(m[1]);
    for (const m of code.matchAll(/\.create\(\s*\{[\s\S]{0,600}?headers\s*:\s*\{([^{}]*)\}/g)) for (const k of m[1].matchAll(/['"]?([A-Z][\w-]+)['"]?\s*:/g)) add(k[1]);
    if (/withCredentials\s*[:=]\s*true|credentials\s*:\s*['"]include['"]/.test(code)) merge(list, { name: '(session cookies)', in: 'cookie', type: 'sent by the browser', from });
  }
  return out;
}

// ---------------------------------------------------------------- entry

export function documentApis(access: Access, input: Input, java: Map<Route, Doc>) {
  const reader = new Reader(input.resolve), sources = new Map(input.sources.map(s => [s.name, s]));
  const common = sharedHeaders(input, new Set(access.calls.map(c => sources.get(c.path)?.unit ?? '')));
  for (const c of access.calls) {
    const s = sources.get(c.path), b = s && reader.book(s.file);
    let doc: Doc | undefined;
    try { doc = b && reader.call(b, c); } catch { /* one unusual file must not stop the analysis */ }
    if (!doc) continue;
    for (const h of common.get(s!.unit) ?? []) merge(doc.params, { ...h });
    c.doc = doc;
  }
  const specs = operations(input);
  const shape = (route: string) => route.replace(/\{[^}]*\}/g, '*').toLowerCase();
  for (const e of access.endpoints) {
    const s = sources.get(e.path), b = s && reader.book(s.file);
    let doc = java.get(e);
    try { if (!doc && b) doc = reader.route(b, e); } catch { /* as above */ }
    const matching = specs.filter(o => (!s || o.unit === s.unit) && o.verb === e.verb && (shape(e.route).endsWith(shape(o.route))));
    const spec = matching.sort((a, b) => b.route.length - a.route.length)[0];
    if (spec) {
      doc ??= { params: [], returns: [], statuses: [] };
      for (const p of spec.doc.params) merge(doc.params, { ...p });
      for (const p of spec.doc.returns) merge(doc.returns, { ...p });
      if (!doc.body?.fields?.length) doc.body = spec.doc.body ?? doc.body;
      if (!doc.response?.fields?.length) doc.response = spec.doc.response ?? doc.response;
      doc.statuses = [...new Set([...doc.statuses, ...spec.doc.statuses])];
      doc.spec = true;
    }
    if (!doc) continue;
    if (doc.body) merge(doc.params, { name: 'Content-Type', in: 'header', type: doc.body.type === 'FormData' ? 'multipart/form-data' : 'application/json' });
    if (e.access === 'authenticated' || e.access === 'restricted') merge(doc.params, { name: 'Authorization', in: 'header', type: 'token or session', required: true, from: 'The route requires a signed-in user' });
    doc.statuses = [...new Set(doc.statuses)].sort();
    e.doc = doc;
  }
}
