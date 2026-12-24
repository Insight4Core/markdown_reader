# 知返 0.13.0 / Pyrus 0.13.0

**发布日期 / Released:** 2026-12-25

## 简体中文

知返 0.13.0 迎来里程碑更新——**AI 文档审阅工作台（AI Document Review Workbench）**。在不打扰纯静态阅读体验、且绝不修改用户原 `.md` 文件的前提下，为你打通「阅读 AI 生成的方案与报告 → 划词写审阅意见 → 一键打包喂给 Claude Code / Cursor / Codex → 实时对比 AI 改了哪几行」的完整审稿闭环。

### 新功能

- **零噪音默认与偏好总开关**：文档没有批注且未发生外部修改时，顶栏无新增常驻按钮、正文无 hover 干扰图标、不提前创建批注文件；偏好设置「阅读体验」提供「启用文档审阅（划词批注与变更对比）」总开关，纯阅读用户可随时一键静默。
- **非侵入式划词批注（零脏 Git）**：
  - 在正文任意段落划词即弹出就近「+ 添加批注」入口与轻量输入卡（支持 `⌘/Ctrl+Enter` 保存、`Esc` 取消、中文输入法防误触），自动捕获含 YAML Frontmatter 在内的精确物理行号，并自动过滤 KaTeX 隐藏 MathML、Mermaid 与代码复制按钮噪音；
  - 批注仅在被批注段落左侧页边渲染细腻主题色边线与计数角标，不涂花正文、不与 `⌘F` 页内查找及富文本复制冲突；
  - 宽屏（`>= 1100px`）与「知识回响」互斥共用 278px 右侧槽位，窄屏自动切为右侧抽屉；批注独立持久化保存于应用本地数据目录 `review-annotations.dat`（自动保留最近 200 篇文档），重启自动恢复、绝不写入原 `.md`。
- **一键复制结构化 AI 审阅反馈（`⌥⌘C` / `Ctrl+Alt+C`）**：按物理行号排序输出面向 AI 代理与协作者优化的标准 Markdown 清单（`Line N` / `Lines N–M` + 原文引用 + 批注意见），主知识库内自动使用相对路径；复制后弹出 5 秒无阻塞提示条，支持一键「清空本轮批注」并在清空多条时提供 5 秒撤销。
- **热刷新变更对比（Reading Diff）**：
  - 升级为单文件直接父目录非递归监听（免疫 Claude Code / Cursor / Vim 等工具 `write temp + rename` 原子写入断链，极低资源开销）并配 150ms 防抖与串行刷新；
  - 外部修改文档后，正文自动热更新并在顶部显示累计 **`+N / -M 行 · 查看改动 · 已阅`** 提示条；点击「查看改动」切入只读源码 Unified Diff（双列行号、红删绿增、上下 3 行上下文、可展开折叠区、超 4000 行大文件自动优雅降级）；
  - 热刷新后自动对既有批注重定位行号，原文被改写或删除时标注「原文已变更」；Diff 视图下执行复制与 `⌘P` 打印仍严格输出纯净最新正文。

## English

Pyrus 0.13.0 introduces a major milestone: the **AI Document Review Workbench**. Built with zero-noise progressive disclosure and strict read-only safety (never modifying your `.md` files or dirtying Git), it completes the local review loop for AI-generated plans, specs, and drafts—select passages to annotate, copy structured feedback for Claude Code / Cursor / Codex in one click, and inspect exactly what changed when your file updates on disk.

### What's new

- **Zero-noise default & master Preferences toggle**: When a document has no annotations and no external edits, the reading chrome stays completely untouched and no annotation store file is created on disk. A new **Enable document review (annotations & change diff)** toggle in Preferences lets pure static readers silence the workbench at any time.
- **Non-invasive inline review annotations (zero dirty Git)**:
  - Drag-select any passage to reveal a nearby **+ Add note** pill and lightweight composer (`⌘/Ctrl+Enter` to save, `Esc` to cancel, IME-safe), capturing exact 1-based physical line numbers (including YAML Frontmatter) while cleaning KaTeX MathML, Mermaid, and code-copy chrome;
  - Annotated blocks display a subtle gutter line and count badge with zero `<mark>` DOM mutation, keeping `⌘F` in-page find and rich-text copy completely clean;
  - Shares the 278px right rail mutually exclusively with Knowledge Echoes on wide screens (`>= 1100px`) and switches to a right overlay drawer on compact viewports; annotations persist independently in Pyrus's local app data (`review-annotations.dat`, 200-file LRU) and survive restarts without touching your `.md` files.
- **One-click structured AI review prompt (`⌥⌘C` / `Ctrl+Alt+C`)**: Copies all annotations sorted by line number in a clean Markdown checklist (`Line N` / `Lines N–M`, blockquote excerpt, and comments) using workspace-relative paths inside your primary folder, followed by a 5-second toast with optional **Clear this round** and 5-second undo.
- **Live reload Reading Diff**:
  - Watches the open file's immediate parent directory (`recursive: false`, single watcher per active note) to stay resilient against atomic `write temp + rename` saves from Claude Code, Cursor, and Vim;
  - Automatically refreshes the document and surfaces a cumulative **`+N / -M lines · View changes · Mark as read`** banner; click **View changes** for a read-only source-level Unified Diff with dual line numbers, 3-line context, expandable collapsed spans, and graceful degradation for large files (> 4,000 combined lines);
  - Re-anchors existing annotations automatically after external edits (marking rewritten passages as *Original text changed*), while keeping clipboard copy and `⌘P` PDF printing strictly clean even while viewing Diff.

Download: [GitHub Releases](https://github.com/Insight4Core/markdown_reader/releases/tag/v0.13.0)
