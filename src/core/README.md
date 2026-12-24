# `src/core/` — Markdown Rendering Pipeline & Legacy Core

> Parent: [src/](../README.md) · Related: [src/lib/](../lib/README.md) · [src/routes/](../routes/README.md)

Configures the desktop app's `markdown-it` rendering pipeline (`markdown.ts`) and retains historical browser-extension runtime files that are unused by the Tauri desktop shell.

## File Inventory

| File | Status | Responsibility |
|---|---|---|
| `markdown.ts` | **Active** | Configures and exposes the `markdown-it` renderer (default export `initRender`, named export `mdRender`; `src/routes/+page.svelte` imports `mdRender`). |
| `commands.ts`, `data.ts`, `ele.ts`, `event.ts`, `lifecycle.ts`, `plugin.ts`, `storage.ts` | Legacy (unused) | Retained from an earlier browser-extension version of `md-reader`; not imported by the Tauri desktop app. Do not add new desktop functionality to them. |

## Rendering Pipeline Order (`markdown.ts`)

1. **Frontmatter Stripping (`removeFrontmatter`)**: Delegates directly to `parseFrontmatter(content).bodyWithPreservedLines` in [src/lib/frontmatter.ts](../lib/README.md). Replaces the YAML block with an identical number of `\n` characters so `markdown-it` token line maps (`token.map`) match physical 1-based file line numbers.
2. **Core `markdown-it` Options**: `html: true`, `breaks: false`, `linkify: true` (with `fuzzyEmail: true`), `xhtmlOut: true`, `typographer: true`, and `highlight.js` syntax highlighting wrapped in `<pre class="hljs-pre md-reader__code-block">` with an inline SVG copy button (`icon-copy` / `icon-success`).
3. **Built-in Plugins (always enabled)**:
   - `markdown-it-multimd-table` — extended table syntax (colspan/rowspan, headerless tables)
   - `markdownItWikiLinks` (`$lib/wikilinks`) — renders `[[WikiLink]]` as `<a class="md-wikilink" data-wikilink="...">` while skipping code blocks, inline code, and `![[...]]` embeds
   - `markdownItDeferLocalImages` (`$lib/relative-images`) — rewrites relative image `src` attributes (Markdown and raw HTML `<img>`) to `data-local-src` so WebViews do not fire 404 HTTP requests before `loadRelativeImages()` loads local files from disk
4. **Configurable Plugins (`PLUGINS` map, driven by `src/config/md-plugins.ts` & [src/routes/+page.svelte](../routes/README.md))**:
   - `Emoji`, `Sub`, `Sup`, `Ins`, `Abbr`, `Katex`, `Mermaid` (`$lib/mermaid-diagrams`), `Mark`, `Deflist`, `Footnote`, `TaskLists`, `TOC`, `Alert` (`@/plugins/alert`)
5. **Source-Line Mapping (`source_lines` core rule + `fence`/`code_block` renderer wrap)**:
   - Attaches `data-source-start` (1-based) and `data-source-end` attributes to block tokens and `<pre>` code blocks. Used by `scrollToSearchMatch()` and foundational for future line-anchored review annotations.
