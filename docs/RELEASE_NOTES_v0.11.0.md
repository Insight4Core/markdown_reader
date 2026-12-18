# 知返 0.11.0 / Pyrus 0.11.0

**发布日期 / Released:** 2026-11-23

## 简体中文

知返 0.11.0 专注打磨日常阅读体验：在长文里更快定位内容、按屏幕大小调节阅读排版、放大细看图片与 Mermaid 图表、一键跳转到外部编辑器并在保存后自动刷新，以及在多个本地知识库之间快速切换。

### 新功能

- **页内查找（`⌘F` / `Ctrl+F`）**：在当前文章内执行不区分大小写的字面量匹配，支持实时计数、回车/Shift+回车循环上下跳转、自动预填短选中文本，文件热重载时自动重新高亮，且不污染富文本复制与 PDF 打印。
- **响应式阅读排版精调**：在偏好设置中可调节正文字号（`14–32px`）、随当前窗口宽度自适应的三档正文宽度（紧凑 / 适中 / 宽屏）、三档行距（紧凑 / 标准 / 宽松），支持一键恢复默认，并保持与打印排版隔离。
- **图片与 Mermaid 图表灯箱**：点击正文图片或已渲染的 Mermaid 图表即可在灯箱中缩放（`50%–400%`）与拖拽平移查看，支持白/黑底色切换以清晰查看透明底 PNG（自动跳过超链接包裹的图片和报错的 Mermaid 源码）。
- **外部工作流衔接**：阅读工具栏新增「打开」菜单，可一键在外部编辑器（支持配置 `code`、`cursor`、`Typora` 等，留空使用系统默认应用）打开当前文件，或在访达 / 资源管理器中定位；外部修改保存后自动热重载。
- **最近知识库快速切换**：侧边栏顶部新增切换器，自动记录最近打开的 8 个本地目录，一键切换并恢复各自标签页与外部来源。

### 改进与修复

- 代码块复制按钮升级为简洁的线性 SVG 图标与成功对勾态。
- 修复「纸页（Paper / Newsprint）」主题色板，还原柔和护眼的暖米纸页色调。
- 提升侧边栏顶部「知返 / Pyrus」品牌标题与知识库名称的可读性。

## English

Pyrus 0.11.0 focuses on everyday reading craft: find text inside long notes, tune typography for any screen size, zoom into images and Mermaid diagrams, hand off to your external editor with automatic reload, and switch between local folders in one click.

### What's new

- **In-page find (`⌘F` / `Ctrl+F`)**: case-insensitive literal matching inside the current note with live match counts, wrap-around `Enter` / `Shift+Enter` navigation, automatic seeding from short selections, re-highlighting on file reload, and full isolation from rich-text copy and PDF export.
- **Responsive typography controls**: adjust font size (`14–32px`), window-relative reading width presets (*Narrow*, *Balanced*, *Wide*), and line height (*Compact*, *Standard*, *Relaxed*), with one-click reset to defaults while keeping print layouts clean.
- **Image & Mermaid lightbox**: click any standalone image or rendered Mermaid diagram to zoom (`50%–400%`) and pan in a modal viewer, including a white/black backdrop toggle for transparent PNGs.
- **External editor handoff**: open the current note directly in a configured external editor (`code`, `cursor`, `Typora`, or your system default app) or reveal it in Finder / Explorer; saved edits refresh automatically.
- **Recent workspaces switcher**: jump between up to 8 recent local folders from the sidebar header, restoring each workspace's own tabs and linked sources.

### Improvements and fixes

- Replaced emoji code-copy buttons with crisp line SVG icons and a success checkmark state.
- Restored the warm paper palette for the **Paper** (newsprint) theme.
- Improved brand and workspace title legibility in the sidebar header.

Download: [GitHub Releases](https://github.com/Insight4Core/markdown_reader/releases/tag/v0.11.0)
