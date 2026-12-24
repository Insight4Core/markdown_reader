# `src/lib/` — Pure Domain Modules & Shared State

> Parent: [src/](../README.md) · Children: [components/](./components/README.md) · Related: [tests/](../../tests/README.md) · [src/core/](../core/README.md)

Contains cohesive TypeScript modules extracted from `+page.svelte`, alongside extracted Svelte 5 UI components under [components/](./components/README.md). Pure modules have **zero Tauri or DOM runtime dependencies** so they run directly under Node's native test runner (`node --test tests/*.test.mjs`).

## Module Inventory

### Pure Logic Modules (Node-Testable)

| File | Key Exports | Responsibility |
|---|---|---|
| `frontmatter.ts` | `parseFrontmatter`, `DocumentFrontmatter`, `FrontmatterEntry`, `FrontmatterParseResult` | Parses top-of-file YAML Frontmatter (scalars, inline/multiline arrays, UTF-8 BOM, `---`/`...` closers) while replacing the consumed block with an equal count of `\n` characters so `data-source-start`/`data-source-end` line numbers stay exact. |
| `wikilinks.ts` | `parseWikiLinkTarget`, `markdownItWikiLinks`, `resolveWikiLink` | `markdown-it` inline rule (`before('link')`) for `[[Note]]`, `[[folder/Note]]`, `[[Note\|Alias]]`, `[[Note#Heading]]`, `[[#Heading]]` (skipping code blocks, inline code, `![[...]]`, and `\[[...]]`) plus deterministic target resolution (same-folder > shortest path > lexical). |
| `relative-images.ts` | `isRelativeImageSrc`, `deferRelativeHtmlImages`, `markdownItDeferLocalImages` | Moves relative image `src` attributes (Markdown and raw HTML `<img>`) to `data-local-src` during render so WebViews never emit spurious `[404] GET` requests before Tauri FS loads local images. |
| `workspace-paths.ts` | `parentDirectory`, `normalizePathSlashes`, `resolveNormalizedPath`, `shouldIgnoreDirectory` | Cross-platform POSIX/Windows/UNC parent directory extraction, normalized path resolution, and heavy build/dependency directory ignore list (`node_modules`, `target`, `dist`, `build`, `__pycache__`, `venv`, etc.). |
| `reading-links.ts` | `parseReadingLink`, `decodeLinkPart`, `fragmentCandidates` | Classifies link hrefs (`external`, `anchor`, `markdown`, `unsupported`) before percent-decoding; generates literal, decoded, URI-encoded, and lowercase-hyphenated slug heading ID candidates. |
| `reading-presentation.ts` | `readingPercent`, `unfinishedDocuments`, `groupSearchHits`, `splitSearchTerms`, `highlightParts`, `documentContext`, `documentLocation`, `changeStatus` | Pure view helpers: reading progress percentages, search hit grouping by full path, safe literal multi-term `<mark>` token splitting (no HTML string construction), workspace breadcrumb formatting, and recent-change badge states. |
| `reading-typography.ts` | `DEFAULT_TYPOGRAPHY`, `FONT_SIZE_MIN` (14), `FONT_SIZE_MAX` (32), `WIDTH_PRESETS`, `LINE_HEIGHT_PRESETS`, `normalizeTypography`, `isDefaultTypography`, `typographyCssVars` | Validates reading typography preferences and maps width presets to reading-area container-relative `cqi` CSS custom properties (`--reader-font-size`, `--reader-max-width`, `--reader-shell-width`, `--reader-line-height` against `container-name: reading-area`). |
| `tabs.ts` | `createTab`, `tabPath`, `findTabShowing`, `insertAfter`, `closeTab`, `cycleTab`, `tabByNumber`, `trimHistory`, `restoreTabs`, `tabBatchAvailability`, `closeOtherTabs`, `closeTabsToRight`, `closeTabsToLeft`, `closeAllTabs`, `cloneTabSet`, `pushTabUndo`, `popTabUndo`, `clampMenuPosition` | Immutable tab-bar state transitions, per-tab history capping (`HISTORY_LIMIT = 30`, `TAB_LIMIT = 30`), batch close operations, 10-step session undo stack (`TAB_UNDO_LIMIT = 10`), and viewport-clamped context menu positioning. |
| `recent-workspaces.ts` | `RECENT_WORKSPACES_LIMIT` (8), `normalizeWorkspacePath`, `workspaceDisplayName`, `workspaceParentPath`, `recordRecentWorkspace`, `removeRecentWorkspace`, `restoreRecentWorkspaces` | Deduplicated MRU list of up to 8 recent local folders with Windows/POSIX normalization; `restoreRecentWorkspaces` validates a saved list and prepends the active folder (legacy `tabsByWorkspace` keys are supplied by `+page.svelte`). |
| `media-lightbox.ts` | `LIGHTBOX_ZOOM_MIN` (0.5), `LIGHTBOX_ZOOM_MAX` (4.0), `LIGHTBOX_ZOOM_STEP` (0.25), `clampZoom`, `stepZoom`, `formatZoomPercent`, `shouldOpenImageLightbox`, `scopeSvgIds` | Zoom math, linked-image exclusion, and SVG `id` / `url(#...)` scoping so cloned Mermaid SVGs never collide with in-article SVG defs. |
| `locale.ts` | `AppLocale`, `languageForLocale`, `resolveLocale` | Deterministic system-language resolution (`zh` vs `en`), preserving explicit user choice while migrating legacy auto-detected settings. |

### Hybrid & DOM Runtime Modules

| File | Key Exports | Responsibility |
|---|---|---|
| `in-page-find.ts` | Pure (Node-tested): `findMatchRanges`, `nextMatchIndex`, `sanitizeFindSeed`; DOM-dependent: `clearInPageHighlights`, `applyInPageHighlights`, `setActiveHighlight` | Case-insensitive range matching & wrap-around indexing plus DOM `TreeWalker` `<mark class="in-page-find">` highlighting. `SKIP_ANCESTOR_SELECTOR` skips `script`, `style`, `noscript`, `svg`, `.mermaid-diagram`, `.katex-mathml`, `button`, `.md-reader__btn`, and `.sr-only` so diagrams and hidden KaTeX MathML duplicates are never highlighted. |
| `i18n.svelte.ts` | `translations`, `i18nState`, `t`, `systemLanguageTag`, `detectSystemLanguage` | Reactive Svelte 5 `$state` locale store and complete `zh` / `en` UI string dictionary. |
| `export-document.ts` | `articleHtmlForClipboard` | Clones `.md-reader__markdown-content`, strips UI-only controls/highlights, rasterizes Mermaid SVGs for rich-text targets, and returns clean clipboard HTML. |
| `mermaid-diagrams.ts` | `markdownItMermaid`, `renderMermaidDiagrams` | Captures ` ```mermaid ` fences during render and lazily imports `mermaid` to draw theme-matched SVG diagrams (plus print-friendly variants) after mount. |

## Conventions

- **No Cross-Module `.ts` Extension Imports**: Keep pure modules self-contained or avoid `.ts` file extensions in internal imports so both `node --test` and `svelte-check` (`moduleResolution: "bundler"`) pass with zero diagnostics.
- **No Raw HTML Construction for User Text**: Search highlighting (`highlightParts`) returns `{ text, matched }[]` tuples rendered via Svelte `{#each}` + `<mark>`, preventing XSS.
