# `tests/` — Automated Unit Test Suite

> Parent: [Repository README](../README.md) · Related: [src/lib/](../src/lib/README.md) · [src-tauri/](../src-tauri/README.md)

Frontend pure-logic and static website tests executed directly by **Node's built-in test runner** (`node:test`) with native TypeScript execution (no Vitest/Jest build step required).

## Test Inventory

| Test File | Module Under Test | Key Coverage |
|---|---|---|
| `frontmatter.test.mjs` | `src/lib/frontmatter.ts` | Scalar/inline-array/multiline-array YAML parsing, UTF-8 BOM, `...` closer, malformed-line degradation, and exact newline count preservation for `data-source-start`. |
| `in-page-find.test.mjs` | `src/lib/in-page-find.ts` | Case-insensitive ASCII/CJK/regex-special match ranges, wrap-around indexing, and selection seed sanitization. |
| `locale.test.mjs` | `src/lib/locale.ts` | System-language `zh`/`en` auto-detection, explicit user override persistence, and legacy auto-detected locale migration. |
| `media-lightbox.test.mjs` | `src/lib/media-lightbox.ts` | Zoom clamping/stepping/percentage formatting, linked-image exclusion, and SVG `id` / `url(#...)` scoping. |
| `reading-links.test.mjs` | `src/lib/reading-links.ts` | Scheme classification before percent-decoding, local `file://` & Windows drive paths, malformed percent encodings, and literal/encoded/slug heading fragment candidates. |
| `reading-presentation.test.mjs` | `src/lib/reading-presentation.ts` | Reading progress filtering, full-path search hit grouping, multi-term literal `<mark>` highlighting (CJK, regex metacharacters, longest-first overlap), workspace context/location, and recent-change badge statuses. |
| `reading-typography.test.mjs` | `src/lib/reading-typography.ts` | Font-size clamping (`14–32px`), default detection, and reading-area container-relative `cqi` CSS variable generation (`container-name: reading-area`). |
| `recent-workspaces.test.mjs` | `src/lib/recent-workspaces.ts` | Path normalization, MRU deduplication & 8-item cap, entry removal, and saved-list restoration. |
| `relative-images.test.mjs` | `src/lib/relative-images.ts` | Relative vs external/data/root image classification, Markdown & raw HTML `<img>` `src` → `data-local-src` deferral, and fenced code-block preservation. |
| `tabs.test.mjs` | `src/lib/tabs.ts` | Tab creation/insertion/closing/cycling/`⌘9`, history trimming, saved tab restoration, batch close (`other`/`left`/`right`/`all`), 10-entry LIFO undo stack, and menu viewport clamping. |
| `website-analytics.test.mjs` | `docs/assets/analytics.js`, `docs/assets/release-downloads.js` | Windows/macOS installer download attribution, exclusion of signatures/metadata/unrelated links, dynamic GitHub release link refresh, and outage fallback. |
| `wikilinks.test.mjs` | `src/lib/wikilinks.ts` | All 6 `[[WikiLink]]` forms, `markdown-it` rendering while skipping code blocks/inline code/`![[...]]`/`\[[...]]`, and resolution priority (anchor, folder path, same-folder > shortest path > lexical, missing). |
| `workspace-paths.test.mjs` | `src/lib/workspace-paths.ts` | POSIX, Windows drive, and UNC `parentDirectory`, normalized relative path resolution, and `shouldIgnoreDirectory` (`node_modules`, `target`, `dist`, dot-dirs, etc.). |

## Running Tests

```bash
# Run all frontend & website unit tests
node --test tests/*.test.mjs

# Run Rust backend unit tests alongside (see ../src-tauri/README.md)
cd src-tauri && cargo test --offline
```
