# Architecture Studio

See your TypeScript, JavaScript or Java (Spring Boot) project **by module** instead of by folder: which files belong together, what changed in Git, and which imports cross a boundary they probably should not.

![The module list in the side bar and the architecture diagram](docs/images/map.png)

## How to use

1. **Open your project folder** in VS Code (**File > Open Folder**).
2. **Click the Architecture Studio icon** in the Activity Bar, on the left side of VS Code.
3. **Click Analyze Project.** The module list fills the side bar and the map opens in a tab.
4. **Click a module** to see its files, then **click a file** to open it.

![The Architecture Studio side bar before the first analysis](docs/images/start.png)

After the first analysis, saved files are analyzed again while the map or the module list is visible. Git colors update on their own.

> **Tip:** drag the icon up or down in the Activity Bar to choose its position. If you do not see it, right-click the Activity Bar and check **Architecture Studio**.

## Features

### Modules in the side bar
Every module with its number of files, suspect imports and Git changes. Expand a module to browse and open its files. The buttons at the top open the map, analyze again and show the guide.

### Architecture diagram
The identified architecture, with its reasons and confidence, and the layers, modules and external systems drawn from your imports. Click a block to see its evidence, documentation and files. **Modules and files** shows the same modules as a list.

The borders and labels show where the work is happening:

| You see | It means |
| --- | --- |
| Green, `changed` | Changed, not staged |
| Blue, `staged` | Staged for the next commit |
| `N`, `M`, `D` | New, modified, deleted |
| Yellow, `suspect` | An import crosses a common boundary |
| Red, `violation` | An import breaks an ESLint rule of your project |

Use **Full screen** to give the drawing the whole window, and `Esc` to leave. The layout adapts to narrow windows and split editors.

### Import diagnostics
A **suspect** label appears when one feature imports from another, a feature imports from `app` or `pages`, or shared code imports from a feature. Clicking the file opens it at that line.

These are common conventions, not rules declared by your project. Treat them as something to check, not as errors.

If your ESLint configuration has `import/no-restricted-paths` zones, imports that break them appear as a **violation**. All findings also appear in the VS Code **Problems** panel.

### Java and Spring Boot
Roles such as controller, service and repository come from annotations. A controller that uses a repository, or a service that uses a controller, is marked as suspect. Services are found by their build files, and the connections between them by configuration, Feign clients and URLs.

### More views of the same analysis

| Tab | What it shows |
| --- | --- |
| **Structure** | All folders and files, as a list or a connected map, with an icon for each type. **Changes only** shows what you are about to commit |
| **Dependency Graph** | Which modules import which, in columns or a free layout. Click a module to isolate it |
| **Validation** | Rule violations, boundary imports, cycles and unresolved imports, each with its evidence |
| **Insights** | Counts from your files, Spring endpoints and external packages |
| **Report** | The predominant architecture, patterns found and points to review. Exports to Markdown |

![The dependency graph, with suspect imports in dashed amber](docs/images/graph.png)

### Folder documentation
Create a Markdown file with the same name as its folder, such as `src/features/cart/cart.md`, and analyze again. Click the module in the diagram to read the summary, then **Read documentation** to read everything.

![Folder documentation opened from the map](docs/images/docs.png)

## Access and Services

- **Access**: pages, endpoints, API calls and permissions, each with the line that proves it. Read statically from React Router, Next.js, Angular, Vue Router, Spring Security, JAX-RS, OpenAPI, NestJS, Express, Fastify and Koa. What cannot be proven is shown as *Not determined*, never as public. Rules kept in a database, a gateway or custom filters, Angular template checks and Kotlin are not read.
- **Services**: calls between services, Kafka/RabbitMQ/JMS topics, micro front-end remotes and objects repeated across services, drawn as a map.
- Custom guard names: `.architecture-studio.json` at the root, `{"guards": ["MyGuard"]}`.

## Several repositories together

Put the repositories in one folder (or a multi-root workspace) and open it. Links come from module federation (remotes, exposed modules and `import('remote/module')`), internal libraries and their versions, addresses, ports and proxies written in code and configuration, `.env.example` files, Feign, gateway routes, queues and docker compose. Real `.env` files are not read. Git worktrees are skipped.

Lines on the map: blue is a service or micro front-end connection, purple is a library imported in the code, dotted purple is a library installed with no import found.

## How modules are found

| Path | Module |
| --- | --- |
| `src/features/cart/cart-store.ts` | `features/cart` |
| `src/shared/http.ts` | `shared` |
| `apps/web/src/features/cart/cart-store.ts` | `apps/web:features/cart` |

Projects without a `features` folder also work: files are grouped by folder, with fewer diagnostics.

## Commands

Open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on macOS) and type "Architecture Studio":

| Command | What it does |
| --- | --- |
| `Architecture Studio: Analyze Project` | Analyzes the project and opens the map |
| `Architecture Studio: Open Map` | Opens the map |
| `Architecture Studio: How to Use` | Opens the built-in guide |

## Requirements

- VS Code 1.85 or later.
- A project with TypeScript, JavaScript or Java files.
- Git is optional, and only needed for the Git colors.

## Current limits

- Of the ESLint rules, only `import/no-restricted-paths` is read.
- The map is in English, or in Portuguese when VS Code is in Portuguese. The side bar and commands are in English.
- Patterns in the Report tab come from folder names and imports. They are hints, not a grade.

## Troubleshooting

- **No files found:** open the folder that contains your code.
- **No Git colors:** check that the folder is a Git repository.
- **Many unresolved imports:** check the path aliases in your `tsconfig.json`, or generated Java code.

## Privacy

Your code is analyzed on your machine. This extension sends nothing anywhere.

## Support and feedback

Found a problem or have an idea? [Open an issue](https://github.com/KelviPascoal/architecture-studio/issues).

Every feature is free. If you want to support the project, the **About** tab has a Pix QR code (Brazil).

Created by Kelvi Pascoal: [GitHub](https://github.com/KelviPascoal) | [LinkedIn](https://www.linkedin.com/in/kelvi-pascoal-57a315215/)

## Development

    npm ci
    npm test
    npm run check
    npm run package

`src/extension.ts` has the VS Code integration, `src/analyzer.ts` runs in a worker (the TypeScript compiler reads TS/JS and tree-sitter reads Java), and the files in `media/` draw the tabs. After a build, `node test/e2e.js <project folder>` runs the built extension against a project. See also the [product requirements](docs/requirements.md).

## Credits

File and folder icons from [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

License: [MIT](LICENSE)
