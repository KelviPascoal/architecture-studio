# Changelog

## 0.16.0

- New Entities tab: the back-end types grouped by family, with fields, relations and the routes that use them. Java, TypeScript, Prisma, Mongoose, zod and OpenAPI are read.

## 0.15.0

- Every endpoint and API call now opens a request and response page: parameters, headers, cookies, body, response, statuses and who can call it. Nothing is sent.
- Spring, NestJS, Express, Fastify, Koa, Next.js and front-end clients are read. OpenAPI files complete what the code does not say.
- The Markdown export includes these details.

## 0.14.0

- New APIs tab: the APIs the project calls and the ones it exposes, grouped by feature or module, with Markdown export.
- Calls made through the project's own helpers, such as createApiRequest(url, 'get'), are now found.

## 0.13.0

- The Access tab reads React Router framework mode (routes.ts with route, index, layout and prefix), used by Vite micro front-ends.
- Guards placed around the children of a layout component now apply to every page inside it.
- Each page names the roles and permissions it requires, and the actions inside it that need a permission.
- English by default, with Portuguese and Spanish selectable in the header.

## 0.11.1

- Restored the Activity Bar icon, the module list in the side bar, the Pix donation, the user documentation and the "How to Use" command, which 0.11.0 removed by mistake.

## 0.11.0

- Access tab: pages, endpoints, API calls and permissions.
- Services tab: calls, topics, module federation and shared libraries between the projects opened together.
- NestJS, Express, Fastify and Koa back-ends.

## 0.7.1

- Icons for each type of folder and file, from Material Icon Theme.
- Full screen button. Press Esc to leave.
- Compact header: name, tabs and actions in one row.
- Responsive layout for narrow windows and split editors.
- Free layout option in the Dependency Graph.

## 0.5.0

- New architecture diagram, with the identified architecture, evidence and external systems.
- New folder map in the Structure tab, as a list or a connected map.
- Java and Spring Boot analysis: roles, endpoints, services and connections.
- ESLint `import/no-restricted-paths` rules are read and shown as violations.
- Findings appear in the VS Code Problems panel.
- Workspaces with several folders are supported.
- Redesigned Dependency Graph, Validation, Insights and Report tabs, with evidence beside each item.
- Dark and light switch, and Portuguese when VS Code is in Portuguese.
- Saved files are analyzed again automatically.

## 0.3.0

- New icon in the Activity Bar, with the module list, Git changes and suspect imports.
- New tabs: Structure, Dependency Graph, Validation, Insights and Report.
- New commands: Analyze Project and How to Use.
- Pix QR code in the About tab for optional donations.
- New documentation with screenshots.
- Closing the map no longer discards the analysis.
- Fixed list bullets cut off in folder documentation.

## 0.2.2

- First public version: architecture map, Git changes, import diagnostics, folder documentation, Guide and About tabs.
