# Design: v0.12.1 阅读体验收官打磨（Reading Polish）

- **关联规格**：[spec.md](./spec.md)
- **状态**：`Approved`（已确认）

---

## 1. 架构总览与模块划分

遵循既有工程约定：纯逻辑下沉至 `src/lib/`（零 Tauri / DOM 依赖，可直接由 `node --test` 运行），新增独立 UI 抽离至 `src/lib/components/`，Rust 搜索算法在 `src-tauri/src/lib.rs` 中拆出纯函数并配 `cargo test`，尽量减少对 `src/routes/+page.svelte` 现有状态的侵入。

| 需求 | 新增 / 修改文件 | 职责 |
|---|---|---|
| **FR-1** | `src/lib/workspace-paths.ts`（新增） | 纯函数 `parentDirectory(filePath)`，兼容 macOS/Linux `/`、Windows `\`、盘符根路径、UNC 与尾斜杠 |
| **FR-1** | `src/routes/+page.svelte` | 新增 `openContainingFolder()`，在 `.reading-context--standalone` 与 `.single-reading-guide` 接入按钮，保留当前文件与滚动位置 |
| **FR-2** | `src-tauri/src/lib.rs` | 拆分纯函数 `tokenize_search_query`、`search_markdown_file`、`rank_search_hits`；升级 `search_content` 为多词 AND + 文件名优先排序 |
| **FR-2** | `src/lib/reading-presentation.ts` | 新增 `splitSearchTerms(query)`；升级 `highlightParts(text, query)` 支持多词并集非重叠字面量切分 |
| **FR-2** | `src/routes/+page.svelte` | 升级 `scrollToSearchMatch` / `highlightSearchMatch` 支持多词定位与高亮 |
| **FR-3A** | `src/lib/frontmatter.ts`（新增） | 纯函数 `parseFrontmatter(raw)`：安全解析顶部 YAML Frontmatter 标量与数组，输出结构化元信息与**等行数换行占位**的正文 |
| **FR-3A** | `src/lib/components/DocumentMetaBar.svelte`（新增） | 独立 Svelte 5 组件：渲染克制元信息条（核心属性、导语、标签胶囊、超出 3 项自定义属性折叠切换） |
| **FR-3A** | `src/core/markdown.ts` | `removeFrontmatter` 复用 `parseFrontmatter(code).bodyWithPreservedLines`，确保解析与正文行号完全同源 |
| **FR-3B** | `src/lib/wikilinks.ts`（新增） | `markdownItWikiLinks`（markdown-it 行内规则）+ `parseWikiLinkTarget` + `resolveWikiLink`（路径与笔记名多级解析） |
| **FR-3B** | `src/core/markdown.ts` | 注册 `WikiLinks` 插件（默认启用），将合法 `[[...]]` 渲染为 `<a class="md-wikilink" data-wikilink="..." href="#wikilink">` |
| **FR-3** | `src/routes/+page.svelte`、`src/style/index.less`、`src/lib/i18n.svelte.ts` | 接入 `currentFrontmatter`、`showFrontmatter` 持久化设置、`.reading-article-column` 容器布局、`handleMarkdownClick` 双链拦截、5 主题与打印隔离样式、双语词条 |

---

## 2. 详细设计

### 2.1 FR-1：单文件模式一键「打开所在文件夹」

#### 2.1.1 路径父目录解析（`src/lib/workspace-paths.ts`）
```ts
export function parentDirectory(filePath: string): string | null
```
- 去除尾随斜杠（但保留 `/` 或 `C:\` 等根目录自身语义）：
  - 若 `filePath` 为空或仅为根目录（`/`、`C:`、`C:\`、`C:/`），返回 `null`；
  - 检测原路径主分隔符（包含 `\` 且无 `/` 时按 Windows 风格返回，否则按 `/`）；
  - 截取最后一个 `/` 或 `\` 之前的父路径；若父路径为 Windows 盘符（如 `C:`），补回 `C:\`（或 `C:/`）；若截取后为空且原路径以 `/` 开头，返回 `/`。

#### 2.1.2 无缝切换流（`src/routes/+page.svelte`）
新增 `async function openContainingFolder()`：
1. 若 `!filePath` 直接返回；调用 `parentDirectory(filePath)` 获取 `parentDir`。若为 `null`，弹出 `showToast(t('workspace.open_parent_failed'))` 并返回。
2. 校验可读性：直接调用 `await readDir(parentDir)`（**绝不使用 `exists()`**，因为 Tauri capabilities 中 `fs:allow-read-dir` 已授予 `**` 而 `fs:allow-exists` 未授权）。若抛错，弹 `showToast(t('workspace.open_parent_failed'))`，不修改任何阅读状态。
3. 快照当前阅读现场：
   - `const targetFile = filePath;`
   - `const preservedScroll = Math.round(window.scrollY);`
4. 判断是否已是当前工作区（`folderPath && normalizedPath(folderPath) === normalizedPath(parentDir)`）：
   - 若是：只需 `standaloneFilePath = ''`、`await refreshFolder()`、`void loadKnowledgeEchoes(targetFile)`、`void syncStore()`、弹 Toast 即可，零闪烁。
   - 若否：
     - 保存当前工作区标签状态（`tabsForStore()`），保存当前阅读进度；
     - 设置 `folderPath = parentDir`、`recentWorkspaces = recordRecentWorkspace(recentWorkspaces, parentDir)`、`standaloneFilePath = ''`、`recentChanges = []`、`tabUndoStack = []`、`tabMenu = null`；
     - 扫描目录：`folderFiles = await scanWorkspaceSources()`，`sidebarTab = 'files'`，`showSidebar = true`（确保用户立即可见展开的文件夹目录）；
     - 重建或更新当前工作区标签页，使当前活动标签精确指向 `targetFile`（若该工作区曾有保存标签，保留或激活 `targetFile` 标签而不关闭原阅读文档）；
     - 恢复滚动位置（`requestAnimationFrame(() => window.scrollTo({ top: preservedScroll, behavior: 'instant' }))`），刷新 `loadKnowledgeEchoes(targetFile)`，持久化 `syncStore()`，弹出确认 Toast（`t('workspace.opened_parent_toast')`）。

#### 2.1.3 UI 入口
- `.reading-context--standalone`：始终展示「打开所在文件夹」按钮（`onclick={openContainingFolder}`）；当 `folderPath` 非空时，保留原有的「加入当前知识库」按钮并排展示。
- `.single-reading-guide`：当 `!folderPath` 时，主按钮为「打开所在文件夹」，次按钮保留「选择知识库并加入」与「继续阅读」。

---

### 2.2 FR-2：多词 AND 搜索与文件名优先

#### 2.2.1 Rust 后端升级（`src-tauri/src/lib.rs`）
将搜索逻辑抽为可单测纯函数：
```rust
fn tokenize_search_query(query: &str) -> Vec<String>
```
- 按 `split_whitespace()` 切分，转 `to_lowercase()`，按出现顺序去重（保留原顺序，跳过空串）。

对单篇文档执行：
```rust
struct RankedSearchHit {
    tier: u8,          // 0=文件名精确/前缀含全词, 1=文件名含全词, 2=文件名含部分词, 3=单行含全词, 4=文档级跨行AND
    hit_terms: usize,  // 该命中行覆盖的去重词数
    result: SearchResult,
}

fn search_document_content(
    file_path: &Path,
    content: &str,
    terms: &[String],
) -> Vec<RankedSearchHit>
```
执行步骤：
1. 取 `file_name` 与 `file_stem` 的小写形式，统计文件名中命中的词集合 `name_matched_mask`（位图或 `Vec<bool>`，兼容任意词数）。
2. 遍历 `content.lines().enumerate()`：
   - 跳过与 `file_stem` 完全一致的首行 `# H1`（沿用现有去噪逻辑）；
   - 计算 `plain = plain_text_line(line)` 及其 `plain_lower`；
   - 统计当前行命中了哪些 `terms`（`line_matched_count`），并更新文档级累计命中集合 `doc_matched`；
   - 若 `line_matched_count > 0`，记录候选行 `(line_number, plain, line_matched_count)`。
3. **文档级 AND 检查**：若 `doc_matched` 中仍有词既未在文件名出现也未在正文出现，直接返回空 `Vec`（淘汰该文档）。
4. **文档内候选行挑选（最多 3 条）**：
   - 将正文候选行按 `(line_matched_count DESC, line_number ASC)` 排序；
   - 取前 3 条，若多词分散在不同行且前 3 条尚未覆盖全部正文命中词，保证至少包含覆盖未覆盖词的首个命中行；
   - 每条摘要使用 `contextual_excerpt_terms(&plain, terms, 160)`：围绕首个命中词位置居中截断至 160 字符；
   - 若正文无任何行命中（全部查询词均来自文件名），补 1 条 `line_number = 1`、`snippet = best_snippet(content, terms)`。
5. **排序分档（`tier` 越小越靠前）**：
   - `name_all = name_matched_count == terms.len()`
   - `name_exact_or_prefix = stem_lower == joined_terms || stem_lower.starts_with(&terms[0])`
   - `tier = 0`：`name_all && name_exact_or_prefix`
   - `tier = 1`：`name_all`
   - `tier = 2`：`name_matched_count > 0`
   - `tier = 3`：该命中行包含全部查询词（`line_matched_count == terms.len()`）
   - `tier = 4`：其他满足文档级 AND 的命中
6. 全局排序：按 `(tier ASC, hit_terms DESC, file_path ASC, line_number ASC)` 稳定排序后，截取前 `100` 条并映射为 `Vec<SearchResult>`。
   - *注*：由于前端 `groupSearchHits` 按首次出现顺序分组，文档最高优先级命中排在前面会自动让该文档整体浮到列表顶部。

#### 2.2.2 前端多词高亮与跳转（`src/lib/reading-presentation.ts` & `src/routes/+page.svelte`）
- 新增 `export function splitSearchTerms(query: string): string[]`：按 `/\s+/` 切分、去空、按小写去重、按长度降序排列（避免短词抢先截断长词）。
- 升级 `highlightParts(text: string, query: string)`：
  - 将所有去重词做正则转义并用 `|` 拼接为 `new RegExp(escaped.join('|'), 'giu')`；
  - 遍历 `text.matchAll(pattern)` 切分为 `{ text, matched }[]`，不拼接任何 HTML。
- 升级 `+page.svelte` 中的 `scrollToSearchMatch(term, line)` 与 `highlightSearchMatch(container, term)`：
  - 使用 `splitSearchTerms(term)`：
    - 若按 `data-source-start`/`data-source-end` 未定位到精确块，回退搜索包含最多匹配词的块级元素；
    - 在目标元素内对文本节点高亮所有出现的查询词（每词至少高亮首次或全部出现，采用原生 `TreeWalker` + `<mark class="search-highlight">`），并在 2.4s 淡化、4.2s 清理还原文本节点。

---

### 2.3 FR-3A：YAML Frontmatter 解析与 `DocumentMetaBar`

#### 2.3.1 纯解析器（`src/lib/frontmatter.ts`）
```ts
export interface FrontmatterEntry {
  key: string;
  label: string;
  value: string;
  values?: string[];
}

export interface DocumentFrontmatter {
  title?: string;
  description?: string;
  date?: string;
  updated?: string;
  author?: string;
  status?: string;
  category?: string;
  tags: string[];
  aliases: string[];
  extra: FrontmatterEntry[];
  hasVisibleMetadata: boolean;
}

export interface FrontmatterParseResult {
  meta: DocumentFrontmatter | null;
  bodyWithPreservedLines: string;
  frontmatterLineCount: number;
}

export function parseFrontmatter(raw: string): FrontmatterParseResult
```
解析规则细节：
- 允许开头可选 UTF-8 BOM (`\uFEFF`)；
- 首行必须严格匹配 `/^---[ \t]*\r?\n/`，结束行匹配 `/^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m`；
- **行号保真**：将匹配到的整段 Frontmatter 替换为与原匹配段等量的 `\n`（保留 `\n` 个数不变），赋值给 `bodyWithPreservedLines`。`src/core/markdown.ts` 中的 `removeFrontmatter` 直接调用此函数，彻底保证 `data-source-start` / `data-source-end` 与物理文件行号 1:1 严格对齐；
- 逐行解析支持：
  - 跳过空行与 `#` 注释行；
  - 标量行：`key: value`（去掉成对的单/双引号，保留日期 `YYYY-MM-DD` 等文本）；
  - 行内数组：`tags: [rust, svelte, "local-first"]`；
  - 多行列表：
    ```yaml
    tags:
      - rust
      - "reading experience"
    ```
  - 多行折叠/块标量或复杂嵌套对象（非 `- ` 的缩进子块）：安全跳过不崩坏，不向用户抛错；
- 规范化映射（大小写不敏感键名归一化）：
  - `title` → `title`
  - `description` | `summary` | `subtitle` → `description`
  - `date` | `created` | `created_at` | `published` → `date`
  - `updated` | `updated_at` | `modified` | `lastmod` → `updated`
  - `author` | `authors` → `author`
  - `status` | `stage` → `status`
  - `category` | `categories` → `category`（若为数组用 ` / ` 拼接或并入展示）
  - `tags` | `tag` | `keywords` → `tags`（支持逗号分隔字符串、行内数组、多行列表，去重去空）
  - `aliases` | `alias` → `aliases`
  - 其他有效标量/简单数组键 → 放入 `extra`（排除敏感或纯工具内部字段如 `cssclass` 可保留在 `extra` 折叠区）；
- 若没有任何可展示字段（无 `date`/`updated`/`author`/`status`/`category`/`description`/`tags`/`extra`），`meta` 返回 `null`（纯 `title` 且与正文 H1 重复时避免展示空条；若仅有 `title` 以外任意一项才显示元信息条，或仅有 `title` 时不冗余占屏）。

#### 2.3.2 独立组件与布局隔离（`src/lib/components/DocumentMetaBar.svelte`）
- Props：`meta: DocumentFrontmatter | null`、`visible: boolean`。
- 布局结构：
  - 在 `src/routes/+page.svelte` 中，将 `.reading-shell` 内的左侧内容用 `<div class="reading-article-column">` 包裹：
    ```svelte
    <div class="reading-article-column">
      {#key filePath}
        {#if showSingleReadingGuide}...{/if}
        {#if showFrontmatter && currentFrontmatter}
          <DocumentMetaBar meta={currentFrontmatter} />
        {/if}
        <div class="md-reader__markdown-content centered">
          {@html markdownHtml}
        </div>
      {/key}
    </div>
    ```
  - **为什么包一层 `.reading-article-column`**：
    1. 保证 `.reading-shell--with-echo` 的 2 列 CSS Grid（`minmax(0, 1fr) 278px`）永远只有 2 个直接子元素（左列 `.reading-article-column` + 右列 `.knowledge-echo`），不会因元信息条出现而错位；
    2. `DocumentMetaBar` 严格处于 `.md-reader__markdown-content` 之外，`articleHtmlForClipboard`、`runInPageFind`、目录提取 `headers`、`loadRelativeImages` 零受影响；
    3. 视觉宽度复用 `--reader-max-width`，与正文严格左对齐。
- 视觉与交互：
  - 顶部一行轻量元数据项（日期、更新日期、作者、分类、状态徽章），用 `·` 或细边框分隔；
  - 若有 `description`，以温和的次级文字展示在下方；
  - 若有 `tags`，以圆角胶囊展示；
  - 若 `extra.length > 0`：超过 3 项时默认折叠展示前 3 项并提供「展开全部 N 项属性 / 收起」按钮（无折叠按钮时零多余噪音）；
  - `@media print`：隐藏展开/收起交互按钮，保留克制的白底元信息排版（或干净紧凑显示），不破坏正文分页。
- 持久化设置：
  - `+page.svelte` 新增 `let showFrontmatter = $state(true);`，在 `loadStore` / `syncStore` 读写键名 `showFrontmatter`（默认 `true`）；
  - 设置抽屉「阅读体验」分区增加开关 `<label class="setting-switch">`。

---

### 2.4 FR-3B：`[[WikiLink]]` 渲染与点击解析

#### 2.4.1 纯模块（`src/lib/wikilinks.ts`）
```ts
export interface ParsedWikiLink {
  raw: string;          // 原始内部文本，如 "guides/getting-started#Shortcuts|Quick Start"
  target: string;       // 笔记路径/名称部分，如 "guides/getting-started"（[[#Heading]] 时为 ""）
  fragment?: string;    // 锚点部分，如 "Shortcuts"
  alias?: string;       // 别名部分，如 "Quick Start"
  displayText: string;  // 最终展示文本：alias || (target ? target basename or target : `#${fragment}`)
}

export function parseWikiLinkTarget(raw: string): ParsedWikiLink | null
export function markdownItWikiLinks(md: MarkdownIt): void
export function resolveWikiLink(
  parsed: ParsedWikiLink,
  options: {
    currentFilePath: string;
    workspaceFiles: string[];
    sourceRoots: string[];
  }
):
  | { kind: 'anchor'; fragment: string }
  | { kind: 'file'; path: string; fragment?: string }
  | { kind: 'missing'; query: string }
```

#### 2.4.2 markdown-it 行内规则细节
- 挂载到 `md.inline.ruler.before('link', 'wikilinks', rule)`：
  - 因为 markdown-it 的 `fence` / `code_block` 在 block 阶段处理、`` `code_inline` `` 在 `backticks` 规则处理（位于 `link` 之前），放在 `before('link')` 可天然跳过代码块和行内代码！
  - 检查 `state.src[pos] === '[' && state.src[pos + 1] === '['`；
  - 若前一个字符是 `!`（即 `![[embed]]`）或 `\`（转义 `\[[...]]`），返回 `false` 跳过；
  - 向后查找同行内的 `]]`（不允许跨行 `\n`、不允许空内容 `[[]]`、不允许嵌套 `[`）；
  - 调用 `parseWikiLinkTarget(inner)`；
  - 生成成对 token：`wikilink_open`（渲染为 `<a class="md-wikilink" data-wikilink="${raw}" href="#wikilink">`）+ `text`（`displayText`）+ `wikilink_close`（`</a>`），完全走 markdown-it 标准 HTML 属性转义，零 XSS 风险。

#### 2.4.3 目标解析优先级（`resolveWikiLink`）
1. 若 `!parsed.target` 且 `parsed.fragment` 非空（`[[#Heading]]`）：返回 `{ kind: 'anchor', fragment: parsed.fragment }`。
2. 统一将路径中的 `\` 归一化为 `/`，去除扩展名 `.md`/`.markdown`/`.mdx` 供比对（同时也保留带扩展名精确比对）。
3. **带路径分隔符的目标**（如 `guides/getting-started` 或 `./sub/note` 或 `../other`）：
   - 构造规范化候选路径：相对 `parentDirectory(currentFilePath)` 解析后的路径，以及相对每个 `sourceRoots` 拼接后的路径；
   - 在 `workspaceFiles` 中进行不区分大小写的完整路径匹配（分别兼容原名与自动补 `.md`/`.markdown`/`.mdx`）。
4. **纯笔记名目标**（如 `architecture-overview`）：
   - 在 `workspaceFiles` 中筛选所有「去除扩展名后的文件名（不区分大小写）等于 `target`（去除扩展名后）」的文件；
   - 若命中多个，按确定性规则排序取第 1 个：
     1. 与 `currentFilePath` 处于同一目录者优先；
     2. 规范化路径更短（目录层级更浅）者优先；
     3. 完整路径字典序升序兜底。
5. 未找到任何匹配时返回 `{ kind: 'missing', query: parsed.target }`。

#### 2.4.4 点击拦截（`src/routes/+page.svelte`）
在 `handleMarkdownClick` 捕获 `aTag` 后、调用 `parseReadingLink(href)` 之前：
- 检查 `const wikiRaw = aTag.getAttribute('data-wikilink')`；
- 若存在：
  - `e.preventDefault();`
  - `const parsed = parseWikiLinkTarget(wikiRaw);`
  - `const resolved = resolveWikiLink(parsed, { currentFilePath: filePath, workspaceFiles: markdownFiles.map(f => f.path), sourceRoots: sourcePaths });`
  - 若 `resolved.kind === 'anchor'`：调用 `scrollToFragment(resolved.fragment)`（找不到弹 `t('reading.anchor_missing')`）；
  - 若 `resolved.kind === 'file'`：
    - 若指向当前文件且带 `fragment`，直接 `scrollToFragment(resolved.fragment)`；
    - 否则若 `opensInNewTab(e)`（`⌘/Ctrl` 点击或中键），`tabsDiscovered = true; await openInNewTab(resolved.path, { anchor: resolved.fragment });`；
    - 否则 `await openSpecificFile(resolved.path, { anchor: resolved.fragment });`；
  - 若 `resolved.kind === 'missing'`：弹出 `showToast(t('wikilink.not_found').replace('{name}', resolved.query))`。
- 另对单文件模式兼容：若当前处于单文件模式（`markdownFiles` 为空），无法从 `workspaceFiles` 查表时，对纯笔记名或相对路径可额外扫描当前文件父目录（通过 `readDir(parentDir)` 轻查同目录文件）作为降级回退，使独立单文件里的同目录 `[[Sibling Note]]` 也能跳转！

#### 2.4.5 样式（`src/style/index.less`）
- `.md-wikilink`：使用 `--color-primary` 文本色、克制的虚线下划线（`border-bottom: 1px dashed color-mix(in srgb, var(--color-primary) 55%, transparent)`），悬停时柔和填充 `--color-primary-alpha-10` 圆角底色，自动适配 5 套主题；打印模式下恢复继承文字色。

---

## 3. 测试与启动实测方案（Verification & Real-App Launch Plan）

1. **前端单元测试（`node --test tests/*.test.mjs`）**：
   - 新增 `tests/workspace-paths.test.mjs`：POSIX / Windows / 根目录 / 尾斜杠父目录解析。
   - 新增 `tests/frontmatter.test.mjs`：标准标量、行内/多行数组、UTF-8 BOM、注释、畸形 YAML 安全降级、以及最关键的**行号保真断言**（`bodyWithPreservedLines` 行数与原文完全相等）。
   - 新增 `tests/wikilinks.test.mjs`：全 6 种语法解析、`markdownItWikiLinks` 渲染与代码块/行内代码/`![[...]]` 跳过、路径/同目录优先/短路径优先/大小写不敏感/缺失返回 `missing`。
   - 扩充 `tests/reading-presentation.test.mjs`：`splitSearchTerms` 与 `highlightParts` 多词高亮、长短词重叠、特殊正则字符 (`C++ [v0.11]`)、中文多词。
2. **Rust 后端单元测试（`cd src-tauri && cargo test --offline`）**：
   - 为 `tokenize_search_query`、`search_document_content` 与排序分档新增测试，覆盖跨行多词 AND、单词不回归、文件名优先于正文、文件名精确前缀优先、单行多词优先于跨行、中英文大小写不敏感。
3. **构建与静态类型检查**：
   - `npm run build` 零错误零新增 Svelte/CSS 警告；
   - `cd src-tauri && cargo check --offline` 零警告；
   - `npx svelte-check` 检查所有新建与修改的 `.ts` / `.svelte` 模块零诊断错误。
4. **启动程序端到端实测与视觉核对（必选门禁）**：
   - 在临时目录创建包含 Frontmatter、`[[WikiLink]]`（正常、别名、锚点、代码块内、缺失）、多词搜索测试文档与单文件测试文档的真实测试集；
   - 实际启动 Tauri 桌面程序（验证真实 Rust 后端 `search_content` 与窗口启动零崩溃）以及通过 Headless Chrome CDP 驱动编译后的完整前端交互流程，逐项实测并截屏肉眼核对：
     1. **FR-1 实测**：单文件打开 → 向下滚动 → 点击「打开所在文件夹」→ 侧边栏加载目录、当前文章与滚动位置保持、独立条消失；
     2. **FR-2 实测**：打开 `⌘K` 搜索多词（如 `rust mermaid` 与文件名优先场景）→ 结果准确过滤并置顶文件名命中、摘要双词 `<mark>` 高亮、回车跳至对应段落；
     3. **FR-3 实测**：文档顶部展示 `DocumentMetaBar`（含标签与折叠扩展属性）→ 打开设置切换「显示文档元信息」实时隐藏/显示 → 点击 `[[WikiLink]]` 正常打开与 `⌘`-click 新标签打开 → 点击缺失 `[[WikiLink]]` 弹出友好 Toast → 代码块内 `[[...]]` 保持纯文本；
   - 测试完毕后清理所有测试进程与临时目录，确保仓库工作区零残留。
