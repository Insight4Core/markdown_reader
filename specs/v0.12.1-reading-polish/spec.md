# Spec: v0.12.1 阅读体验收官打磨（Reading Polish）

- **关联意图**：[intent.md](./intent.md)
- **状态**：`Approved`（已确认）
- **适用平台**：macOS、Windows、Linux（Tauri 2 桌面端）

---

## 1. 功能需求（Functional Requirements）

### FR-1：单文件模式一键「打开所在文件夹」

让通过双击、拖拽或「打开文件」进入独立单文件模式的读者，可一键将当前文件所在的目录展开为本地知识库，且不中断正在阅读的文章。

#### 交互与行为
1. **入口位置**：
   - 独立单文件阅读上下文栏（`.reading-context--standalone`）展示「打开所在文件夹」按钮（无论当前是否已经打开过其他知识库均可用；若已有打开的知识库，与现有的「加入当前知识库」按钮并排显示）。
   - 首次单文件引导条（`.single-reading-guide`）中，当当前没有打开工作区时，提供「打开所在文件夹」作为便捷主操作（同时保留「选择知识库并加入」与「继续阅读」）。
2. **点击行为**：
   - 解析当前 `filePath` 的父目录 `parentDir`（兼容 macOS/Linux `/` 与 Windows `\` 路径分隔符）。
   - 校验父目录可读（通过既有 `readDir` 权限验证）；若不可读或无法解析父目录，给出 Toast 错误提示且保持当前阅读状态不变。
   - 若当前已经处于该父目录对应的工作区，不重复重置，直接退出独立模式并刷新目录。
   - 否则：记录当前文章路径与当前滚动位置 `window.scrollY` → 激活 `parentDir` 为当前知识库（自动记录至 `recentWorkspaces`、扫描目录树、切换侧边栏至文件列表）→ **在当前标签保持原文章打开并恢复原滚动位置**，退出独立单文件态（`standaloneFilePath = ''`），触发 `loadKnowledgeEchoes` → 弹出确认 Toast。

#### 验收标准（FR-1）
- **AC-1.1**：Given 通过独立单文件模式打开 `/path/to/docs/guide.md` 并向下滚动至 300px，When 点击「打开所在文件夹」，Then `/path/to/docs` 成为当前知识库并出现在侧边栏与最近知识库列表，同时页面仍保持在 `guide.md` 原滚动位置附近，且独立单文件提示消失。
- **AC-1.2**：Given 文件所在父目录已不可访问，When 点击「打开所在文件夹」，Then 显示友好失败 Toast，当前文章内容不受损。

---

### FR-2：多词 AND 搜索与文件名优先（Global & Sidebar Search）

提升 `⌘K` / `Ctrl+K` 全局搜索与侧边栏搜索的召回率与精准度，同时满足「按关键词找正文」和「按文件名快速跳转」。

#### 交互与行为
1. **查询解析**：
   - 将用户输入按空白字符切分为多个去重非空词项（大小写不敏感，支持英文、中文、数字与常见符号）。
   - 单个词查询保持与历史版本完全一致的匹配语义。
2. **文档级 AND 过滤**：
   - 仅当文档的「文件名 + 正文纯文本」合集中**包含全部查询词**时，该文档才进入候选结果。
3. **摘要行选取与排序权重**：
   - 每篇文档最多返回 `3` 条命中记录：
     - 优先选取**单行内同时命中最多查询词**的正文行；
     - 若不同词分散在文档不同行，确保各命中行按「命中词数降序 → 行号升序」选出最具代表性的片段；
     - 若所有词仅在文件名命中（正文无行命中），以 `line_number = 1` 与 `best_snippet` 补齐 1 条结果。
   - 结果排序（由高到低，稳定排序）：
     1. 文件名包含**全部**查询词（文件名 stem 与查询词完全匹配或前缀匹配优先）；
     2. 文件名包含**部分**查询词；
     3. 命中单行包含**全部**查询词；
     4. 其他满足文档级 AND 的命中；
     同档内按 `file_path` 与 `line_number` 稳定排序，总结果上限 `100`。
4. **前端多词高亮与定位**：
   - 搜索结果列表的摘要中，对查询拆分出的**所有关键词**均使用原生 `<mark>` 字面量高亮（不构造 HTML，防 XSS，安全处理正则特殊字符）。
   - 点击或回车打开结果后，精准滚动到对应 `line_number` 所在段落，并高亮该段落中出现的匹配词。

#### 验收标准（FR-2）
- **AC-2.1**：Given 知识库含 `architecture-overview.md`（正文含 `Rust` 和 `Mermaid`，分布在不同行）和 `notes.md`（仅含 `Rust`），When 搜索 `rust mermaid`，Then 仅返回 `architecture-overview.md`，不返回 `notes.md`。
- **AC-2.2**：Given 文档 A 名为 `release-checklist.md` 且正文含 `pdf`，文档 B 名为 `notes.md` 且正文含 `release checklist`，When 搜索 `release checklist`，Then `release-checklist.md` 排在 `notes.md` 之前。
- **AC-2.3**：Given 搜索 `rust mermaid` 返回摘要 `"Rust indexer renders Mermaid diagrams"`，When 渲染列表项，Then `Rust` 和 `Mermaid` 两个词均被 `<mark>` 高亮。
- **AC-2.4**：Given 查询词含特殊字符（如 `C++ [v0.11]`），When 执行搜索与高亮，Then 按字面量匹配且不抛异常。

---

### FR-3：Frontmatter 元信息条与 `[[WikiLink]]` 双链跳转

让 Pyrus 无缝兼容 Obsidian、静态博客与 AI 结构化文档中广泛存在的 YAML Frontmatter 与 `[[WikiLink]]` 语法。

#### 交互与行为 — A. Frontmatter 元信息条
1. **解析规则**：
   - 仅解析文件起始处（允许 UTF-8 BOM）以 `---` 开头并以 `---` 或 `...` 结束的标准 YAML Frontmatter 块。
   - 解析常见标量键值（如 `title`、`date`、`updated`、`author`、`status`、`category`、`description`/`summary` 及其他单行键值）与列表字段（行内 `[tag1, tag2]` 或多行 `- tag1` 形式的 `tags` / `categories` / `aliases`）。
   - 跳过注释行（`# ...`）并安全去除首尾引号；遇到畸形或不可解析内容时安全降级，不报错。
   - **源码行号不偏移**：Markdown 正文渲染仍保留等量换行占位，确保 `data-source-start` / `data-source-end` 与原文件行号严格一致（保证搜索跳转与未来批注行号精确）。
2. **展示与控制**：
   - 当存在至少 1 项可展示元信息且设置开启时，在阅读区正文上方渲染克制的元信息卡片/条（`DocumentMetaBar`）：
     - 展示 `date` / `updated`、`author`、`status`、`category` 等精简元信息项，以及胶囊样式的 `tags`；若存在 `description` / `summary` 以低调导语显示；
     - 额外自定义属性超过 3 个时默认折叠，可一键展开/收起；
   - 在设置抽屉「阅读体验」分区增加开关：**「显示文档元信息（Frontmatter）」**（默认开启，持久化键 `showFrontmatter`）。
   - **导出与打印隔离**：元信息条位于 `.md-reader__markdown-content` 之外（作为同级前置节点），不污染「复制为富文本」「复制 Markdown 原文」，打印模式隐藏交互控件且不打乱正文白底分页。

#### 交互与行为 — B. `[[WikiLink]]` 双链跳转
1. **语法支持**：
   - 支持行内双链语法（自动跳过围栏代码块、缩进代码块、行内反引号代码与图片嵌入 `![[...]]`）：
     - `[[Note Name]]`
     - `[[folder/Note Name]]`
     - `[[Note Name|Display Text]]`
     - `[[Note Name#Heading]]`
     - `[[Note Name#Heading|Display Text]]`
     - `[[#Heading]]`（当前文档内锚点跳转）
   - 渲染为 `<a class="md-wikilink" data-wikilink="..." href="...">Display Text</a>`，视觉克制美观，适配 5 套主题。
2. **点击解析与跳转**：
   - 支持普通点击在当前标签打开、`⌘/Ctrl`-click 或中键在新标签页打开（与既有 Markdown 链接行为完全一致）。
   - 目标解析优先级：
     1. 空目标仅含 `#Heading`：直接调用当前页锚点滚动；
     2. 含路径分隔符（如 `guides/getting-started`）：依次尝试相对当前文件目录和各知识源根目录匹配（支持省略或保留 `.md/.markdown/.mdx`）；
     3. 纯笔记名（如 `architecture-overview`）：在当前知识库文件列表 `markdownFiles`（及当前文件同目录）中按不区分大小写的文件名（去除扩展名）匹配——优先同目录，其次路径更短者，最后字典序稳定兜底；
     4. 若带 `#Heading` 片段，打开目标文件后自动滚动到对应标题锚点；
     5. 若未找到匹配文件，弹出友好 Toast 提示（如 `未找到笔记：Note Name` / `Note not found: Note Name`），当前文章不被打断。

#### 验收标准（FR-3）
- **AC-3.1**：Given 文档顶部包含带 `date`、`author`、`status` 和多行 `tags` 的 YAML Frontmatter，When 打开文档，Then 正文上方展示整洁的元信息条，源码行号映射保持准确，且在偏好设置关闭「显示文档元信息」后立即隐藏并持久化。
- **AC-3.2**：Given 文档含 `[[architecture-overview]]`、`[[release-checklist|Release Notes]]`、`[[guides/getting-started#Shortcuts]]` 以及代码块内的 `` `[[not-a-link]]` ``，When 渲染文档，Then 前三者渲染为可点击双链，代码块/行内代码内的双链保持纯文本不被误转。
- **AC-3.3**：Given 点击 `[[release-checklist|Release Notes]]`，Then 当前标签打开 `release-checklist.md`；When 按住 `⌘/Ctrl` 点击 `[[architecture-overview]]`，Then 在新标签页打开。
- **AC-3.4**：Given 点击指向不存在笔记的 `[[missing-note]]`，Then 弹出「未找到笔记」Toast，当前阅读页保持不变。

---

## 2. 非功能需求与启动实测门禁（NFR & Verification Gate）

- **NFR-1（双语一致）**：所有新增 UI 文案、设置开关、按钮提示、Toast 均须提供简体中文与英文翻译。
- **NFR-2（5 套主题与打印兼容）**：元信息条、双链样式、单文件按钮均复用现有 CSS 变量，适配 Light / Dark / Newsprint / Terminal / Glass 5 套主题，且零污染富文本复制与 PDF 打印。
- **NFR-3（向后兼容）**：`.settings.dat` 仅新增可选布尔键 `showFrontmatter`（默认 `true`），老配置升级零损失。
- **NFR-4（自动化测试与启动实测门禁）**：
  - 所有前后端新增纯逻辑均配有 `node --test` 与 `cargo test` 单元测试且全绿；
  - `npm run build`、`cargo check`、`svelte-check`（新增/修改模块）零错误零警告；
  - **必须实际启动程序进行端到端交互实测与截图检查**：覆盖 FR-1（单文件 → 打开所在文件夹）、FR-2（`⌘K` 多词 AND 搜索 + 文件名优先 + 高亮）、FR-3（Frontmatter 元信息条展示/开关 + `[[WikiLink]]` 跳转与缺失提示），肉眼核对截图确认无视觉和交互缺陷后方可交付。
