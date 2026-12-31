# Architecture Studio

VS Code extension for visual analysis of project architecture.

**Status: v0.3.0.** Tabs: Architecture, Structure, Dependency Graph, Validation, Insights, Report, Guide, About. Folder docs from `folder/folder.md`. The images in `docs/screens` are design mockups, not this version.

## How it works
1. `src/extension.ts` opens the page and reads Git status from the built-in Git extension.
2. `src/worker.ts` runs `src/analyzer.ts` off the extension host when you click Analyze Project.
3. `src/analyzer.ts` reads TS/JS imports with the TypeScript compiler and groups files into modules.
4. `media/main.js` and `media/views.js` draw the tabs; clicking a file opens it in the editor.

## Build and install
    npm install
    npm test
    npm run package
    code --install-extension architecture-studio-0.3.0.vsix

Then open a project and run **Architecture Studio: Open** from the Command Palette.

## Not in v0.3
Java, modal editor, incremental analysis,
reading ESLint rules (so every import diagnostic is "suspect", not "violation").

## Requirements
- Show only what the code proves; never invent connections or components.
- Views: Architecture, Structure, Dependency Graph, Validation, Insights, Report, About.
- React/TypeScript and Java Spring Boot first, general support after.
- Keep the diagnostics (for example, imports from another feature) in every view that shows code.
- Git overlay: unstaged changes in green, staged in blue; new and modified are distinct.
- Expand modules to files and open them in the VS Code editor (tab first, modal later).
- Folder docs: `folder/folder.md`, summary on hover, full text on click.
- All UI text in English. Dark and light themes.
- Free, with optional donations (Pix and GitHub Sponsors).
- Light on memory: analyze on demand, off the extension host, cancellable, incremental.

Original V1 spec (Portuguese): `docs/spec-v1.pt-BR.md`. Later decisions above take precedence.

Mockup icons: Material Icon Theme (MIT).
License: MIT. Created by Kelvi Pascoal.

Contact: [GitHub](https://github.com/KelviPascoal) | [LinkedIn](https://www.linkedin.com/in/kelvi-pascoal-57a315215/)
