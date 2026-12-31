import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

export interface Zone { target: RegExp[]; from: string[]; except: string[]; base: string; file: string; }

const toRegex = (p: string) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '(/|$)');

/** Reads literal values from the syntax tree, so that no project code is ever executed. */
function literal(node: ts.Expression): unknown {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(e => literal(e));
  if (ts.isObjectLiteralExpression(node)) {
    const out: Record<string, unknown> = {};
    for (const p of node.properties) if (ts.isPropertyAssignment(p)) out[(p.name as ts.Identifier).text] = literal(p.initializer);
    return out;
  }
  return undefined;
}

export function readZones(file: string): Zone[] {
  const text = fs.readFileSync(file, 'utf8');
  const source = file.endsWith('.json') || /\.eslintrc$/.test(file)
    ? ts.parseJsonText(file, text) as ts.SourceFile
    : ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const zones: Zone[] = [];
  const dir = path.dirname(file);
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && (ts.isStringLiteral(node.name) || ts.isIdentifier(node.name)) && /^import(-x)?\/no-restricted-paths$/.test(node.name.text)) {
      const value = literal(node.initializer) as any;
      if (Array.isArray(value) && value[0] !== 'off' && value[0] !== 0) {
        const options = value[1] ?? {};
        const base = path.resolve(dir, options.basePath ?? '.');
        for (const z of options.zones ?? []) {
          const list = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');
          const full = (p: string) => path.resolve(base, p).split(path.sep).join('/');
          const from = list(z?.from), target = list(z?.target);
          if (from.length && target.length) zones.push({ target: target.map(t => toRegex(full(t))), from: from.map(full), except: list(z.except), base: dir, file });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return zones;
}

export function broken(zones: Zone[], file: string, target: string): Zone | undefined {
  const a = file.split(path.sep).join('/'), b = target.split(path.sep).join('/');
  return zones.find(z => z.target.some(r => r.test(a)) && z.from.some(from =>
    toRegex(from).test(b) && !z.except.some(e => toRegex(path.posix.join(from, e)).test(b))));
}
