# 知返 0.12.0 / Pyrus 0.12.0

**发布日期 / Released:** 2026-12-18

## 简体中文

知返 0.12.0 聚焦多标签阅读的收尾与系统级文件打开体验：打开一堆文档对照读完后，可以像浏览器一样批量清理标签页并随时一键撤销；无论从访达／资源管理器双击，还是直接把多个 `.md` 文件拖进窗口，都能零延迟合并到当前窗口的新标签页中。

### 新功能

- **标签页批量管理（右键菜单与右侧 `⋯` 菜单）**：在任意标签页上右键，或点击标签栏最右侧固定的 `⋯` 按钮，支持「关闭当前」「关闭其他」「关闭右侧」「关闭左侧」「关闭全部」标签页。
- **无打扰撤销与快捷键恢复（`⇧⌘T` / `Ctrl+Shift+T`）**：关闭单个或批量标签页前自动保存阅读进度；批量关闭后在底部 Toast 提供一键「撤销」，并随时可用 `⇧⌘T`（macOS，顶部 `File` 菜单同步提供）或 `Ctrl+Shift+T`（Windows / Linux）恢复最近关闭的标签及各标签的滚动位置与前进／后退历史。
- **单实例运行与多文件拖入开新标签页**：接入桌面端全平台单实例合并（`tauri-plugin-single-instance`），从系统双击打开或向窗口拖入一个／多个 `.md` 文件时，自动聚焦已有窗口并在新标签页打开（若已打开则直接切换），不再反复弹出新窗口。

### 改进与修复

- **冷热启动零延迟打开文件**：使用 Rust 端待打开队列替代固定延时等待，启动后立即投递系统传入的文件路径。
- **macOS 路径解码修复**：修复通过系统文件关联打开含中文字符或空格路径的多个 `.md` 文件时的 URL 解码问题。
- **多标签横向滚动布局优化**：打开大量标签页并横向滚动时，右侧 `⋯` 管理按钮始终固定在标签栏末端，不会被挤出视野。

## English

Pyrus 0.12.0 polishes multi-tab reading workflows and OS-level file opening: clean up a busy tab bar in one click with instant undo, and open single or multiple `.md` files from your file manager or drag-and-drop straight into tabs in your existing window.

### What's new

- **Tab batch actions (context menu & pinned `⋯` menu)**: Right-click any tab—or use the pinned `⋯` menu at the right edge of the tab bar—to *Close Tab*, *Close Other Tabs*, *Close Tabs to the Right*, *Close Tabs to the Left*, or *Close All Tabs*.
- **Instant undo & reopen closed tabs (`⇧⌘T` / `Ctrl+Shift+T`)**: Reading progress is saved before closing; batch closures show a non-intrusive Toast with an **Undo** button, and `⇧⌘T` (macOS, also under the `File` menu) / `Ctrl+Shift+T` (Windows & Linux) restores the last closed tab or entire batch along with scroll position and navigation history.
- **Single-instance app & drag-to-new-tab**: Integrated `tauri-plugin-single-instance` across desktop platforms. Dragging one or multiple `.md` files onto the window—or double-clicking them in Finder/Explorer—focuses the existing window and opens them as new tabs (or switches to an already-open tab).

### Improvements and fixes

- **Zero-latency OS file handoff**: Replaced fixed startup sleep delays with a Rust pending-file queue (`drain_pending_open_files`) for both cold and warm launches.
- **macOS multi-file & Unicode path decoding**: Fixed URL decoding when opening multiple Markdown files or paths containing spaces and non-ASCII characters via macOS file associations.
- **Pinned tab overflow controls**: Separated the scrollable tab strip from the trailing `⋯` button so tab management remains accessible when many tabs are open.

Download: [GitHub Releases](https://github.com/Insight4Core/markdown_reader/releases/tag/v0.12.0)
