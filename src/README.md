# `src/` — Frontend Application Architecture

> Parent: [Repository README](../README.md) · Related: [src-tauri/](../src-tauri/README.md) · [tests/](../tests/README.md)

Pyrus (知返) frontend built with **Svelte 5 (Runes)**, **SvelteKit (`adapter-static`, SPA mode `ssr = false`)**, **Vite 6**, **Less**, and **Tauri 2 JS APIs**.

## Directory Map

| Path | Role | Documentation |
|---|---|---|
| `src/routes/` | Single-page desktop reader shell (`+layout.ts`, `+layout.svelte`, `+page.svelte`), Tauri IPC & plugin orchestration, workspace/tab state | [routes/README.md](./routes/README.md) |
| `src/lib/` | Pure, testable TypeScript domain modules (zero DOM/Tauri dependencies where possible) plus Svelte 5 i18n state | [lib/README.md](./lib/README.md) |
| `src/lib/components/` | Extracted modular Svelte 5 UI components (`DocumentMetaBar`, `FindBar`, `MediaLightbox`, `TabContextMenu`, `WorkspaceSwitcher`) | [lib/components/README.md](./lib/components/README.md) |
| `src/core/` | `markdown-it` rendering pipeline (`markdown.ts`) plus legacy browser-extension modules | [core/README.md](./core/README.md) |
| `src/style/` | 5-theme CSS variable tokens (`variable.less`), reading typography overrides, and `@media print` PDF stylesheet (`index.less`) | [style/README.md](./style/README.md) |
| `src/config/` | `markdown-it` plugin list (`md-plugins.ts`), DOM class constants (`class-name.ts`), and legacy extension theme/i18n configs (`page-themes.ts`, `i18n/`) | — |
| `src/plugins/` | Custom `markdown-it` alert/callout container plugin (`alert.ts`, wrapping `@mdit/plugin-alert` + `markdown-it-container`) and legacy browser-extension DOM plugins (`block-copy.ts`, `img-viewer.ts`, `index.ts`) | — |
| `src/shared/` | Legacy browser-extension helper utilities (`index.ts`) | — |
| `src/images/` | Static SVG/PNG icons and legacy browser-extension store badges | — |
| `src/app.html` | SvelteKit HTML shell entry | — |

## Architectural Principles

1. **Read-First & Zero-Migration**: The frontend never mutates user Markdown files or writes hidden folders (like `.obsidian`) into user directories. All app state persists in Tauri's `.settings.dat` (`@tauri-apps/plugin-store`).
2. **Pure Logic in `src/lib/`, Orchestration in `src/routes/+page.svelte`**: New business logic goes into standalone `.ts` modules under `src/lib/` that run directly under `node --test` without a bundler or browser. New UI surfaces go into `src/lib/components/`.
3. **Cross-Platform Awareness**: Windows accounts for the majority of desktop users (and lacks macOS's native top menu bar). Keyboard shortcuts (`Mod+...`), file paths (`/` and `\`), and menus must work symmetrically across macOS, Windows, and Linux.
4. **Legacy Browser-Extension Files**: Several files under `src/core/` (other than `markdown.ts`), `src/config/i18n/`, `src/plugins/` (other than `alert.ts`), and `src/shared/` remain from an earlier browser-extension origin. They generate pre-existing `svelte-check` warnings; keep new code cleanly typed with zero diagnostics on modified/new modules.
