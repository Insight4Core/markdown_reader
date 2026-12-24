# 知返 0.12.1 / Pyrus 0.12.1

**发布日期 / Released:** 2026-12-24

## 简体中文

知返 0.12.1 聚焦日常阅读体验的收官打磨与稳定性修复：单文件模式支持一键将所在文件夹展开为知识库且不打断当前阅读；`⌘K` / `Ctrl+K` 全局搜索升级为多词 AND 匹配与文件名优先；新增克制的 YAML Frontmatter 元信息条与 `[[WikiLink]]` 双链跳转，并彻底修复本地相对图片 404 日志与重型项目目录扫描卡顿问题。

### 新功能

- **单文件模式一键「打开所在文件夹」**：在独立单文件上下文栏和首次阅读引导条中新增「打开所在文件夹」按钮，点击后直接将当前文件所在目录展开为知识库并记入最近知识库，同时保持当前文章与原滚动位置不变。
- **多词 AND 搜索与文件名优先（`⌘K` / `Ctrl+K`）**：支持空格分隔的中英文多词文档级 AND 过滤，按「文件名全词匹配 → 文件名部分匹配 → 单行全词 → 跨行 AND」排序，并在搜索摘要与跳入段落中同时用 `<mark>` 高亮所有匹配词。
- **YAML Frontmatter 元信息条**：自动解析文档顶部标准 YAML Frontmatter（`status`、`date`、`updated`、`author`、`category`、`description`、`tags` 及自定义属性，超过 3 项自动折叠），在偏好设置中支持一键开关；严格隔离在正文容器外，不污染富文本复制、PDF 打印与源码行号定位。
- **`[[WikiLink]]` 双链跳转**：支持 `[[Note]]`、`[[folder/Note]]`、`[[Note|Alias]]`、`[[Note#Heading]]`、`[[#Heading]]` 等常见语法，自动跳过代码块与 `![[...]]` 嵌入，支持 `⌘/Ctrl` 点击或中键新标签打开，未找到笔记时给出友好提示。

### 改进与修复

- **本地相对图片延迟加载防 404**：渲染阶段先将相对路径图片 `src` 暂存为 `data-local-src` 再由本地文件系统加载，消除 dev/WebView 挂载瞬间的无效 `[404] GET` 请求与裂图闪烁。
- **自动忽略重型工程目录与防导航锁假死**：前后端目录扫描自动跳过 `node_modules`、`target`、`dist`、`build`、`__pycache__`、`venv` 等目录并增加取消令牌；将图片与 Mermaid 绘制改为非阻塞异步加载并加入导航锁 `try/finally` 与帧超时兜底，彻底修复从外部拖入大型项目文档再展开文件夹时偶发的界面与标签页无响应问题。
- **标题锚点大小写/空格匹配优化**：支持 `#Shortcuts`、`#Design Principles` 等标题片段自动匹配小写短横线 DOM ID。

## English

Pyrus 0.12.1 delivers a focused reading-polish update and two key stability fixes: expand any standalone note's containing folder into a knowledge base without losing your reading place, search with multi-term AND matching and filename priority, enjoy clean YAML Frontmatter metadata bars and `[[WikiLink]]` navigation, and open project repositories smoothly without 404 image logs or heavy-folder stalls.

### What's new

- **One-click "Open containing folder" in standalone mode**: Added an **Open containing folder** action to the standalone reading bar and first-reading guide so you can turn a single file's parent folder into your active knowledge base while preserving the open note and exact scroll position.
- **Multi-term AND search with filename priority (`⌘K` / `Ctrl+K`)**: Space-separated queries now enforce document-level AND across filenames and content, rank filename matches first, and highlight every matched term with `<mark>` in both snippets and jumped-to paragraphs.
- **YAML Frontmatter metadata bar**: Parses top-of-file YAML Frontmatter (`status`, `date`, `updated`, `author`, `category`, `description`, `tags`, and collapsible custom properties) into a quiet bar above the article, toggleable in Preferences and completely isolated from rich-text copy, PDF print, and source line mappings.
- **`[[WikiLink]]` navigation**: Renders and resolves `[[Note]]`, `[[folder/Note]]`, `[[Note|Alias]]`, `[[Note#Heading]]`, and `[[#Heading]]` (skipping code blocks, inline code, and `![[...]]` embeds), supporting `⌘/Ctrl`-click or middle-click to open in a new tab and friendly toasts for missing notes.

### Improvements and fixes

- **Zero-404 local relative images**: Defers relative image `src` attributes to `data-local-src` during Markdown rendering until Tauri FS loads them from disk, eliminating spurious `[404] GET` requests and broken-image flashes.
- **Ignore heavy build/dependency directories & prevent navigation lock stalls**: Skips `node_modules`, `target`, `dist`, `build`, `__pycache__`, `venv`, and similar folders during workspace scans with cancellation guards; makes image/Mermaid loading non-blocking with `try/finally` and frame-timeout fallbacks so dragging a file from a large project and opening its folder never freezes tabs or clicks.
- **Smarter heading anchor matching**: Normalizes `#Heading Title` fragments to lowercase hyphenated slugs so Obsidian-style WikiLink and Markdown heading anchors scroll reliably.

Download: [GitHub Releases](https://github.com/Insight4Core/markdown_reader/releases/tag/v0.12.1)
