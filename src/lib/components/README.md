# `src/lib/components/` — Modular Svelte 5 UI Components

> Parent: [src/lib/](../README.md) · [src/](../../README.md) · Related: [src/routes/](../../routes/README.md) · [src/style/](../../style/README.md)

Self-contained UI components using Svelte 5 Runes (`$props`, `$state`, `$derived`, `$effect`, `$bindable`), existing CSS theme variables, and full `zh` / `en` i18n parity.

## Component Inventory

| Component | Props / Exports | Purpose & Behavior |
|---|---|---|
| `DocumentMetaBar.svelte` | `meta: DocumentFrontmatter` | Quiet editorial card above `.md-reader__markdown-content` displaying Frontmatter `status` pill, `category`, `author`, `date`, `updated`, `description`, `#tags`, and extra/alias properties (auto-collapsed past 3 entries with expand/collapse toggle). Sets `70px` horizontal padding (`28px` at `<= 760px`) via `.doc-meta-wrap`; when Knowledge Echo is open beside the article, `src/routes/+page.svelte` externally overrides padding to `36px` via `.reading-shell--with-echo :global(.doc-meta-wrap)` (**do not rename `.doc-meta-wrap` without updating `+page.svelte`**). Hides toggle button in `@media print`. |
| `FindBar.svelte` | `open`, `$bindable query`, `currentIndex`, `matchCount`, `reducedMotion?`, `hasTabs?`, `onQueryChange`, `onNext`, `onPrev`, `onClose`; exports `focusInput(selectAll?)` | Floating in-page search bar (`⌘/Ctrl+F`) supporting `Enter` / `Shift+Enter` wrap-around navigation, IME composition guard (`event.isComposing`), `Escape` dismissal, and `N / M` match counter. |
| `MediaLightbox.svelte` | `item: LightboxItem \| null`, `onClose`; exports `LightboxItem` | Native `<dialog>` (`showModal()`) viewer for non-linked images and rendered Mermaid SVGs. Supports zoom (`50%–400%`), pan when zoomed, reset, keyboard shortcuts, and a pure white/black backdrop toggle (`darkImageBg`) so transparent PNGs stay legible in both light and dark themes. |
| `TabContextMenu.svelte` | `open`, `x`, `y`, `showCloseSingle?`, `canCloseOther`, `canCloseLeft`, `canCloseRight`, `canCloseAll`, `canReopen`, `isMac?`, `reducedMotion?`, action callbacks | Viewport-clamped (`clampMenuPosition`) context and overflow (`⋯`) menu for batch tab operations (Close Tab, Close Other, Close Right, Close Left, Reopen Closed Tab, Close All) with `role="menu"` / `role="menuitem"` keyboard accessibility. |
| `WorkspaceSwitcher.svelte` | `folderPath`, `workspaceName`, `recentWorkspaces`, `$bindable open`, `reducedMotion?`, `onGoHome`, `onSelectWorkspace`, `onRemoveWorkspace`, `onOpenFolder`, `onNewWorkspace` | Sidebar header brand button (navigates to Workspace Home, or triggers Open Folder in standalone mode) plus MRU dropdown switcher for up to 8 recent local folders with per-entry removal. |

## Component Guidelines

- Style exclusively with CSS variables from [src/style/variable.less](../../style/README.md) so every component works across all 5 themes (`light`, `dark`, `newsprint`, `terminal`, `glass`).
- Respect `reducedMotion` on Svelte transitions (`duration: reducedMotion ? 0 : ...`).
- Keep interactive overlays (menus, find bar, dialogs) hidden or cleanly styled under `@media print` in [src/style/index.less](../../style/README.md).
