const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { analyze, moduleOf } = require('./analyzer');
const wasmDir = path.join(__dirname, '..', 'dist');
const make = files => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'as-'));
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  for (const [f, t] of Object.entries(files)) put(f, t);
  return { root, put };
};
const run = root => analyze(root, { wasmDir });
const issues = (s, f) => s.files.find(x => x.path === f).issues.map(i => [i.level, i.key, i.args[0], i.line]);

(async () => {
  const web = make({
    'tsconfig.json': '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
    'tsconfig.app.json': '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["./src/*"]},"moduleResolution":"bundler","module":"esnext"},"include":["src"]}',
    'src/features/a/a.ts': "import React from 'react';\nimport { b } from '@/features/b/b';\nimport { s } from '../../shared/s';\nimport x from './missing';\nfetch(process.env.API_URL);\n",
    'src/features/b/b.ts': 'export const b = 1;',
    'src/shared/s.ts': "export * from '@/features/b/b';\nexport const s = 1;",
    'src/features/b/b.test.ts': "import '@/features/a/a';",
    'src/features/b/b.md': '# B\n\nHandles b.\n', 'src/features/b/other.md': 'ignored',
    'node_modules/react/index.js': '',
  });
  let s = await run(web.root);
  assert.strictEqual(s.files.length, 4, 'ignores node_modules');
  assert.deepStrictEqual(issues(s, 'src/features/a/a.ts'), [['suspect', 'imports from {0}', 'b', 2]]);
  assert.strictEqual(issues(s, 'src/shared/s.ts')[0][1], 'shared imports from {0}');
  assert.strictEqual(issues(s, 'src/features/b/b.test.ts').length, 0, 'tests are not judged');
  assert.deepStrictEqual(s.unresolved.map(u => [u.spec, u.line]), [['./missing', 4]]);
  assert.deepStrictEqual(s.externals, ['react']);
  assert.deepStrictEqual(s.docs.map(d => [d.folder, d.summary]), [['src/features/b', 'Handles b.']]);
  assert.strictEqual(s.connections[0].to, 'API_URL');
  assert.strictEqual(moduleOf('apps/web/src/features/x/y.ts'), 'apps/web:features/x');

  web.put('.eslintrc.cjs', "module.exports = { rules: { 'import/no-restricted-paths': ['error', { zones: [{ target: './src/features/a', from: './src/features', except: ['./a'] }] }] } };");
  web.put('src/shared/c1.ts', "import './c2';"); web.put('src/shared/c2.ts', "import './c3';"); web.put('src/shared/c3.ts', "import './c1';");
  web.put('src/shared/t1.ts', "import type { T } from './t2';"); web.put('src/shared/t2.ts', "import './t1';");
  s = await run(web.root);
  assert.strictEqual(s.rules, 1);
  assert.deepStrictEqual(issues(s, 'src/features/a/a.ts'), [['violation', 'imports from {0}', 'b', 2]], 'declared ESLint zone');
  assert.deepStrictEqual(s.cycles.map(c => c.items), [['src/shared/c1.ts', 'src/shared/c2.ts', 'src/shared/c3.ts']], 'type-only imports are not cycles');

  const j = p => 'src/main/java/com/acme/shop/' + p;
  const pom = '<project><artifactId>x</artifactId></project>';
  const spring = make({
    'orders/pom.xml': pom.replace('</project>', '<artifactId>postgresql</artifactId></project>'),
    'orders/src/main/resources/application.yml': 'spring:\n  application:\n    name: orders\n  datasource:\n    url: jdbc:postgresql://db:5432/orders\n',
    ['orders/' + j('App.java')]: 'package com.acme.shop;\n@SpringBootApplication\npublic class App {}',
    ['orders/' + j('web/OrderController.java')]: 'package com.acme.shop.web;\nimport com.acme.shop.data.*;\n@RestController\n@RequestMapping("/orders")\npublic class OrderController {\n  @Autowired private OrderRepository repo;\n  @GetMapping("/{id}")\n  public Order get() { return null; }\n}',
    ['orders/' + j('data/OrderRepository.java')]: 'package com.acme.shop.data;\npublic interface OrderRepository extends JpaRepository<Order, Long> {}',
    ['orders/' + j('data/Order.java')]: 'package com.acme.shop.data;\n@Entity\npublic class Order {}',
    'billing/pom.xml': pom,
    ['billing/' + j('App.java')]: 'package com.acme.shop;\n@SpringBootApplication\npublic class App { String url = "http://orders/orders/1"; }',
  });
  s = await run(spring.root);
  const controller = 'orders/' + j('web/OrderController.java');
  if (process.env.DEBUG) console.log(s.files.map(f => [f.path, f.module, f.role, f.issues]), s.imports, s.unresolved);
  assert.deepStrictEqual(issues(s, controller), [['suspect', 'controller uses repository {0}', 'OrderRepository', 2]], 'wildcard import is followed');
  assert.deepStrictEqual(s.endpoints.map(e => [e.verb, e.route]), [['GET', '/orders/{id}']]);
  assert.strictEqual(s.architecture.type, 'Microservices');
  assert.ok(s.connections.some(c => c.toUnit && c.confidence === 'identified'));
  assert.ok(s.connections.some(c => c.to === 'postgresql' || c.to === 'PostgreSQL'));
  assert.strictEqual(s.spring.fieldInjection, 1);
  assert.strictEqual(s.spring.controllerEntity, 1);
  fs.rmSync(web.root, { recursive: true }); fs.rmSync(spring.root, { recursive: true });
  console.log('analyzer tests passed');
})().catch(e => { console.error(e.message); process.exit(1); });
