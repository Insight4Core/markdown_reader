# Tasks: 标签页批量管理与撤销（Tab Batch Actions & Undo）

- **关联设计**：[design.md](./design.md)
- **关联规范**：[spec.md](./spec.md)
- **状态**：`Completed`

---

## 阶段 A：纯逻辑层与单元测试

- [x] **T1 — 扩展 `src/lib/tabs.ts` 批量关闭、撤销栈与菜单定位纯函数**（`FR-1`, `FR-3`, `FR-4`）
  - 新增 `tabBatchAvailability`、`closeOtherTabs`、`closeTabsToRight`、`closeTabsToLeft`、`closeAllTabs`
  - 新增 `TAB_UNDO_LIMIT`、`cloneTabSet`、`pushTabUndo`、`popTabUndo`
  - 新增 `clampMenuPosition`
  - 在 `tests/tabs.test.mjs` 补充覆盖所有边界与状态转移的单元测试（13 / 13 通过）

---

## 阶段 B：双语词条与独立菜单组件

- [x] **T2 — 补齐 `src/lib/i18n.svelte.ts` 中英双语词条**（`NFR-1`）
  - 新增 `tabs.more_actions`、`tabs.close_other`、`tabs.close_right`、`tabs.close_left`、`tabs.close_all`、`tabs.reopen_closed`、`tabs.undo` 及批量关闭 Toast 双语词条

- [x] **T3 — 新建 `src/lib/components/TabContextMenu.svelte`**（`FR-1`, `FR-2`, `FR-4`, `NFR-2`）
  - 顶层 `position: fixed` + `clampMenuPosition` 视口防溢出
  - 支持右键模式（含「关闭标签页」）与尾部 `⋯` 模式
  - 内置「重新打开关闭的标签页」及跨平台快捷键提示（Windows/Linux 显示 `Ctrl+Shift+T`，macOS 显示 `⇧⌘T`）

---

## 阶段 C：Rust 原生菜单对齐

- [x] **T4 — macOS `File` 菜单补充 `Reopen Closed Tab` (`CmdOrCtrl+Shift+T`)**（`FR-4`）
  - 在 `src-tauri/src/lib.rs` 新增 `MENU_REOPEN_TAB` 并监听发射 `menu://reopen-tab`

---

## 阶段 D：主页面集成与可操作 Toast

- [x] **T5 — 集成到 `src/routes/+page.svelte` 与 `src/style/index.less`**（`FR-1` ~ `FR-4`, `NFR-2`, `NFR-3`）
  - 扩展 `showToast` 支持 `durationMs` 与可选操作按钮（撤销）
  - 接入标签右键 `contextmenu`、尾部 `⋯` 按钮、统一 `applyBatchClose`（零打断优化）与 `reopenClosedTabs`
  - 单关 `closeTabById` 接入撤销栈；切换/关闭工作区清空撤销栈
  - Windows / Linux 前端监听 `Ctrl+Shift+T`（`key === 't' || code === 'KeyT'`），macOS 监听 `menu://reopen-tab`
  - 更新 `Esc`、外部点击、失焦、窗口 resize 时关闭菜单；`@media print` 隐藏 `.tab-context-menu`

---

## 阶段 E：全量自动化测试与构建门禁

- [x] **T6 — 运行全量测试与构建验证**（`NFR-4`）
  - `node --test tests/*.test.mjs`：48 / 48 通过（含 6 项新增标签批关与撤销单测）
  - `cd src-tauri && cargo test && cargo check`：8 / 8 通过，编译零警告
  - `npm run build`：静态生产构建通过，零新增警告
  - `svelte-check`：`src/lib/tabs.ts` 与 `src/lib/components/TabContextMenu.svelte` 零错误零警告

---

## 阶段 F：实测反馈修复（拖拽开新 Tab + 单实例与系统打开修复）

- [x] **T7 — 修复拖入与系统文件关联打开行为**
  - 修复标签栏尾部 `⋯` 按钮布局：将标签列表与右侧 `⋯` 分离，打开大量标签横向滚动时 `⋯` 始终固定在右端
  - 修复 `src/routes/+page.svelte` 的 `handleDroppedPaths` 与 `openIncomingMarkdownPaths`：拖入一个或多个 `.md` 文件时自动在新标签页打开（已打开则切换）
  - 在 `src-tauri/Cargo.toml` 与 `src-tauri/src/lib.rs` 接入 `tauri-plugin-single-instance`（桌面端全平台单实例合并并自动聚焦已有窗口），新增 `drain_pending_open_files` 替代 `sleep(1500ms)` 实现冷热启动零延迟投递，修复 macOS `RunEvent::Opened` 多文件与中文/空格 URL 解码，并补充 Rust 单元测试
