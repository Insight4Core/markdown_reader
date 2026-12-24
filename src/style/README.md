# `src/style/` — Themes, Typography & Print Stylesheets

> Parent: [src/](../README.md) · Related: [src/lib/components/](../lib/components/README.md) · [src-tauri/](../../src-tauri/README.md)

Global Less stylesheets imported by `src/routes/+layout.svelte` and `src/routes/+page.svelte`.

## Files

| File | Responsibility |
|---|---|
| `variable.less` | Imports `@md-reader/theme` and defines the 5 theme palette mixins (`.light()`, `.dark()`, `.theme-newsprint()`, `.theme-terminal()`, `.theme-glass()`, each invoking `@md-reader/theme`'s `.hljs-light()`/`.hljs-dark()` and `.highlight()` mixins), the `.scrollbar()` mixin, and the `@media print` light-paper token override. |
| `index.less` | Core layout and article styles (`.md-reader__side`, `.md-reader__body`, `.md-reader__markdown-content`), typography overrides, `a.md-wikilink`, `mark.in-page-find`, code-block copy buttons, Mermaid diagram screen/paper switching, drag-drop overlay, and the full `@media print` stylesheet. |

## Critical Invariants (Do Not Break)

1. **`@md-reader/theme` Override Ordering**:
   - Inside `.md-reader__markdown-content`, `.theme()` (from `@md-reader/theme`) sets fixed `font-size: 16px` and `line-height: 1.5` as well as fixed `px`/`rem` sizes on headings and code blocks.
   - Custom reading typography rules (`font-size: var(--reader-font-size, 16px)`, `line-height: var(--reader-line-height, 1.65)`, `em` heading scales, `inherit` paragraph/list/table sizes, and `0.88em` code scale) **must remain declared AFTER `.theme()`** so user font-size (`14–32px`) and line-height controls take effect.
2. **Theme Selector Scoping (`data-md-reader-theme`)**:
   - Themes are applied via `<html data-md-reader-theme="...">` matching both `.md-reader` and `body` in `variable.less` (ensuring `newsprint` warm paper background and dark themes propagate cleanly).
3. **Cross-Layer Print Margin Contract (`16mm 15mm`)**:
   - `@page { margin: 16mm 15mm; }` in `index.less` **must stay identical** to `PRINT_MARGIN_TOP_BOTTOM_MM = 16.0` and `PRINT_MARGIN_LEFT_RIGHT_MM = 15.0` in [src-tauri/src/lib.rs](../../src-tauri/README.md#registered-tauri-commands-srclibrs). On macOS WebKit, mismatched margins cause page-count miscalculation and silently drop trailing content from exported PDFs.
4. **Print Isolation**:
   - `@media print` forces white paper (`.light()`, `--color-bg: #fff`, `color-scheme: light`), disables CSS transitions (preventing dark-to-light mid-transition captures), swaps Mermaid `.mermaid-diagram__screen` → `.mermaid-diagram__paper`, strips temporary `.in-page-find` highlights, hides all app chrome/overlays, keeps headings/images/diagrams/KaTeX/table rows (`tr`) intact with `break-inside: avoid`, and lets multi-page tables span pages cleanly with repeating headers (`thead { display: table-header-group; }`).
