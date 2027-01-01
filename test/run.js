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

  // Access rules written in different styles.
  const java = p => 'src/main/java/com/acme/' + p;
  const styles = make({
    'api/pom.xml': '<project/>',
    'api/src/main/resources/application.properties': 'spring.application.name=api',
    ['api/' + java('Security.java')]: 'package com.acme;\n@EnableMethodSecurity\npublic class Security extends WebSecurityConfigurerAdapter {\n  static final String ADMIN = "ADMIN";\n  void configure(HttpSecurity http) throws Exception {\n    http.authorizeRequests()\n      .antMatchers("/public/**").permitAll()\n      .antMatchers(HttpMethod.DELETE, "/users/**").hasRole(ADMIN)\n      .anyRequest().authenticated();\n  }\n}',
    ['api/' + java('Perms.java')]: 'package com.acme;\npublic final class Permissions { public static final String READ = "user:read"; public static final String BASE = "/users"; public static final String UNUSED = "report:export"; }',
    ['api/' + java('IsManager.java')]: 'package com.acme;\n@PreAuthorize("hasAuthority(\'ROLE_MANAGER\')")\npublic @interface IsManager {}',
    ['api/' + java('UserApi.java')]: 'package com.acme;\npublic interface UserApi {\n  @GetMapping("/{id}") String one(String id);\n}',
    ['api/' + java('UserController.java')]: 'package com.acme;\n@RestController\n@RequestMapping(path = Permissions.BASE)\npublic class UserController implements UserApi {\n  @PreAuthorize("hasAuthority(T(com.acme.Permissions).READ)")\n  public String one(String id) { return id; }\n  @IsManager\n  @PostMapping\n  public void create() {}\n  @RequestMapping(value = "/{id}", method = RequestMethod.DELETE)\n  public void remove() {}\n  @GetMapping("/me")\n  @PreAuthorize("@guard.check(#id)")\n  public void me() {}\n}',
    ['api/' + java('OpenController.java')]: 'package com.acme;\n@RestController\npublic class OpenController {\n  @GetMapping({"/public/a", "/public/b"}) public void a() {}\n  @Secured("ROLE_AUDITOR") @GetMapping("/audit") public void audit() {}\n}',
    ['api/' + java('Legacy.java')]: 'package com.acme;\n@Path("/legacy")\n@RolesAllowed("OPERATOR")\npublic class Legacy {\n  @GET public String all() { return ""; }\n  @POST @PermitAll @Path("open") public void open() {}\n}',
    'web/package.json': '{"name":"web","scripts":{"dev":"vite"}}',
    'web/.keep': '',
    '.architecture-studio.json': '{"guards":["Fence"]}',
    'web/src/roles.ts': "export const ROLES = { ADMIN: 'ADMIN', OPERATOR: 'OPERATOR' };",
    'web/src/Router.tsx': "import { ROLES } from './roles';\nexport const Router = () => (<Routes>\n  <Route path=\"/login\" element={<Login />} />\n  <Route element={<PrivateRoute />}>\n    <Route path=\"/home\" element={<Home />} />\n    <Route path=\"/admin\" element={<RequireRole role={ROLES.ADMIN}><Admin /></RequireRole>} />\n  </Route>\n  <Route path=\"/fenced\" element={<Fence><Home /></Fence>} />\n</Routes>);",
    'web/src/angular.routes.ts': "export const routes = [{ path: 'reports', component: Reports, canActivate: [AuthGuard], data: { roles: ['OPERATOR'] } }];",
    'web/src/vue.routes.ts': "export default [{ path: '/vault', component: Vault, meta: { requiresAuth: true, permissions: ['vault:open'] } }];",
    'web/src/api.ts': "const BASE = '/users';\nexport const one = (id) => api.get(`${BASE}/${id}`);\nexport const open = () => fetch(`${import.meta.env.VITE_API}/public/a`);\nif (hasPermission('user:read')) {}",
  });
  s = await run(styles.root);
  const of = (list, text) => { const r = list.find(x => (x.verb + ' ' + (x.route || x.url)) === text); assert.ok(r, 'missing ' + text + ' in ' + list.map(x => x.verb + ' ' + (x.route || x.url))); return [r.access, r.perms.sort().join()]; };
  const api = s.access.endpoints;
  assert.deepStrictEqual(of(api, 'GET /users/{id}'), ['restricted', 'user:read'], 'mapping on the interface, constant in SpEL');
  assert.deepStrictEqual(of(api, 'POST /users'), ['restricted', 'MANAGER'], 'own annotation built on PreAuthorize');
  assert.deepStrictEqual(of(api, 'DELETE /users/{id}'), ['restricted', 'ADMIN'], 'URL rule with verb and constant');
  assert.deepStrictEqual(of(api, 'GET /users/me'), ['authenticated', ''], 'custom check keeps the URL rule');
  assert.deepStrictEqual(of(api, 'GET /public/a'), ['public', '']);
  assert.deepStrictEqual(of(api, 'GET /public/b'), ['public', '']);
  assert.deepStrictEqual(of(api, 'GET /audit'), ['restricted', 'AUDITOR']);
  assert.deepStrictEqual(of(api, 'GET /legacy'), ['restricted', 'OPERATOR'], 'JAX-RS');
  const pages = s.access.pages;
  assert.deepStrictEqual(of(pages, 'PAGE /login'), ['public', '']);
  assert.deepStrictEqual(of(pages, 'PAGE /home'), ['authenticated', '']);
  assert.deepStrictEqual(of(pages, 'PAGE /admin'), ['restricted', 'ADMIN']);
  assert.deepStrictEqual(of(pages, 'PAGE /fenced'), ['authenticated', ''], 'guard named in the config file');
  assert.deepStrictEqual(of(pages, 'PAGE /reports'), ['restricted', 'OPERATOR']);
  assert.deepStrictEqual(of(pages, 'PAGE /vault'), ['restricted', 'vault:open']);
  assert.deepStrictEqual(of(s.access.calls, 'GET /users/{id}'), ['restricted', 'user:read'], 'call matched to its endpoint');
  assert.deepStrictEqual(of(s.access.calls, 'GET /public/a'), ['public', '']);
  const names = s.access.permissions.map(p => p.name);
  for (const n of ['ADMIN', 'OPERATOR', 'MANAGER', 'AUDITOR', 'user:read', 'report:export', 'vault:open']) assert.ok(names.includes(n), 'permission ' + n);

  const nextApp = make({
    'package.json': '{"name":"site","scripts":{"dev":"next"},"dependencies":{"next":"15"}}',
    'app/page.tsx': 'export default function Home() { return <main/>; }',
    'app/(private)/layout.tsx': "export default async function L({ children }) { const s = await getServerSession(); if (!s) redirect('/'); return children; }",
    'app/(private)/orders/[id]/page.tsx': 'export default function Order() { return <div/>; }',
    'app/api/health/route.ts': 'export async function GET() { return Response.json({}); }',
  });
  s = await run(nextApp.root);
  assert.deepStrictEqual(of(s.access.pages, 'PAGE /'), ['public', '']);
  assert.deepStrictEqual(of(s.access.pages, 'PAGE /orders/{id}'), ['authenticated', '']);
  assert.deepStrictEqual(of(s.access.endpoints, 'GET /api/health'), ['public', '']);

  const bare = make({ 'pom.xml': '<project/>', [java('C.java')]: 'package com.acme;\n@RestController\npublic class C { @GetMapping("/x") void x() {} }' });
  s = await run(bare.root);
  assert.deepStrictEqual(of(s.access.endpoints, 'GET /x'), ['unknown', ''], 'no rule is never reported as public');

  // Node back-ends.
  const nest = make({
    'api/package.json': '{"name":"api","scripts":{"start":"nest start"},"dependencies":{"@nestjs/core":"11"}}',
    'api/src/main.ts': "import { NestFactory } from '@nestjs/core';\nasync function go() { const app = await NestFactory.create(M); app.setGlobalPrefix('api'); }",
    'api/src/app.module.ts': "import { APP_GUARD } from '@nestjs/core';\n@Module({ providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }] })\nexport class M {}",
    'api/src/auth.ts': "import { applyDecorators } from '@nestjs/common';\nexport const AdminOnly = () => applyDecorators(Roles('admin'), UseGuards(RolesGuard));",
    'api/src/persons.controller.ts': "import { Controller } from '@nestjs/common';\n@Controller('persons')\nexport class PersonsController {\n  @Get() all() {}\n  @Public() @Get('health') health() {}\n  @Post() @Roles(Role.Editor) @UseGuards(RolesGuard) create() {}\n  @AdminOnly() @Delete(':id') remove() {}\n}",
    'web/package.json': '{"name":"web","scripts":{"start":"node app.js"},"dependencies":{"express":"5"}}',
    'web/app.js': "const express = require('express');\nconst users = require('./routes/users');\nconst app = express();\napp.use(express.json());\napp.get('/ping', (req, res) => res.end());\napp.use('/users', verifyToken, users);\napp.route('/things').get(list).post(passport.authenticate('jwt'), add);\napp.get('/odd', mystery, handler);",
    'web/routes/users.js': "const { Router } = require('express');\nconst router = Router();\nrouter.get('/', list);\nrouter.delete('/:id', checkRole(['manager']), remove);\nmodule.exports = router;",
    'jobs/package.json': '{"name":"jobs","scripts":{"start":"node s.js"},"dependencies":{"fastify":"5"}}',
    'jobs/s.ts': "import Fastify from 'fastify';\nimport jobs from './jobs';\nconst app = Fastify();\napp.register(jobs, { prefix: '/jobs' });",
    'jobs/jobs.ts': "export default async function (fastify) {\n  fastify.get('/:id', { preHandler: [fastify.authenticate] }, one);\n  fastify.route({ method: 'POST', url: '/', onRequest: requireScope('jobs:write'), handler: add });\n}",
  });
  s = await run(nest.root);
  const ep = s.access.endpoints;
  assert.deepStrictEqual(of(ep, 'GET /api/persons'), ['authenticated', ''], 'global guard');
  assert.deepStrictEqual(of(ep, 'GET /api/persons/health'), ['public', '']);
  assert.deepStrictEqual(of(ep, 'POST /api/persons'), ['restricted', 'Editor']);
  assert.deepStrictEqual(of(ep, 'DELETE /api/persons/{id}'), ['restricted', 'admin'], 'composed decorator');
  assert.deepStrictEqual(of(ep, 'GET /ping'), ['public', '']);
  assert.deepStrictEqual(of(ep, 'GET /users'), ['authenticated', ''], 'middleware given at mount time');
  assert.deepStrictEqual(of(ep, 'DELETE /users/{id}'), ['restricted', 'manager']);
  assert.deepStrictEqual(of(ep, 'GET /things'), ['public', '']);
  assert.deepStrictEqual(of(ep, 'POST /things'), ['authenticated', '']);
  assert.deepStrictEqual(of(ep, 'GET /odd'), ['unknown', ''], 'an unreadable middleware is never public');
  assert.deepStrictEqual(of(ep, 'GET /jobs/{id}'), ['authenticated', '']);
  assert.deepStrictEqual(of(ep, 'POST /jobs'), ['restricted', 'jobs:write']);
  assert.strictEqual(s.access.calls.length, 0, 'registrations are not calls');
  fs.rmSync(nest.root, { recursive: true });

  // Repositories opened side by side in one folder.
  const pkg = (name, deps = {}) => JSON.stringify({ name, scripts: { dev: 'vite' }, dependencies: deps }, null, 2);
  const mfs = make({
    'shop.host/package.json': pkg('shop.host', { '@acme/ui': '1.0.0' }),
    'shop.host/vite.config.ts': "import federation from '@originjs/vite-plugin-federation';\nexport default { plugins: [federation({ name: 'mf_host', remotes: { 'mf-cart': env.remote } })], server: { port: 3001 } };",
    'shop.host/src/App.tsx': "const Cart = lazy(() => import('mf-cart/basket'));",
    'repo-checkout/package.json': pkg('repo-checkout', { '@acme/ui': '^2.0.0' }),
    'repo-checkout/vite.config.ts': "import federation from '@originjs/vite-plugin-federation';\nimport { getAll } from './src/federation/exposes';\nconst PORT = 2001;\nexport default { plugins: [federation({ name: 'mf-cart', exposes: getAll })], server: { port: PORT, proxy: { '/api': { target: 'http://localhost:8081' } } } };",
    'repo-checkout/src/federation/exposes.ts': "export const getAll = {\n  './basket': './src/basket.tsx',\n};",
    'ui/package.json': JSON.stringify({ name: '@acme/ui', version: '2.0.0' }),
    'ui/src/index.ts': 'export const Button = 1;',
    'orders/pom.xml': '<project><artifactId>orders</artifactId></project>',
    'orders/src/main/resources/application.properties': 'server.port=8081\nspring.application.name=orders-api',
    'orders/src/main/java/A.java': 'class A {}',
    'billing/package.json': pkg('billing'),
    'billing/src/main.ts': "const url = process.env.ORDERS_URL || 'http://orders-api:8081';",
    'docker-compose.yml': 'services:\n  orders:\n    build: ./orders\n  billing:\n    build: ./billing\n    depends_on:\n      - orders\n',
  });
  s = await run(mfs.root);
  const nameOf = id => (s.units.find(u => u.id === id) || {}).path;
  const has = (from, to, type) => assert.ok(s.connections.some(c => nameOf(c.from) === from && nameOf(c.to) === to && c.type === type), from + ' > ' + to + ' ' + type + ' in ' + s.connections.filter(c => c.toUnit).map(c => nameOf(c.from) + '>' + nameOf(c.to) + ' ' + c.type));
  has('shop.host', 'repo-checkout', 'module federation');
  has('shop.host', 'ui', 'shared library');
  has('repo-checkout', 'orders', 'proxy');
  has('billing', 'orders', 'HTTP');
  has('billing', 'orders', 'docker compose');
  const cart = s.federation.find(f => f.name === 'mf-cart');
  assert.deepStrictEqual(cart.exposes, ['./basket']);
  assert.strictEqual(cart.used[0].by, 'shop.host');
  assert.ok(s.versions.find(v => v.name === '@acme/ui').differs, 'version drift');
  fs.rmSync(mfs.root, { recursive: true });
  // Libraries opened next to the back-ends: Maven, Gradle and relative imports.
  const boot = (pkg, extra = '') => `package ${pkg};\n${extra}@org.springframework.boot.autoconfigure.SpringBootApplication\npublic class App {}`;
  const mvn = (artifact, deps = '') => `<project>\n<parent><groupId>com.acme</groupId><artifactId>parent</artifactId></parent>\n<artifactId>${artifact}</artifactId>\n<dependencies>\n${deps}</dependencies>\n</project>`;
  const dep = artifact => `<dependency><groupId>com.acme</groupId><artifactId>${artifact}</artifactId><version>1.0</version></dependency>\n`;
  const libs = make({
    'types/pom.xml': mvn('types'),
    'types/src/main/java/com/acme/types/Money.java': 'package com.acme.types;\npublic record Money(long cents) {}',
    'events/build.gradle': "group = 'com.acme'",
    'events/src/main/java/com/acme/events/Paid.java': 'package com.acme.events;\npublic record Paid() {}',
    'pay/pom.xml': mvn('pay', dep('types')),
    'pay/src/main/java/com/acme/pay/App.java': boot('com.acme.pay', 'import com.acme.types.Money;\n'),
    'ship/build.gradle': "dependencies {\n  // implementation 'com.acme:types:1.0'\n  implementation 'com.acme:events:1.0'\n}",
    'ship/src/main/java/com/acme/ship/App.java': boot('com.acme.ship'),
    'kernel/package.json': JSON.stringify({ name: 'kernel' }),
    'kernel/src/index.ts': 'export interface User { id: string }',
    'gateway/package.json': pkg('gateway'),
    'gateway/src/main.ts': "import { User } from '../../kernel/src/index';",
  });
  s = await run(libs.root);
  has('pay', 'types', 'library import');
  has('ship', 'events', 'shared library');
  has('gateway', 'kernel', 'library import');
  assert.ok(!s.connections.some(c => nameOf(c.from) === 'ship' && nameOf(c.to) === 'types'), 'a commented dependency is not one');
  assert.notStrictEqual(s.architecture.type, 'Microservices', 'sharing a library is not calling a service');
  fs.rmSync(libs.root, { recursive: true });
  // React Router framework mode: routes.ts, guards inside layout components and inside pages.
  const framework = make({
  "package.json": "{\"name\":\"rr\",\"scripts\":{\"dev\":\"react-router dev\"},\"dependencies\":{\"react-router\":\"7\"}}",
  "tsconfig.json": "{\"compilerOptions\":{\"jsx\":\"react-jsx\",\"moduleResolution\":\"bundler\",\"module\":\"esnext\",\"baseUrl\":\".\",\"paths\":{\"@ui/*\":[\"src/ui/*\"]}}}",
  "src/ui/app-layout.tsx": "import { Base } from './base';\nimport { Outlet } from 'react-router';\nexport default () => <Base><Outlet /></Base>;",
  "src/ui/base.tsx": "import { AuthGuard, CompanyRoleGuard } from '@ui/guards';\nexport const Base = ({ children }) => (\n  <Providers>\n    <AuthGuard>\n      <CompanyRoleGuard>{children}</CompanyRoleGuard>\n    </AuthGuard>\n  </Providers>\n);",
  "src/ui/guards.tsx": "export const AuthGuard = ({ children }) => children;\nexport const CompanyRoleGuard = ({ children }) => children;",
  "src/ui/types.ts": "export enum Permission { BILLING = 'MANAGE_BILLING' }",
  "src/config/routes.ts": "import { type RouteConfig, index, layout, prefix, route } from '@react-router/dev/routes';\nconst isLocal = process.env.X === 'local';\nexport default [\n  layout('../pages/login-layout.tsx', [...prefix('login', [route('company', '../pages/signin.tsx', [route('forgot', '../pages/forgot.tsx')])])]),\n  layout('../ui/app-layout.tsx', [\n    ...prefix('company', [\n      index('../pages/home.tsx'),\n      route('billing', '../pages/billing.tsx'),\n      route(':id/board', '../pages/board.tsx'),\n    ]),\n  ]),\n  ...(isLocal ? [route('dev', '../pages/dev.tsx')] : []),\n] satisfies RouteConfig;",
  "src/pages/forgot.tsx": "export default () => <div/>;",
  "src/pages/home.tsx": "export default () => <div/>;",
  "src/pages/login-layout.tsx": "import { Outlet } from 'react-router';\nexport default () => <div><Outlet /></div>;",
  "src/pages/dev.tsx": "export default () => <div/>;",
  "src/pages/board.tsx": "import { BoardRoleGuard } from '@ui/board';\nexport default () => <BoardRoleGuard mode=\"recruiter\"><div/></BoardRoleGuard>;",
  "src/pages/billing.tsx": "import { PermissionGuard } from '@ui/permission';\nimport { Permission } from '../ui/types';\nexport default () => (\n  <PermissionGuard permission={Permission.BILLING}>\n    <div />\n  </PermissionGuard>\n);",
  "src/pages/signin.tsx": "export default () => <div/>;"
});
  s = await run(framework.root);
  assert.deepStrictEqual(s.access.pages.map(p => [p.route, p.access, p.perms.join()].join(' ')), [
    '/company authenticated ', '/company/{id}/board restricted recruiter', '/company/billing restricted MANAGE_BILLING',
    '/dev public ', '/login/company public ', '/login/company/forgot public ']);
  fs.rmSync(framework.root, { recursive: true });

  // Permission checks reached through a barrel file are actions of the page that imports them.
  const actions = make({
    'src/router.tsx': "import Users from './pages/users';\nexport const routes = [{ path: '/users', element: <Users /> }];\n",
    'src/pages/users.tsx': "import { UserList } from '../features';\nexport default function Users() { return <UserList />; }\n",
    'src/features/index.ts': "export { UserList } from './user-list';\nexport { Billing } from './billing';\n",
    'src/features/user-list.tsx': "export function UserList() { return <div>{hasPermission('user:delete') && <button onClick={() => removeUser()}>Delete</button>}</div>; }\n",
    'src/features/billing.tsx': "export function Billing() { return <div>{hasPermission('billing:edit') && <button>Edit</button>}</div>; }\n",
  });
  s = await run(actions.root);
  assert.deepStrictEqual(s.access.pages[0].actions.map(a => a.name + ' ' + a.label), ['user:delete Remove user']);
  fs.rmSync(actions.root, { recursive: true });

  // A project's own request helper, with the URL built from constants, grouped by feature and shared.
  const helpers = make({
    'src/features/billing/api/invoices.ts': "export const getInvoices = async (id: number) => {\n  const base = import.meta.env.VITE_MS_BILLING;\n  const url = buildUrlWithParams(`${base}/companies/${id}/invoices`, { page: 1 });\n  return createApiRequest<Invoice[]>(url, 'get');\n};\n",
    'src/shared/apis/domains/users/users.ts': "export function patchLanguage(body: unknown) {\n  const url = `${import.meta.env.VITE_MS_AUTH}/users/language`;\n  return apiRequest({ url, method: 'PATCH', data: body });\n}\n",
  });
  s = await run(helpers.root);
  assert.deepStrictEqual(s.access.calls.map(c => [c.verb, c.url, c.service, c.name, c.area].join(' ')), [
    'GET /companies/{id}/invoices VITE_MS_BILLING getInvoices feature:billing', 'PATCH /users/language VITE_MS_AUTH patchLanguage shared:users']);
  fs.rmSync(helpers.root, { recursive: true });

  // Request and response of each framework, read from the code alone.
  const wire = make({
    'server/package.json': '{"dependencies":{"express":"^4","fastify":"^4","koa":"^2","koa-router":"^12","zod":"^3"}}',
    'server/schemas.ts': "import { z } from 'zod';\nexport const userSchema = z.object({ name: z.string(), age: z.number().optional() });\n",
    'server/controller.ts': "export const createUser = async (req, res) => {\n  const { name } = req.body;\n  const trace = req.headers['x-trace-id'];\n  const sid = req.cookies.sid;\n  res.setHeader('X-Total', '1');\n  res.cookie('session', 'v');\n  res.status(201).json({ id: 1, name });\n};\n",
    'server/app.ts': "import express from 'express';\nimport { createUser } from './controller';\nimport { userSchema } from './schemas';\nconst app = express();\napp.post('/users', validate(userSchema), createUser);\n",
    'server/fast.ts': "import Fastify from 'fastify';\nconst fastify = Fastify();\nfastify.get('/items', { schema: { querystring: { type: 'object', required: ['q'], properties: { q: { type: 'string' } } }, response: { 200: { type: 'array', items: { type: 'string' } } } } }, async () => []);\n",
    'server/koa.ts': "import Router from 'koa-router';\nconst router = new Router();\nrouter.put('/notes/:id', async ctx => {\n  const { title } = ctx.request.body;\n  ctx.set('ETag', 'a');\n  ctx.status = 200;\n  ctx.body = { ok: true };\n});\n",
    'nest/package.json': '{"dependencies":{"@nestjs/common":"^10"}}',
    'nest/src/dto.ts': "export class CreateOrderDto {\n  @IsString() code: string;\n  @IsOptional() note?: string;\n}\nexport interface OrderView { id: number; code: string }\n",
    'nest/src/orders.controller.ts': "import { Body, Controller, Post, Query, Param, Headers, HttpCode, Header } from '@nestjs/common';\nimport { CreateOrderDto, OrderView } from './dto';\n@Controller('orders')\nexport class OrdersController {\n  @Post(':shop')\n  @HttpCode(202)\n  @Header('Cache-Control', 'none')\n  create(@Param('shop') shop: string, @Query('dry') dry: boolean, @Headers('x-tenant') tenant: string, @Body() dto: CreateOrderDto): Promise<OrderView> { return null; }\n}\n",
    'web/package.json': '{"dependencies":{"next":"^14"}}',
    'web/app/api/search/route.ts': "export async function POST(request) {\n  const q = request.nextUrl.searchParams.get('q');\n  const lang = request.headers.get('accept-language');\n  const { filter } = await request.json();\n  return NextResponse.json({ total: 0 }, { status: 201 });\n}\n",
    'java/pom.xml': '<project><artifactId>shop</artifactId></project>',
    'java/src/main/java/a/PetController.java': "package a;\n@RestController\n@RequestMapping(\"/pets\")\npublic class PetController {\n  @PostMapping(value = \"/{id}\", produces = MediaType.APPLICATION_JSON_VALUE)\n  public ResponseEntity<PetView> save(@PathVariable Long id, @RequestParam(required = false) String tag, @RequestHeader(\"X-Client\") String client, @CookieValue(\"sid\") String sid, @RequestBody PetForm form) {\n    return ResponseEntity.created(null).header(\"X-Id\", \"1\").body(null);\n  }\n}\n",
    'java/src/main/java/a/PetForm.java': "package a;\npublic record PetForm(@NotBlank String name, int age) {}\n",
    'java/src/main/java/a/PetView.java': "package a;\npublic class PetView { private Long id; @JsonProperty(\"pet_name\") private String name; @JsonIgnore private String secret; }\n",
  });
  s = await run(wire.root);
  const docOf = (verb, route) => {
    const e = s.access.endpoints.find(x => x.verb === verb && x.route === route);
    assert.ok(e?.doc, verb + ' ' + route + ' in ' + s.access.endpoints.map(x => x.verb + ' ' + x.route));
    const list = x => (x?.fields || []).map(f => f.name + ':' + f.type + (f.required ? '!' : '')).join(',') || x?.type || '';
    return [e.doc.params.filter(p => p.name !== 'Authorization').map(p => p.in + ':' + p.name).sort().join(' '), list(e.doc.body), list(e.doc.response), e.doc.statuses.join(','), e.doc.returns.map(p => p.in + ':' + p.name).sort().join(' ')];
  };
  assert.deepStrictEqual(docOf('POST', '/users'), ['cookie:sid header:Content-Type header:x-trace-id', 'name:string!,age:number', 'id:number,name:unknown', '201', 'cookie:session header:X-Total']);
  assert.deepStrictEqual(docOf('GET', '/items'), ['query:q', '', 'string[]', '200', '']);
  assert.deepStrictEqual(docOf('PUT', '/notes/{id}'), ['header:Content-Type path:id', 'title:unknown', 'ok:boolean', '200', 'header:ETag']);
  assert.deepStrictEqual(docOf('POST', '/orders/{shop}'), ['header:Content-Type header:x-tenant path:shop query:dry', 'code:string!,note:string', 'id:number!,code:string!', '202', 'header:Cache-Control']);
  assert.deepStrictEqual(docOf('POST', '/api/search'), ['header:Content-Type header:accept-language query:q', 'filter:unknown', 'total:number', '201', '']);
  assert.deepStrictEqual(docOf('POST', '/pets/{id}'), ['cookie:sid header:Content-Type header:X-Client path:id query:tag', 'name:String!,age:int!', 'id:Long,pet_name:String', '201', 'header:Content-Type header:X-Id']);
  fs.rmSync(wire.root, { recursive: true });

  // Back-end types in families, from Nest, TypeORM, Prisma, Mongoose and zod.
  const domain = make({
    'api/package.json': '{"dependencies":{"@nestjs/common":"^10","typeorm":"^0.3","@prisma/client":"^5"}}',
    'api/src/users/user.entity.ts': "import { Entity, PrimaryGeneratedColumn, OneToMany } from 'typeorm';\n@Entity()\nexport class User {\n  @PrimaryGeneratedColumn() id: number;\n  @OneToMany(() => Order, o => o.user) orders: Order[];\n}\n",
    'api/src/users/dto/create-user.dto.ts': "export class CreateUserDto {\n  name: string;\n  @IsOptional() nick?: string;\n}\nexport class UserResponse extends CreateUserDto { id: number; }\nexport enum UserStatus { Active = 'a' }\n",
    'api/src/orders/order.schema.ts': "import { Schema } from 'mongoose';\nexport const orderSchema = new Schema({ total: { type: Number, required: true }, user: { type: Schema.Types.ObjectId, ref: 'User' } });\n",
    'api/prisma/schema.prisma': "model Product {\n  id    Int     @id\n  name  String?\n}\n",
  });
  s = await run(domain.root);
  assert.deepStrictEqual(s.access.entities.map(e => [e.family, e.name, e.role, e.fields.map(f => f.name).join()].join(' ')), [
    'Order Order entity total,user', 'Product Product entity id,name', 'User CreateUserDto request name,nick', 'User User entity id,orders', 'User UserResponse response name,nick,id', 'User UserStatus enum Active']);
  assert.strictEqual(s.access.entities.find(e => e.name === 'Product').path, 'api/prisma/schema.prisma');
  fs.rmSync(domain.root, { recursive: true });

  // The screen scripts share one scope in the webview, so a repeated name would blank the panel.
  const media = path.join(__dirname, '..', 'media');
  new (require('vm').Script)(['i18n', 'icons', 'common', 'structure', 'views', 'architecture', 'screens', 'access', 'main'].map(n => fs.readFileSync(path.join(media, n + '.js'), 'utf8')).join(';\n'));

  for (const p of [styles, nextApp, bare]) fs.rmSync(p.root, { recursive: true });
  fs.rmSync(web.root, { recursive: true }); fs.rmSync(spring.root, { recursive: true });
  console.log('analyzer tests passed');
})().catch(e => { console.error(e.message); process.exit(1); });
