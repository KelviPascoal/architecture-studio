import * as ts from 'typescript';
import type { Parsed } from './types';

export function lineAt(text: string, pos: number) {
  let line = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

/** Which names each import or re-export brings, so a barrel file is only followed where needed. */
export function linksOf(text: string): Pick<Parsed, 'links' | 'defines'> {
  const links: NonNullable<Parsed['links']> = [];
  for (const m of text.matchAll(/^[ \t]*(import|export)\s+(type\s+)?([\w*{}\s,$]*?)\s*from\s*['"]([^'"\n]+)['"]/gm)) {
    if (m[2]) continue;
    const clause = m[3], braces = clause.match(/\{([\s\S]*)\}/)?.[1];
    // The name that has to be found in the target file: the left side of "a as b".
    const names = (braces ?? '').split(',').map(x => x.trim()).filter(x => x && !x.startsWith('type ')).map(x => x.split(/\s+as\s+/)[0]);
    const rest = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, '').trim();
    if (rest && !rest.startsWith('*')) names.push('default');
    links.push({ spec: m[4], names: rest.startsWith('*') ? '*' : names, reexport: m[1] === 'export' });
  }
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"\n]+)['"]/g)) links.push({ spec: m[1], names: '*', reexport: false });
  const defines = [...text.matchAll(/^[ \t]*export\s+(?:declare\s+)?(?:async\s+)?(?:const|let|function\*?|class|enum)\s+([\w$]+)/gm)].map(m => m[1]);
  return { links, defines };
}

export function parseTs(text: string): Pick<Parsed, 'imports' | 'links' | 'defines' | 'urls' | 'envs'> {
  const rows = text.split('\n');
  const at = (pos: number) => { const line = lineAt(text, pos); return { line, code: (rows[line - 1] ?? '').trim().slice(0, 200) }; };
  const imports = ts.preProcessFile(text, true, true).importedFiles.map(imp => {
    // Type-only imports disappear at build time, so they cannot form a runtime cycle.
    const before = text.slice(0, imp.pos);
    const statement = before.slice(Math.max(before.lastIndexOf('import'), before.lastIndexOf('export')));
    return { spec: imp.fileName, ...at(imp.pos), typeOnly: /^(import|export)\s+type\s/.test(statement) };
  });
  const urls = [...text.matchAll(/\b(?:fetch|axios(?:\.\w+)?|baseURL\s*:)\s*\(?\s*[`'"](https?:\/\/[^`'"$\s]+)/g)].map(m => ({ value: m[1], ...at(m.index!) }));
  const envs = [...text.matchAll(/(?:process\.env|import\.meta\.env)\.([A-Z0-9_]*(?:URL|API|HOST|ENDPOINT|URI)[A-Z0-9_]*)/g)].map(m => ({ value: m[1], ...at(m.index!) }));
  return { imports, ...linksOf(text), urls, envs };
}
