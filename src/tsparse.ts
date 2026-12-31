import * as ts from 'typescript';
import type { Parsed } from './types';

export function lineAt(text: string, pos: number) {
  let line = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

export function parseTs(text: string): Pick<Parsed, 'imports' | 'urls' | 'envs'> {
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
  return { imports, urls, envs };
}
