# Design: v0.13.0 AI 文档审阅工作台 MVP（AI Document Review Workbench）

- **关联规格**：[spec.md](./spec.md)（`Approved`）
- **关联意图**：[intent.md](./intent.md)（`Approved`）
- **状态**：`Approved`（已通过 EGM 工程就绪度 + 代码库一致性双视角审校并获用户 Gate 3 确认）

---

## 1. 架构总览与模块职责

v0.13.0 完全在前端 Svelte 5 + TypeScript 纯模块层完成，不新增 Rust 命令、不引入新 npm 依赖，完全复用既有 Tauri 插件权限（`src-tauri/capabilities/default.json` 中的 `fs:default`、`fs:allow-read-text-file`、`fs:allow-watch`、`store:default`、`clipboard-manager:allow-write-text/html`）。

```mermaid
flowchart LR
  subgraph Pure["Pure TS Modules (src/lib/, node --test)"]
    RA["review-annotations.ts<br/>路径归一化 / 文本净化 / 叶子块与重定位 / LRU / Prompt"]
    RD["reading-diff.ts<br/>Myers行级Diff / 3行上下文折叠 / 快照LRU"]
  end

  subgraph UI["Svelte 5 Components (src/lib/components/)"]
    SB["ReviewSelectionBar.svelte<br/>悬浮添加批注 + 就近输入卡"]
    RP["ReviewPanel.svelte<br/>278px右侧槽位 / 窄屏抽屉"]
    DV["ReadingDiffView.svelte<br/>顶部+N/-M条 + 只读Unified Diff"]
  end

  subgraph Core["Existing Integration Points"]
    PAGE["src/routes/+page.svelte<br/>状态编排 / 父目录watch / 右侧互斥 / Toast撤销 / Esc栈"]
    MK["src/core/markdown.ts<br/>math_block 透传 data-source-start/end"]
    MD["src/lib/mermaid-diagrams.ts<br/>mermaid-diagram 透传 data-source-start/end"]
    EX["src/lib/export-document.ts<br/>隐藏SVG viewBox字符串兜底"]
    I18N["src/lib/i18n.svelte.ts<br/>zh / en 文案"]
    CSS["src/style/index.less<br/>左侧槽伪元素边线 + @media print隔离"]
  end

  PAGE --> RA
  PAGE --> RD
  PAGE --> SB
  PAGE --> RP
  PAGE --> DV
  PAGE --> MK
  PAGE --> MD
  PAGE --> EX
  PAGE --> I18N
  PAGE --> CSS
```

### 文件变更清单

| 类别 | 路径 | 职责 |
|---|---|---|
| 新增纯模块 | `src/lib/review-annotations.ts` | 路径归一化、纯字符串清洗与截断、叶子块抽取（含 `<tr>` 与紧凑嵌套 `<li>`）、渲染块重定位、LRU 容量治理、英文结构化 Prompt 生成 |
| 新增纯模块 | `src/lib/reading-diff.ts` | 行级 Diff（Myers + 预算保护）、3 行上下文 hunk 折叠、累计增删统计、20 篇会话快照 LRU |
| 新增组件 | `src/lib/components/ReviewSelectionBar.svelte` | 选区悬浮药丸（`.review-floating-bar`）+ 就近轻量输入卡（`.review-popover`，含 IME `isComposing` 守卫、`⌘/Ctrl+Enter`、`Esc`） |
| 新增组件 | `src/lib/components/ReviewPanel.svelte` | 278px 宽屏右侧槽位 & `< 1100px` 窄屏抽屉（`.review-panel` + `.review-drawer-overlay`），支持定位、行内编辑（暴露 `cancelEditing()`）、删除、清空、一键复制 |
| 新增组件 | `src/lib/components/ReadingDiffView.svelte` | 顶部累计变更提示条（`.review-diff-banner`）+ 只读源码 Unified Diff（`.reading-diff-view`） |
| 修改核心 | `src/core/markdown.ts` | 为 `md.renderer.rules.math_block` 补齐 `data-source-start` / `data-source-end` 注入（与 `fence`/`code_block` 一致） |
| 修改模块 | `src/lib/mermaid-diagrams.ts` | `renderMermaidDiagrams()` 创建 `.mermaid-diagram` 时复制 `placeholder.dataset.sourceStart/sourceEnd` |
| 修改模块 | `src/lib/export-document.ts` | `rasterizeSvg()` 在 `shown?.width === 0` 且 `svg.viewBox?.baseVal?.width === 0` 时解析 `svg.getAttribute('viewBox')` 字符串兜底 |
| 修改模块 | `src/lib/i18n.svelte.ts` | 新增 `review.*`、`diff.*` 与 `settings.review_mode` 完整简体中文/英文文案 |
| 修改页面 | `src/routes/+page.svelte` | `reviewModeEnabled` 开关、懒读取 `review-annotations.dat` + 串行持久化、手势感知 `handleMarkdownClick`、父目录 `watch` + 串行刷新 + `focus` 兜底、右侧槽位互斥、叶子块边线装饰、`Copy/Clear/5s Undo` Toast 状态机、`⌥⌘C`/`Ctrl+Alt+C`、7 层 `Esc` 栈 |
| 修改样式 | `src/style/index.less` | `.review-annotated-block` 左侧槽伪元素边线与计数角标（零破坏 `<pre>`/`<blockquote>`/`<tr>` 原生样式）、脉冲动画、`.reading-article--diff-hidden`、`@media print` 严格覆盖 |
| 新增单测 | `tests/review-annotations.test.mjs` | 覆盖 FR-1 / FR-2 全部纯逻辑、跨平台路径、截断重定位、LRU、Prompt 格式化 |
| 新增单测 | `tests/reading-diff.test.mjs` | 覆盖 FR-3 Diff、尾换行处理、3 行折叠、大文件降级、LRU 快照 |

---

## 2. 核心数据结构与纯模块设计

### 2.1 `src/lib/review-annotations.ts`

遵循 `tsconfig.json`（`"moduleResolution": "bundler"` 无 `allowImportingTsExtensions`），本模块不导入带 `.ts` 后缀的路径，确保 `node --test` 与 `svelte-check` 双绿。

```ts
export const REVIEW_STORE_SCHEMA_VERSION = 1;
export const MAX_ANNOTATED_FILES = 200;
export const MAX_QUOTE_LENGTH = 300;

export type PlatformKind = 'mac' | 'win' | 'linux';

export interface ReviewAnnotation {
  id: string;
  filePath: string;        // 原始路径，保留原始大小写用于展示与 Prompt
  lineStart: number;       // 1-based 含 Frontmatter 物理行号
  lineEnd: number;         // 1-based inclusive
  quote: string;           // 净化后的引用文本，长度 <= 300，不含人工省略号
  quoteTruncated?: boolean;
  comment: string;
  createdAt: number;
  stale?: boolean;         // 热刷新重定位失败时为 true
}

export interface ReviewFileBucket {
  filePath: string;
  updatedAt: number;
  annotations: ReviewAnnotation[];
}

export interface ReviewAnnotationsStoreData {
  schemaVersion: 1;
  files: Record<string, ReviewFileBucket>;
}

export interface RenderedTextBlock {
  lineStart: number;
  lineEnd: number;
  text: string;            // 经统一清洗管道净化后的块纯文本
}
```

#### 关键算法与契约

1. **路径归一化 `canonicalAnnotationPath(path: string, platform?: PlatformKind): string`**
   - 去除 Windows 扩展前缀 `\\?\` / `//?/`；
   - 将 `\` 替换为 `/`；
   - 去除非根尾斜杠（如 `/a/b/` → `/a/b`，`/` 保留 `/`，`C:/` 保留 `C:/`）；
   - 执行 `.normalize('NFC')`（统一 macOS APFS NFD 与常规 NFC）；
   - 当 `platform` 为 `'mac'` 或 `'win'` 时统一 `.toLowerCase()`（`'linux'` 保留大小写）。
   - 同源辅助 `canonicalBasename(path: string, platform?: PlatformKind): string`：提取规范化后的末段文件名（供父目录 `watch` 匹配）。

2. **统一文本净化管道（划词与重定位单一事实源）**
   - 常量 `NOISE_SELECTORS = '.katex-mathml, .mermaid-diagram, pre.mermaid, .mermaid-diagram__paper, .md-reader__btn, .md-reader__head-anchor, .header-anchor, .sr-only, button, script, style, noscript'`。
     - 将 `.mermaid-diagram, pre.mermaid` 纳入剔除列表，保证图表渲染前（`<pre>` 源码）、亮色 SVG、暗色双份 SVG 下的跨图表文本提取完全一致，不破坏重定位（同时保留 `.mermaid-diagram` 自身的 `data-source-start/end` 用于行号覆盖）。
   - `collapseWhitespace(raw: string): string`：统一 `\r\n`/`\r` → `\n`，逐行合并水平空白 `[ \t\u00a0]+` → `' '` 并 trim，去首尾空行，将 3+ 连续换行压缩为 `\n\n`。
   - `normalizeQuoteText(raw: string): { quote: string; truncated: boolean }`：先经 `collapseWhitespace`，超过 `MAX_QUOTE_LENGTH`（300）时按 UTF-16 代理对安全截断（不拆断 `0xD800..0xDBFF` 高代理），返回 `{ quote, truncated }`（`quote` 不含人工 `…`）。
   - `extractCleanTextFromFragment(root: DocumentFragment | Element): string`：克隆节点 → 移除全部匹配 `NOISE_SELECTORS` 的后代 → 对 `textContent ?? ''` 执行 `collapseWhitespace`。

3. **叶子块抽取 `collectLeafSourceBlocks(article: Element)`**
   返回 `Array<{ element: HTMLElement; lineStart: number; lineEnd: number; text: string }>`，正确覆盖 `markdown-it` + `markdown-it-multimd-table` + `markdown-it-katex` 的全部块形态：
   - 扫描 `article.querySelectorAll<HTMLElement>('[data-source-start]')`；
   - 若元素位于已被接受为叶子块的 `<tr>` 内部（即 `<td>` / `<th>`），跳过（**将 `<tr>` 视为整行终端叶子块**，避免每格重复相同行号导致表格样式破坏或跨 4+ 列超出 3 块滑动窗口）；
   - 若元素自身为 `<tr>`：直接作为终端叶子块收集；
   - 若元素包含嵌套 `[data-source-start]` 后代：
     - 普通容器（`<ul>`、`<ol>`、`<blockquote>`、`<table>`、`<thead>`、`<tbody>`）跳过，交给其子块；
     - **`<li>` 紧凑嵌套列表特判**（如 `- Parent\n  - Child`，`markdown-it` 隐藏了 `<p>` 导致 `"Parent"` 为 `<li>` 直接文本节点）：克隆该 `<li>` 并移除其内部所有嵌套 `[data-source-start]` 后代和 `NOISE_SELECTORS`，若剩余文本非空，则将其自身发射为一个叶子块，行范围取 `[lineStart, Math.max(lineStart, firstNestedChildStart - 1)]`，文本为该直接文本；
   - 其余无嵌套 `[data-source-start]` 的元素（`<p>`、`<h1>..<h6>`、`<pre>`、`.mermaid-diagram`、`<p class="katex-block">`、无子块 `<li>` 等）直接发射为叶子块。

4. **热刷新重定位 `reanchorAnnotations(annotations: ReviewAnnotation[], blocks: RenderedTextBlock[])`**
   - `normForMatch(s)`: `s.replace(/\s+/g, ' ').trim().toLocaleLowerCase()`；
   - `probe = normForMatch(annotation.quote)`（不含人工 `…`，超 300 字截断也能作为前缀子串匹配）；
   - 构造按文档顺序的 1~3 块拼接窗口（过滤空文本块，跳过无内容图表块但保留其行跨度影响）：
     - **步骤 1（原位置近邻优先）**：在 `window.lineStart <= annotation.lineEnd + 2 && window.lineEnd >= annotation.lineStart - 2` 范围内查包含 `probe` 的窗口，按 `(块数 asc, |window.lineStart - annotation.lineStart| asc)` 取最优；命中则更新 `lineStart/lineEnd`、`stale = false`；
     - **步骤 2（全文就近匹配）**：全文 1~3 块窗口查包含 `probe`，按 `(|window.lineStart - annotation.lineStart| asc, 块数 asc)` 取最优；命中则更新 `lineStart/lineEnd`、`stale = false`；
     - **步骤 3（原文已变更）**：全文未命中，保留原 `lineStart/lineEnd/quote/comment`，置 `stale = true`。
   - 返回 `{ annotations, changed }`。

5. **Store 读写与 LRU 治理**
   - `parseReviewStoreData(raw: unknown): ReviewAnnotationsStoreData`：容错解析 `{ schemaVersion, files }`，过滤无效记录；
   - `upsertFileAnnotations(data, canonicalKey, filePath, annotations, now)`：空数组即删除该 `canonicalKey`；否则写入并在键数 `> MAX_ANNOTATED_FILES`（200）时按 `updatedAt` 升序淘汰最旧文档。

6. **路径解析与英文 Prompt 生成**
   - `resolveReviewDisplayPath(filePath: string, primaryFolderPath: string, platform?: PlatformKind): string`：
     - 将两者均先做 `replace(/\\/g, '/').replace(/^\/\/\?\//, '').normalize('NFC')`（保留原始大小写）再构造比对副本（`mac`/`win` 转小写）；
     - 规范化目录前缀 `rootPrefix = rootNorm.endsWith('/') ? rootNorm : rootNorm + '/'`（兼容 `/` 与 `C:/` 根目录不双斜杠）；
     - 仅当 `fileCmp.startsWith(rootCmpPrefix)` 时，对 NFC 后的 `fileNorm` 执行 `.slice(rootPrefix.length)` 返回 `/` 相对路径（避免 macOS NFD/NFC 长度不一致导致的字符截断）；
     - 否则（关联外部文件夹/单文件、独立单文件）直接返回原始 `filePath`。
   - `formatReviewPrompt(annotations, displayPath)`：
     - 非 `stale` 按 `(lineStart asc, lineEnd asc, createdAt asc)` 排前，`stale` 按 `(createdAt asc)` 排后；
     - 固定英文模板：
       ```markdown
       Please address the following comments on `<displayPath>`:

       1. **Lines 42–45**
          > Quote line 1
          > Quote line 2…
          Comment line 1
          Comment line 2
       ```
       单行 `**Line 88**`，多行 `**Lines 42–45**`，失效 `**(Original text changed)**`；多行 `comment` 每行 3 空格缩进（空行保持空行）。

---

### 2.2 `src/lib/reading-diff.ts`

```ts
export const MAX_DIFF_COMBINED_LINES = 4000;
export const MAX_DIFF_EDIT_DISTANCE = 1200;
export const MAX_DIFF_SNAPSHOTS = 20;
export const DIFF_CONTEXT_LINES = 3;

export type DiffRowKind = 'context' | 'add' | 'del';

export interface DiffRow {
  kind: DiffRowKind;
  oldLine: number | null;  // 1-based
  newLine: number | null;  // 1-based
  text: string;
}

export type DiffBlock =
  | { type: 'rows'; rows: DiffRow[] }
  | { type: 'collapsed'; id: string; count: number; rows: DiffRow[] };

export interface ReadingDiffResult {
  hasChanges: boolean;
  tooLarge: boolean;
  added: number;
  removed: number;
  blocks: DiffBlock[];
}
```

#### 关键算法与契约

1. **行拆分 `splitLines(text: string): string[]`**
   - 统一 `\r\n`/`\r` → `\n`；
   - 若 `oldText === newText` 直接短路返回 `{ hasChanges: false, tooLarge: false, added: 0, removed: 0, blocks: [] }`；
   - 为避免 POSIX 标准以 `\n` 结尾的文件在 EOF 附近产生虚假的 `N+1` 空上下文行：当 `oldNorm` 与 `newNorm` **均以 `\n` 结尾**（或均不以 `\n` 结尾）时，剥离末尾单个 `\n` 再按 `\n` 拆分（空字符串返 `[]`）；仅当一侧有尾换行、另一侧无尾换行时保留末尾空行以真实呈现换行变更。
2. **Myers O(ND) 行级 Diff + 双重性能护栏**
   - 先裁剪公共前缀与公共后缀；
   - 若 `oldLines.length + newLines.length > MAX_DIFF_COMBINED_LINES`（4000），或核心区 Myers 步数超出 `MAX_DIFF_EDIT_DISTANCE`（1200），立即返回 `{ hasChanges: true, tooLarge: true, added: 0, removed: 0, blocks: [] }`，绝不卡死主线程。
3. **3 行上下文折叠分组 `buildCollapsedDiffBlocks(rows, contextLines = 3)`**
   - 所有变更行上下各保留 `3` 行上下文；
   - 连续未变更省略区长度 `>= 2` 归为 `{ type: 'collapsed', id: `${first.oldLine ?? 0}-${first.newLine ?? 0}-${rows.length}`, count: rows.length, rows }`；仅 1 行夹缝直接展开不折叠。
4. **会话对照快照 LRU `SnapshotLruMap`**
   - 键为 `canonicalAnnotationPath`，容量上限 `MAX_DIFF_SNAPSHOTS`（20）；
   - 提供 `get`（刷新 LRU）、`ensureBaseline`（仅不存在时写入）、`advanceBaseline`（覆盖并刷新 LRU）、`clear`。

---

## 3. `+page.svelte` 状态编排与不变量实现

### 3.1 懒加载 `review-annotations.dat` 与串行落盘

- 推导运行平台：`const currentPlatform: PlatformKind = isMac ? 'mac' : isWindows ? 'win' : 'linux';`
- **零提前建文件硬不变量**：
  - 在 `initSettings()` 中，**先于标签页/文件恢复（`showTab` / `openSpecificFile`）**执行 `await loadReviewStoreIfExists()`：
    - 仅在 `'__TAURI_INTERNALS__' in window` 时运行；
    - 使用既有 `fs:default` 权限调用 `await exists('review-annotations.dat', { baseDir: BaseDirectory.AppData })`；
    - 文件不存在时直接保持 `reviewStore = null` 与空内存状态 `{ schemaVersion: 1, files: {} }`，**零磁盘创建**；
    - 文件存在时 `reviewStore = await load('review-annotations.dat', { autoSave: false, defaults: {} })`，读取 `schemaVersion` 与 `files` 交给 `parseReviewStoreData()`。
- **Store 顶层键与串行持久化（无 `beforeunload` 丢失窗口）**：
  - 顶层键严格对应 `spec.md` FR-1.4：`await store.set('schemaVersion', REVIEW_STORE_SCHEMA_VERSION)` + `await store.set('files', reviewStoreData.files)` + `await store.save()`，从而磁盘 JSON 即为 `{ "schemaVersion": 1, "files": { ... } }`，可直接供 `v0.14.0` MCP/CLI 读取。
  - 所有写入经单条串行 Promise 链 `reviewSaveChain` 执行：
    - **显式用户操作（新增 / 编辑 / 删除 / 清空 / 撤销）**：**立即**入队 `persistReviewStoreNow()`（不经 250ms 延迟，避免关闭窗口时 async IPC 丢失）；
    - **后台重定位更新（`reanchor` 导致行号或 `stale` 变更）**：走 `250ms` 防抖 `scheduleReviewSave()`，并在 `visibilitychange (hidden)`、`openWorkspaceHome()`、`closeWorkspace()`、`resetWorkspaceReadingState()` 中立即 `flushReviewSave()`。
  - 在浏览器无 Tauri 环境（Headless Chrome CDP E2E 测试）下，`reviewStoreData` 纯内存运行，流程完全通畅。

### 3.2 `reviewModeEnabled` 总开关流转

- 存入 `.settings.dat`：`reviewModeEnabled`（`boolean`，默认 `true`），位于设置抽屉「阅读体验」分组 `showFrontmatter` 下方。
- 关闭（`true → false`）：
  1. 关闭划词浮条与输入卡片，收起 `reviewPanelOpen = false`，清除正文中全部 `.review-annotated-block`；
  2. 调用 `exitDiffView({ restoreScroll: true })`，清除 `currentDiff = null`；
  3. 若当前已打开文件，调用 `diffSnapshots.advanceBaseline(canonicalKey, lastRenderedRaw)` 静默推进快照；
  4. 收起 `'review-copy'` / `'review-undo'` Toast 并清空 `pendingReviewUndo`；
  5. **保留** `review-annotations.dat` 既有批注。
- 关闭期间外部更新：正文正常热刷新，静默 `advanceBaseline(canonicalKey, diskRaw)`。
- 重新开启（`false → true`）：若 `filePath` 存在，执行 `reanchorCurrentDocumentAnnotations()` + `applyAnnotatedBlockMarkers()`（面板保持 `reviewPanelOpen = false`，仅恢复顶栏「审阅 N」按钮，不弹出旧 Diff）。

### 3.3 防断链父目录监听与串行热刷新管线

- 统一原始文本状态：`let lastRenderedRaw = '';`（在 `openSpecificFile` 仅 `readTextFile` 一次拿到 `raw` 后写入；在 `openWorkspaceHome` / `closeWorkspace` / `resetWorkspaceReadingState` 清空）。
- `renderReadingDocument(content)` 返回 `{ html, meta, raw: content }`。
- **打开文件 `openSpecificFile(path)`**：
  1. 切换文档前清除挂起的外部刷新防抖计时器 `clearExternalRefreshTimer()`、重置 `diffViewOpen = false`、`currentDiff = null`、收起 `reviewPanelOpen = false`（窄屏与无批注均不残留）、收起划词浮条与审阅 Toast；
  2. 读取 `raw = await readTextFile(path)`，记录 `lastRenderedRaw = raw`；
  3. 仅在该 `canonicalKey` 尚无会话快照时调用 `diffSnapshots.ensureBaseline(key, raw)`；若已有快照（例如切标签页回来），立即计算 `currentDiff = computeReadingDiff(baseline, raw)`（无差异则 `null`，切回默认保持正常阅读态 `diffViewOpen = false`）；
  4. `loadContent` 完成后，若该文件已有批注且 `reviewModeEnabled`，执行 `reanchorCurrentDocumentAnnotations()`（仅 `changed === true` 时触发防抖落盘）+ `applyAnnotatedBlockMarkers()`；
  5. **父目录监听**：
     - `const dir = parentDirectory(path);`
     - 若 `dir` 非空，监听 `watch(dir, onWatchEvent, { recursive: false, delayMs: 150 })`（失败或 `dir === null` 时自动回退 `watch(path, ...)`）；
     - `onWatchEvent(event)`：
       - 过滤 `access` 事件（`typeof event.type === 'object' && event.type !== null && 'access' in event.type` 直接忽略，防止 Linux `inotify` 自触发循环）；
       - 放行条件：`!event.paths?.length` OR 任意路径满足 `canonicalAnnotationPath(p, currentPlatform) === targetKey` OR `canonicalBasename(p, currentPlatform) === targetBasename`（彻底兼容 macOS `/private/var` / symlink 路径与 Windows `\\?\` 前缀；极少数同名子目录误报在读取后被 `diskRaw === lastRenderedRaw` 零成本丢弃）；
       - 命中后调用 `scheduleExternalRefresh(path)`（150ms 防抖）。
- **串行刷新函数 `checkExternalDiskChange(path)`（`watch` 与 `window.focus` 共用）**：
  - 使用 `refreshInFlight` / `refreshPending` 合并并发触发，捕获 `const navReq = navigationRequest;`；
  - 读取 `diskRaw = await readTextFile(path)`（`catch` 外部删除时置 `diffViewOpen = false`、`readingError = { path, options: {} }` 并 return）；
  - 若 `diskRaw === '' && lastRenderedRaw !== ''`：等待 150ms 后再次确认 `filePath === path && navigationRequest === navReq`，复读一次磁盘；
  - 每次 `await` 后均校验 `if (filePath !== path || navigationRequest !== navReq) return;`；
  - 若 `diskRaw === lastRenderedRaw` 直接 return；
  - 内容确有变更时：更新 `lastRenderedRaw = diskRaw` → `markSeen(path)` + `void syncStore()` → `await loadContent(renderReadingDocument(diskRaw))`（保留滚动位置）→
    - 若 `reviewModeEnabled`：重算 `currentDiff = computeReadingDiff(baseline, diskRaw)`；若 `!currentDiff.hasChanges` 置 `currentDiff = null` 且 `diffViewOpen = false`；若 `currentDiff.tooLarge` 强制 `diffViewOpen = false`；执行 `reanchorCurrentDocumentAnnotations()` + `applyAnnotatedBlockMarkers()`；
    - 若 `!reviewModeEnabled`：静默 `diffSnapshots.advanceBaseline(key, diskRaw)`。
- 同步修复既有 `resetWorkspaceReadingState()`：确保清理 `unwatch` 与挂起的 `externalRefreshTimer`。

### 3.4 划词触发、手势防误触与就近弹层定位

1. **手势感知防误触**：
   - `pointerdown`（仅主按键 `event.button === 0` 且位于 `.md-reader__markdown-content` 内）：记录 `downX, downY` 及按下前选区签名 `prevSelText`；点击发生在 `.review-floating-bar` / `.review-popover` 外时收起 `pill`（`composer` 若草稿为空亦收起，非空则保留等待取消/`Esc`）；
   - `pointerup`（`event.button === 0`）：位移 `>= 5px` 或选区变化且非折叠时，置 `suppressNextArticleClickUntil = performance.now() + 260`，并在 `requestAnimationFrame` 后评估选区弹出 `pill`（支持双击/三击选词稳定后的最终选区）；
   - `keyup`（`Shift` / 方向键等键盘选区操作）：同样评估选区；
   - `selectionchange`：当选区折叠且 `selectionBarMode === 'pill'` 时自动收起（**`mode === 'composer'` 时忽略**，因为聚焦 `<textarea>` 本身会折叠正文选区）；
   - `handleMarkdownClick(e)` 严格执行顺序：
     1. `.md-reader__btn--copy`（代码块复制按钮）→ **永远最先放行**；
     2. `e.type === 'click' && performance.now() <= suppressNextArticleClickUntil` → 立即 `preventDefault() + stopPropagation()` 并清零标记；
     3. 左侧边线/角标点击检测（见 §3.5）；
     4. 既有链接、`[[WikiLink]]`、图片/Mermaid 灯箱逻辑。
2. **三击行号精准捕获与选区过滤**：
   - 拒绝：选区不在 `.md-reader__markdown-content` 内；起止均位于同一 `.mermaid-diagram` 内部；清洗后 `quote === ''`（自动排除纯 `<img>`）；
   - **精准行号捕获（防三击跨入下一段）**：
     - 优先遍历 `collectLeafSourceBlocks(article)`，找出与 `range` 相交（`range.intersectsNode(block.element)`）且在 `range` 截断克隆内贡献非空文本的叶子块集合（自动剔除三击时 `range.endOffset === 0` 碰到的下一段开头）；取 `[min(lineStart), max(lineEnd)]`；
     - 若未命中任何叶子块，回退从 `startContainer`/`endContainer` 向上查找 `[data-source-start]`，最终兜底 `[1, 1]`。
3. **弹层定位与视口防溢出**：
   - 使用 `range.getBoundingClientRect()`（若 `width === 0 && height === 0` 则回退 `range.getClientRects()[0]`）；
   - `pill`（宽 ~108px、高 ~34px）默认居中置于选区上方 `8px`，若距顶栏 `< 84px` 翻转至下方 `8px`；
   - 点击「添加批注」切至 `composer` 前先快照 `{ lineStart, lineEnd, quote, quoteTruncated }`；`composer`（宽 `min(340px, innerWidth - 32px)`、估高 `230px`）水平按 `left = clamp(centerX - width / 2, 16, innerWidth - width - 16)`、垂直按 `[chromeHeight + 8, innerHeight - height - 16]` 限位，绝不溢出视口。

### 3.5 最内层叶子块边线装饰（零 `<mark>`、零破坏原生样式）

- `applyAnnotatedBlockMarkers()`：
  1. 清除旧的 `.review-annotated-block`、`data-review-count`、`data-review-block-line`；
  2. 若 `!reviewModeEnabled` 或当前文档无非 `stale` 批注则 return；
  3. 调用 `collectLeafSourceBlocks(article)`，将每条非 `stale` 批注归属到覆盖其 `lineStart` 的最小行跨度叶子块（无覆盖时取 `|block.lineStart - a.lineStart|` 最小者）；
  4. 给命中叶子块加上 `.review-annotated-block`、`data-review-count="N"`、`data-review-block-line="<firstLine>"`。
- **异步 Mermaid 重挂**：在 `loadContent()` 的 `loadRelativeImages().then(() => drawDiagrams())` 之后以及主题切换重绘 `drawDiagrams()` 的 `.then()` 中（守卫 `requestedPath === filePath`），重新调用 `applyAnnotatedBlockMarkers()`。
- **CSS 左侧槽伪元素（零影响 `<pre>` / `<blockquote>` / `.markdown-alert` / `<tr>` 原生布局与打印）**：
  - 普通块（非 `<tr>`）：`position: relative;`；`::before` 在左侧页边槽（`left: -14px; top: 2px; bottom: 2px; width: 3px; border-radius: 99px; background: var(--color-primary);`）；`::after` 显示 `content: attr(data-review-count)` 圆角小角标（`left: -22px; top: 2px; min-width: 16px; height: 16px;`）；不改元素自身 `border-left` / `padding-left` / `background`；
  - 表格行 `tr.review-annotated-block > :first-child`：使用 `box-shadow: inset 3px 0 0 var(--color-primary)`（规避 WebKit 下 `<tr>` `position: relative` 不可靠问题）；
  - **左侧槽点击定位**：在 `handleMarkdownClick`（复制按钮与拖选抑制之后）中，若点击命中 `.review-annotated-block` 且 `!target.closest('a, button')`，以 `const relX = e.clientX - annotatedBlock.getBoundingClientRect().left;` 判断 `relX >= -26 && relX <= 4`，命中则打开审阅面板并高亮滚入该块首条批注。

### 3.6 右侧 278px 槽位互斥与布局对齐

```ts
let reviewPanelOpen = $state(false);
let activeRightRail = $derived<'review' | 'echo' | null>(
  !filePath ? null
  : (reviewModeEnabled && reviewPanelOpen && currentAnnotations.length > 0) ? 'review'
  : (knowledgeEchoExpanded && (knowledgeEchoLoading || knowledgeEchoes.length > 0)) ? 'echo'
  : null
);
let showDesktopRightRail = $derived(!compactEchoMode && activeRightRail !== null);
```
- 顶栏审阅入口与一键复制按钮位于 `.reading-toolbar` 内 `{#if filePath && !readingError && reviewModeEnabled && currentAnnotations.length > 0}`（`<= 700px` 时紧凑显示图标 + 数量）；
- 互斥：`openReviewPanel()` 置 `reviewPanelOpen = true; knowledgeEchoExpanded = false; drawerOpen = false;`；`openEchoPanel()` / `openEchoPeek()` / 打开设置抽屉 / `openGlobalSearch()` 均置 `reviewPanelOpen = false;`；
- `echoResizeObserver`（`+page.svelte:193-198`）：
  ```ts
  if (isCompact) {
    reviewPanelOpen = false;
    knowledgeEchoExpanded = false;
  } else if (!reviewPanelOpen) {
    knowledgeEchoExpanded = true;
  }
  ```
- 布局对齐：`.reading-context--standalone` 与工作区 `.reading-context` 同步绑定 `class:reading-context--with-echo={showDesktopRightRail}`；`+page.svelte` 作用域 CSS 内对子组件 `.review-panel`、`.review-diff-banner`、`.reading-diff-view` 统一使用 `:global(...)`（同现有 `:global(.doc-meta-wrap)` 约定）；
- 窄屏（`< 1100px`）下点击卡片 `jumpToAnnotation()` 自动关闭抽屉 `reviewPanelOpen = false`；批注数归 0 时自动收起 `reviewPanelOpen = false`；窄屏抽屉 z-index 对齐 `.drawer`（遮罩 `80`、面板 `90`，低于 `.app-toast` `140`）。

### 3.7 Clear-All / Copy-Toast / 5 秒撤销状态机

- 状态：`pendingReviewUndo: { canonicalKey: string; filePath: string; annotations: ReviewAnnotation[] } | null = null;` 与 `activeToastTag: 'review-copy' | 'review-undo' | null = null;`。
- 统一改造 `+page.svelte` 中直接赋值 `toastMessage = ...` 的旧调用点，全部改为调用 `showToast(...)`（自动重置 `toastAction = null`、`activeToastTag = null`、`pendingReviewUndo = null`，彻底消除孤立按钮 bug）。
- **复制审阅意见 `copyReviewPrompt()`**：
  - 写入剪贴板后记录当前 `const targetKey = currentCanonicalKey;`，展示 5 秒 Toast（`tag: 'review-copy'`）：`已复制 N 条审阅意见，可直接粘贴给 AI`，附按钮「清空本轮批注」→ 仅当 `currentCanonicalKey === targetKey` 时调用 `clearAnnotationsForCurrentDoc()`；
- **清空当前文档批注 `clearAnnotationsForCurrentDoc()`**（面板「清空」与 Copy Toast 共用）：
  - 快照旧数组 `prev = [...currentAnnotations]`；
  - 立即移除存储键并落盘、收起 `reviewPanelOpen = false`、清除正文边线；
  - 若 `prev.length >= 2`：写入 `pendingReviewUndo = { canonicalKey, filePath, annotations: prev }`，展示 5 秒 Toast（`tag: 'review-undo'`）：`已清空 N 条批注`，附按钮「撤销」；
  - 点击「撤销」：仅当 `pendingReviewUndo && currentCanonicalKey === pendingReviewUndo.canonicalKey` 时恢复数组并立即落盘，随后执行 `reanchorCurrentDocumentAnnotations()` + `applyAnnotatedBlockMarkers()`（防止 5 秒内外部改写导致行号陈旧）。
- **自动作废**：切换文档/标签、新建批注、关闭 `reviewModeEnabled`、或再次触发清空时，立即清零 `pendingReviewUndo` 并在 `activeToastTag !== null` 时 `clearToast()`。

### 3.8 Diff 态滚动/进度保护、交互协同与打印隔离

- 派生状态：`let showDiffBody = $derived(diffViewOpen && Boolean(currentDiff && !currentDiff.tooLarge));`（彻底根除外部编辑降级为 `tooLarge` 时出现白屏死锁）。
- `enterDiffView()`：关闭 `FindBar`（`closeFindBar(false)`）、收起 `ReviewSelectionBar`、记录 `preDiffScrollY = Math.round(window.scrollY)`、置 `diffViewOpen = true`、滚动到 `0`。
- `exitDiffView({ restoreScroll = false } = {})`：置 `diffViewOpen = false`；若 `restoreScroll`，`await tick()` 后 `window.scrollTo({ top: preDiffScrollY, behavior: 'instant' })`。
- `saveReadingProgress()`：若 `diffViewOpen` 为 `true` 直接 `return`（防止隐藏正文导致 `readingProgress[filePath]` 被覆写为 `0`）。
- `<DocumentMetaBar>` 在 `showDiffBody` 为 `true` 时隐藏（Diff 已直接呈现原始 Frontmatter 行，避免重复）。
- 正文保持挂载：`<div class="md-reader__markdown-content centered" class:reading-article--diff-hidden={showDiffBody}>{@html markdownHtml}</div>`；
- 自动切回阅读态（均保留顶部变更条，不恢复 `preDiffScrollY`）：`openFindBar()`、`scrollTo(id)`、`scrollToFragment()`、`scrollToSearchMatch()`、`jumpToAnnotation()` 均在执行滚动/高亮前先 `if (diffViewOpen) { diffViewOpen = false; await tick(); }`。
- **`@media print`（`src/style/index.less`）**：
  - 隐藏列表新增：`.review-diff-banner, .reading-diff-view, .review-panel, .review-drawer-overlay, .review-floating-bar, .review-popover`；
  - 强制正文恢复：`.md-reader__markdown-content.reading-article--diff-hidden { display: block !important; }`；
  - 仅隐藏伪元素装饰（**绝不覆写元素自身 `border-left`/`padding-left`/`background`**）：
    ```less
    .review-annotated-block::before,
    .review-annotated-block::after { display: none !important; }
    tr.review-annotated-block > :first-child { box-shadow: none !important; }
    ```
- **`src/lib/export-document.ts`**：`rasterizeSvg()` 新增 `parseViewBoxSize(svg)` 按 `/[\s,]+/` 解析 `svg.getAttribute('viewBox')` 第 3/4 项（校验有限正数），在 `shown?.width` 与 `svg.viewBox?.baseVal?.width` 均为 0 时兜底。

### 3.9 快捷键与全局 `Esc` 7 层消费顺序

1. **快捷键 `⌥⌘C` / `Ctrl+Alt+C`**：
   - 使用 `event.code === 'KeyC'`（规避 macOS `⌥C` 输出 `ç` 导致 `event.key !== 'c'`）；
   - 条件：`reviewModeEnabled && Boolean(filePath) && currentAnnotations.length > 0 && !editing && !globalSearchOpen && !newWorkspaceOpen && !lightboxItem && !drawerOpen && !(compactEchoMode && knowledgeEchoExpanded)`。
2. **`Esc` 消费顺序（`handleGlobalShortcut` 顶部先 `if (event.isComposing) return;`）**：
   1. 顶层 `<dialog>`（`lightboxItem || globalSearchOpen || (compactEchoMode && knowledgeEchoExpanded)`）→ 由各自 `oncancel` 处理；
   2. `newWorkspaceOpen && !isCreatingWorkspace` → 关闭新建工作区弹窗；
   3. `drawerOpen` → 关闭设置抽屉；
   4. `exportMenuOpen || externalMenuOpen || workspaceSwitcherOpen || tabMenu` → 关闭下拉菜单；
   5. 批注输入卡片（`selectionBarMode === 'composer'`）或面板行内编辑（`reviewPanelEditing`）→ 调用关闭输入卡或 `reviewPanelRef?.cancelEditing()`（优先级高于关闭窄屏审阅抽屉，防止编辑时误关整个抽屉）；
   6. 窄屏审阅抽屉（`compactEchoMode && reviewPanelOpen`）→ 收起抽屉；
   7. 划词悬浮条（`selectionBarMode === 'pill'`）→ 收起悬浮条；
   8. `findBarOpen` → `closeFindBar()`。

---

## 4. 组件 Props & 样式契约

- **`ReviewSelectionBar.svelte`**：固定类名 `.review-floating-bar`（药丸）与 `.review-popover`（输入卡）；Props 含 `mode`、`left`、`top`、`lineStart`、`lineEnd`、`quote`、`quoteTruncated`、`reducedMotion`、`onOpenComposer`、`onSave`、`onCancel`；浮层背景用 `color-mix(in srgb, var(--color-side-bg) 94%, var(--color-bg))` + `backdrop-filter: blur(18px)` 确保 Glass 主题高对比可读。
- **`ReviewPanel.svelte`**：固定类名 `.review-panel` 与 `.review-drawer-overlay`；暴露 `cancelEditing()` 供全局 `Esc` 调用；行内编辑 `<textarea>` 在 `Escape` 时守卫 `!event.isComposing` 并 `stopPropagation()`；Props 含 `annotations`、`compact`、`activeAnnotationId`、`isMac`、`reducedMotion`、`onSelect`、`onUpdate`、`onDelete`、`onClearAll`、`onCopyPrompt`、`onClose`、`onEditingChange`。
- **`ReadingDiffView.svelte`**：固定类名 `.review-diff-banner` 与 `.reading-diff-view`；Props 含 `diff`、`fileName`、`diffOpen`、`onToggleDiff`、`onMarkRead`；当 `diff` 引用或 `fileName` 变更时通过 `$effect` 重置 `expandedCollapsedIds = new Set()`。

---

## 5. 测试与验证门禁

1. **单元测试（`node --test tests/*.test.mjs`）**：
   - `tests/review-annotations.test.mjs`：跨平台路径归一化（含 `\\?\`、NFD/NFC）、空白折叠与 300 字代理对安全截断、`reanchorAnnotations`（偏移/截断/跨块/改写 `stale`/重复段就近）、200 篇 LRU、`resolveReviewDisplayPath`（主目录相对 vs 外部源绝对 vs 根目录）、`formatReviewPrompt`（排序/缩进/`stale` 置末）。
   - `tests/reading-diff.test.mjs`：空变化短路、POSIX 尾换行无虚假空行、Frontmatter+正文增删改、`+N/-M` 累计与回退归零、3 行折叠（单行夹缝不折）、`>4000` 行及步数预算降级、`SnapshotLruMap` 20 篇淘汰。
2. **静态与编译门禁**：`cd src-tauri && cargo test --offline && cargo check --offline`、`npm run build`、`npx svelte-check`（新增与修改文件零错误）。
3. **真实启动运行程序 E2E 实测与截图核对**：原生 Tauri 启动烟雾测试 + Headless Chrome CDP 驱动完整验证 FR-0..FR-4（零噪音与开关、真实划词含 Frontmatter/Mermaid/KaTeX/表格/嵌套列表/WikiLink、叶子块伪元素边线与 `⌘F` 共存、代码块复制不拦截、`⌥⌘C` 与 5s 清空撤销、外部变更累计 Diff + 折叠展开 + 滚动保持 + 复制/打印隔离），并人工审阅截图。
