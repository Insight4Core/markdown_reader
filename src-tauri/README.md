# `src-tauri/` — Tauri 2 Rust Backend & Native Desktop Shell

> Parent: [Repository README](../README.md) · Related: [src/routes/](../src/routes/README.md) · [src/style/](../src/style/README.md) · [tests/](../tests/README.md)

Native desktop host built with **Tauri 2**, **Rust (2021 edition)**, `ignore` (`.gitignore`-aware directory walker), and `rayon` (data-parallel indexing & search).

## Directory & File Inventory

| File | Responsibility |
|---|---|
| `src/main.rs` | Thin binary entry point calling `tauri_app_lib::run()` (sets `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]` to hide console window on Windows release builds). |
| `src/lib.rs` | All Tauri commands, Rust-side search/echo/recent-changes engines, external editor handoff, single-instance & macOS file-open queue, macOS native menu & print integration, and Rust unit tests (`cargo test`). |
| `Cargo.toml` | Rust dependencies including desktop-only `tauri-plugin-updater` & `tauri-plugin-single-instance`, and macOS-only `objc2-app-kit` / `objc2-web-kit` for native printing. |
| `tauri.conf.json` | App metadata (`productName: "Pyrus"`, bundle version, updater pubkey & endpoint, `.md`/`.markdown`/`.mdx` file associations, Vite dev/build hooks). |
| `capabilities/default.json` | Main window plugin permissions (see [Platform & Security Invariants](#platform--security-invariants)). |
| `capabilities/desktop.json` | Desktop-only `updater:default` capability (`macOS`, `windows`, `linux`). |
| `build.rs` | Standard `tauri_build::build()`. |

## Registered Tauri Commands (`src/lib.rs`)

| Command | Purpose |
|---|---|
| `search_content(root_paths, query)` | Parallel (`rayon`) multi-term **AND** full-text search across all linked sources. Tokenizes unique lowercased terms (`tokenize_search_query`), enforces document-level AND across filename + body plain text (`search_document_content`), selects up to 3 representative lines per file, and ranks by 5 tiers (`rank_search_hits`: filename exact/prefix all-terms > filename all-terms > filename partial > single-line all-terms > cross-line AND), capped at 100 hits. |
| `find_knowledge_echoes(root_paths, current_file, limit)` | On-device TF-IDF-style semantic similarity (English & CJK bigrams via `tokenize`) with mtime/size-keyed `KNOWLEDGE_CACHE`, surfacing up to `limit` related notes with prose-first excerpts (`best_snippet`). |
| `recent_markdown_changes(root_paths, since_ms, limit)` | Runs directory walk on `spawn_blocking` and returns Markdown files modified after `since_ms`, newest first. |
| `drain_pending_open_files()` | Drains cold-start CLI/macOS `RunEvent::Opened` file paths queued before frontend mount (`PENDING_OPEN_FILES`) and flips readiness so subsequent warm handoffs emit `sys-open-file` immediately. |
| `open_file_externally(app, path, editor)` | Validates target is an existing Markdown file (`validate_markdown_file_path`), then launches either system default opener or a configured custom editor (`launch_with_custom_editor`: CLI PATH lookup + macOS app aliases such as `code` → `Visual Studio Code`, `cursor` → `Cursor`, checking exit status). |
| `reveal_file_in_manager(app, path)` | Validates Markdown file path and highlights it in Finder / Explorer / Linux file manager. |
| `print_document(webview)` | Triggers native OS print sheet ("Save as PDF"). On macOS, uses `objc2-app-kit` / `objc2-web-kit` (`macos_print::run`) with `PRINT_MARGIN_TOP_BOTTOM_MM = 16.0` and `PRINT_MARGIN_LEFT_RIGHT_MM = 15.0` to match `@page` in [src/style/index.less](../src/style/README.md#critical-invariants-do-not-break). |
| `greet(name)` | Default template command (unused in production UI). |

## Platform & Security Invariants

1. **Directory Filtering (`markdown_files`)**: Uses `ignore::WalkBuilder` with `.hidden(true)`, `.git_ignore(true)`, and an explicit `is_ignored_dir_name` filter (`node_modules`, `target`, `dist`, `build`, `out`, `coverage`, `__pycache__`, `venv`, `vendor`, `pods`, `deriveddata`, `bower_components`) so non-git code workspaces never stall search or echoes.
2. **Single-Instance & File Handoff**: `tauri-plugin-single-instance` intercepts second launches, decodes `file://` URLs and resolves relative paths via `extract_open_file_args`, delivers them via `deliver_open_files`, and focuses the main window. On macOS, `RunEvent::Opened` handles Finder double-clicks and Open With.
3. **macOS Menu Override (`macos_menu`)**: Replaces Tauri's default `⌘W` → Close Window binding with `menu://new-tab` (`⌘T`), `menu://reopen-tab` (`⇧⌘T`), `menu://close-tab` (`⌘W`), and moves Close Window to `⇧⌘W`. Windows/Linux handle these shortcuts in `+page.svelte` keydown listeners.
4. **FS Capability Gotcha (`capabilities/default.json`)**: `fs:allow-read-dir`, `fs:allow-read-text-file`, `fs:allow-read-file`, `fs:allow-watch`, `fs:allow-mkdir`, and `fs:allow-write-text-file` allow `**`. **`fs:allow-exists` is NOT granted on `**`** — frontend code must check directory accessibility with `readDir()`, not `exists()`.

## Running Rust Checks & Tests

```bash
cd src-tauri
cargo test --offline
cargo check --offline
```
