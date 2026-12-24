# `src/routes/` — Desktop Reader Shell & Orchestration

> Parent: [src/](../README.md) · Related: [src/lib/](../lib/README.md) · [src/lib/components/](../lib/components/README.md) · [src/core/](../core/README.md) · [src-tauri/](../../src-tauri/README.md)

Holds the SvelteKit SPA route files that compose the entire desktop application window.

## Files

| File | Responsibility |
|---|---|
| `+layout.ts` | Disables SSR (`export const ssr = false`) for Tauri static WebView SPA mode. |
| `+layout.svelte` | Imports the global Less stylesheet (`../style/index.less`) and renders `<slot />`. |
| `+page.svelte` | Primary Svelte 5 application shell: sidebar (Explorer/Outline), tab strip, reading toolbar, Workspace Home, article reading column, Knowledge Echoes, Preferences drawer, Global Search (`⌘/Ctrl+K`), and event/IPC lifecycle. |

## Core Flows in `+page.svelte`

### 1. Startup & Persistence (`.settings.dat`)

- Restores user preferences via `@tauri-apps/plugin-store` (`locale`, `localeChosen`, `appTheme`, `appFont`, `customFontInput`, `readingTypography`, `externalEditor`, `maxDepth`, `sidebarWidth`, `showSidebar`, `showFrontmatter`, `sidebarTab`, `folderPath`, `standaloneFilePath`, `recentWorkspaces`, `recentFiles`, `pinnedFiles`, `readingProgress`, `lastSeenAt`, `tabsByWorkspace`, `knowledgeEchoEnabled`, `echoPreferences`, `dailyEchoSelections`, `rediscoveryPreferences`).
- Drains cold-start OS file-open paths immediately via `invoke('drain_pending_open_files')` and listens to `sys-open-file` for warm single-instance / macOS `RunEvent::Opened` handoffs.
- Listens to `tauri://drag-drop` (`onDragDropEvent`) to open dropped `.md/.markdown/.mdx` files as new tabs (or open/link dropped folders).

### 2. Document Rendering & Non-Blocking Loading

- `renderReadingDocument(content)` extracts YAML Frontmatter (`parseFrontmatter`) and compiles Markdown (`mdRender`) while preserving exact 1-based `data-source-start` / `data-source-end` line numbers.
- `loadContent()` mounts `markdownHtml` and `currentFrontmatter`, waits `await tick()`, builds the heading outline (`headers`), and runs anchor (`scrollToFragment`) or search (`scrollToSearchMatch`) jumps immediately. Saved scroll `options.position` restoration (as well as `openSpecificFile()` releasing `navigating = false`) awaits `nextFrame()` (a `requestAnimationFrame` raced with a 48ms timeout so backgrounded macOS WebViews never stall). Relative local images (`loadRelativeImages`) and Mermaid diagrams (`drawDiagrams`) run **asynchronously** so they never block `navigating` or tab actions.
- `openSpecificFile()` wraps `navigating = true` in `try / finally` (`if (request === navigationRequest) navigating = false`) to guarantee tab controls can never deadlock.

### 3. Workspace Scanning & Standalone Mode

- `scanFolder()` recursively walks up to `maxDepth` using `readDir` (never `exists`), skips dot-dirs and heavy build/dependency folders via `shouldIgnoreDirectory()` (`node_modules`, `target`, `dist`, `build`, etc.), enforces `MAX_SCAN_ENTRIES = 1500`, and guards stale async writes with `workspaceScanRequest`.
- `openContainingFolder()` promotes a standalone file's parent directory (`parentDirectory`) into the active workspace atomically—updating `folderPath`, `tabs`, `sidebarTab`, `showSidebar`, and `navigating = false` before awaiting the folder scan—while preserving the current document and `window.scrollY`.

### 4. Capture-Phase Click Delegation (`handleMarkdownClick`)

- Registered on `document` in capture phase (`click` and `auxclick`) to intercept clicks inside `.md-reader__markdown-content` before SvelteKit's router runs:
  1. Code block copy button (`.md-reader__btn--copy`)
  2. `[[WikiLink]]` anchors (`a[data-wikilink]`, with same-folder fallback via `readDir` in standalone mode)
  3. Standard links (`parseReadingLink`: external URLs via `openUrl`, `#anchors` via `scrollToFragment`, relative `.md` links in current or new tab on `⌘/Ctrl`/middle-click)
  4. Non-linked `<img>` and rendered `.mermaid-diagram` clicks → `MediaLightbox`

## Layout & Isolation Invariants

- **`.reading-article-column` Grid Wrapper**: Inside `.reading-shell`, the left column (`.single-reading-guide`, `<DocumentMetaBar>`, `.md-reader__markdown-content`) is wrapped in `.reading-article-column` so `.reading-shell--with-echo`'s 2-column CSS grid (`minmax(0, 1fr) 278px`) always has at most two direct grid children. `.reading-shell--with-echo :global(.doc-meta-wrap)` externally overrides `DocumentMetaBar`'s horizontal padding to `36px`.
- **Article DOM Isolation**: `<DocumentMetaBar>` sits outside `.md-reader__markdown-content` so rich-text clipboard copy (`articleHtmlForClipboard`), in-page find (`applyInPageHighlights`), heading TOC extraction, and image/Mermaid selectors only operate on article content.
- **Tauri FS Capability Gotcha**: Never call `exists()` on arbitrary user directories—[src-tauri/capabilities/default.json](../../src-tauri/README.md#platform--security-invariants) grants `fs:allow-read-dir` on `**`, not `fs:allow-exists`. Validate directory access with `readDir(path)`.
