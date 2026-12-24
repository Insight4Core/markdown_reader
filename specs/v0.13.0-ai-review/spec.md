# Spec: v0.13.0 AI 文档审阅工作台 MVP（AI Document Review Workbench）

- **关联意图**：[intent.md](./intent.md)（`Approved`）
- **状态**：`Approved`（已通过 EGM Design Critic + Comprehension 双视角审校并获用户 Gate 2 确认）
- **适用平台**：macOS、Windows、Linux（Tauri 2 桌面端）

---

## 1. 功能需求（Functional Requirements）

### FR-0：单主线零噪音默认与总开关（Zero-Noise Progressive Disclosure）

确保 AI 文档审阅能力平滑融入 Pyrus 主线，对纯静态阅读用户零视觉、零存储、零性能打扰。

#### 交互与行为
1. **默认静默外观**：
   - 当当前文档**没有任何批注**且**未发生外部修改**时：
     - 顶栏不渲染任何新增常驻审阅按钮；
     - 正文不渲染任何段落 hover 批注图标、边线或额外控件；
     - 右侧审阅面板保持关闭；
     - 应用数据目录**不提前创建** `review-annotations.dat`（首次真正保存第 1 条批注前绝不调用该 Store 的 `save()`）。
2. **偏好设置总开关**：
   - 在设置抽屉「阅读体验」分区增加开关：**「启用文档审阅（划词批注与变更对比）」** / **"Enable document review (annotations & change diff)"**，持久化键 `reviewModeEnabled`（存入 `.settings.dat` Tauri Store，默认 `true`）。
   - **关闭 `reviewModeEnabled` 时**：
     - 立即隐藏划词悬浮条、批注输入卡、顶栏审阅按钮、审阅批注面板、正文块级批注边线以及外部更新 Diff 提示条（若正处于 Diff 视图则自动切回正常阅读态）；
     - 清除当前未决 Diff 提示并将内存对照快照推进至当前最新磁盘文本；关闭期间若发生外部修改，正文照常热刷新并**静默推进快照**，确保日后重新开启开关时不会弹出陈旧的过时 Diff；
     - 已保存的批注数据**不丢失**。
   - **重新开启 `reviewModeEnabled` 时**：
     - 立即恢复当前文档的顶栏审阅入口、正文批注边线（审阅面板默认保持收起），并对当前文档既有批注执行一次 FR-1.5 重定位校验以反映关闭期间的外部改动。

#### 验收标准（FR-0）
- **AC-0.1**：Given 全新打开一篇静态 `.md` 文档且未划词、未外部修改，Then DOM 中不存在审阅按钮、Diff 提示条、审阅面板和 `.review-annotated-block` 类，且应用数据目录中未生成 `review-annotations.dat`。
- **AC-0.2**：Given 文档已有 2 条批注且正处于 Diff 视图，When 在偏好设置关闭「启用文档审阅」并在外部修改该文件后再重新打开开关，Then 关闭后立即退回干净阅读态并隐藏全部审阅/Diff 控件；重新打开开关后不弹出关闭期间的旧 Diff，顶栏恢复「审阅 2」入口（面板保持收起），且既有批注按最新内容完成重定位展示。

---

### FR-1：非侵入式划词批注（Inline Review Annotations）

让读者像在 Google Docs 中一样针对任意正文片段留下修改意见，同时严格不改动原 `.md` 文件与用户的 Git 工作区。

#### 交互与行为
1. **划词触发、文本净化与防误触**：
   - 仅当 `reviewModeEnabled === true`、当前处于正常阅读态（非 Diff 视图）、且选区位于 `.md-reader__markdown-content` 内部且非折叠（`!selection.isCollapsed`）时触发。
   - **图片与 Mermaid 划词边界**：纯 `<img>`（无文字）不触发划词浮条；Mermaid 图表内部 SVG 节点也不单独触发精细划词（避免 SVG 碎片文本误定位），但拖选跨过图片/图表包含周边文字时允许正常批注且不误开灯箱；同时修复 `renderMermaidDiagrams()` 透传 `data-source-start` / `data-source-end` 到 `.mermaid-diagram` 容器，保证跨图表选区行号连续不缺失。
   - **精准防误触（不误杀正常点击）**：
     - 代码块复制按钮（`.md-reader__btn--copy`）**永远不拦截**；
     - 仅当本次鼠标手势发生了真实拖选（`pointerdown` → `pointerup` 位移超过阈值或选区在按下至抬起期间发生变化，产生非空选区）时，才抑制紧随其后的 `click` 事件（阻止链接跳转、`[[WikiLink]]` 导航、图片与 Mermaid 灯箱误触发）；不阻断用户在已有旧选区之后直接点击其他按钮/图片/链接。
   - 选区稳定后，在选区上方（距视口顶部空间不足时自动翻转至下方）弹出极简悬浮条：**「添加批注」**。
   - **统一文本净化函数 `extractCleanSelectionText`**：
     - 克隆选区内容（与 FR-1.5 重定位的块文本提取共用同一清洗规则），剔除 `.katex-mathml`、`.mermaid-diagram__paper`、`.md-reader__btn`、`.sr-only`、`button`、`script`、`style`、`noscript` 等非正文/重复隐藏节点；
     - 合并多余空白，单条 `quote` 上限 **300 字符**（超出截断并记录 `quoteTruncated = true`，展示/Prompt 时尾附 `…`，匹配重定位时使用未带人工 `…` 的原始截断前缀）。若清洗后为空白则不弹出浮条。
   - **物理行号捕获**：
     - 向上查找选区起止节点最近的 `[data-source-start]` 元素，取并集 `[minStart, maxEnd]` 作为 `lineStart`、`lineEnd`（均为 1-based 含 YAML Frontmatter 的物理文件行号）；若所在节点无行号映射（极少数裸 HTML 块），回退查找相邻或父级带行号块，最终兜底 `1–1`。
2. **添加 / 编辑 / 删除 / 清空批注**：
   - 点击「添加批注」后弹出轻量输入卡片（带原文引用预览、多行输入框、「保存（`⌘/Ctrl+Enter`）」「取消（`Esc`）」按钮）：
     - `comment.trim() === ''` 时禁用保存按钮；
     - 中文输入法组合态（`event.isComposing`）下，`⌘/Ctrl+Enter` 不误提交、按 `Esc` 不关闭卡片不丢草稿。
   - 批注数据结构（无冗余标签字段、无多态状态机）：
     ```ts
     interface ReviewAnnotation {
       id: string;
       filePath: string;        // 原始路径（用于展示与 Prompt）
       lineStart: number;       // 1-based 含 Frontmatter 物理行号
       lineEnd: number;
       quote: string;           // 净化后的引用文本（<= 300 字符，不含人工省略号）
       quoteTruncated?: boolean;
       comment: string;
       createdAt: number;
       stale?: boolean;         // 仅热刷新重定位失败时为 true
     }
     ```
   - 保存后自动展开当前文档的「审阅批注面板」，支持：
     - 点击任意非 `stale` 批注卡片：若当前在 Diff 视图则自动切回正常阅读态（保留顶部变更条），平滑滚动到对应最内层 `[data-source-start]` 块并触发一次柔和脉冲高亮；
     - 行内编辑 `comment`（同样校验非空与 IME `isComposing`）；
     - 删除单条批注；
     - **「清空全部」**（与 FR-2 Toast 的「清空本轮批注」共用同一清空动作）：立即清空当前文档全部批注、移除存储键、收起审阅面板与顶栏入口、清除正文边线；若被清空条数 **`>= 2`**，展示 5 秒无阻塞 Toast「已清空 N 条批注 · 撤销」（仅 1 条时直接清空不弹撤销）。5 秒内若用户切换文档或新建批注则自动收起撤销 Toast；点击「撤销」立即恢复被清空数组并落盘。
3. **正文块级提示与右侧槽位互斥（严格守住两栏不变量）**：
   - **零 `<mark>` 注入 & 最内层叶子块防重叠**：正文中仅对包含非 `stale` 批注 `lineStart` 的**最内层（最小行跨度）叶子块元素**添加 CSS 类 `review-annotated-block` 及 `data-review-count="N"`（仅统计该块上的非 `stale` 批注数，绝不向 `<ul>`/`<li>`/`<blockquote>` 祖先容器重复叠挂多层边线与角标）。点击角标/边线可展开审阅面板并定位到该块对应的批注。
   - **右侧 278px 槽位互斥（与 Knowledge Echoes 统一状态管理）**：
     - 宽屏（阅读区宽度 `>= 1100px`）：审阅批注面板与 Knowledge Echoes（右侧相关旧笔记卡片）共享同一 278px 右侧槽位（打开审阅面板时自动收起 Knowledge Echoes，打开 Knowledge Echoes 时自动收起审阅面板）；`echoResizeObserver` 从窄屏切宽屏时，若当前审阅面板已展开，**禁止自动展开 Knowledge Echoes**，绝不形成三栏并存。
     - 窄屏（`< 1100px`）：固定使用**右侧抽屉浮层**（带半透明遮罩，支持 `Esc` 与点击遮罩关闭），不另造第三种弹层形态。
   - 当当前文档批注总数 `N >= 1`（含 `stale`）时，顶栏显示紧凑入口按钮「审阅 `N`」点击展开/收起面板。
4. **独立持久化、跨平台路径归一化与容量治理**：
   - 独立存储在 Tauri Store 文件 **`review-annotations.dat`**（绝不写入 `.settings.dat`），顶层 JSON Schema 清晰可读，便于 `v0.14.0` MCP/CLI 直接复用：
     ```json
     {
       "schemaVersion": 1,
       "files": {
         "<canonicalPath>": {
           "filePath": "/original/Display/Path.md",
           "updatedAt": 1735000000000,
           "annotations": []
         }
       }
     }
     ```
   - 路径分桶键归一化（`canonicalAnnotationPath`）：统一 `/` 分隔符、去尾斜杠、执行 Unicode `NFC` 归一化；在 Windows 与 macOS 上对分桶键统一转小写（原始大小写保留在 `filePath` 字段用于展示与导出给 AI）。
   - 防抖异步落盘（~250ms），并在切换工作区/关闭窗口（`beforeunload`）时立即 flush 挂起写入；按 `updatedAt` LRU 最多保留 **200 篇**带批注文档；文档批注清空后删除对应键。
5. **热刷新后的渲染块重定位与「原文已变更」标记**：
   - 热刷新完成 DOM 渲染后，使用与划词**完全一致的净化规则**从当前 `.md-reader__markdown-content` 抽取按文档顺序排列的叶子块列表 `Array<{ lineStart, lineEnd, text }>`，交给纯函数 `reanchorAnnotations(annotations, blocks)`：
     1. 匹配探针取 `quote`（已不含人工 `…`，忽略连续空白差异与大小写差异）；
     2. 优先检查原 `[lineStart, lineEnd]`（放宽 ±2 行）对应的单块或相邻块拼接窗口是否包含探针：命中则更新 `lineStart`、`lineEnd` 并置 `stale = false`；
     3. 否则在全文单块及相邻块（最多 3 块）拼接窗口中查找距原 `lineStart` 最近的匹配：命中则更新 `lineStart`、`lineEnd` 并置 `stale = false`；
     4. 全文均不命中（原文已被 AI 改写或删除）：保留该批注在列表中并置 `stale = true`，卡片显示**「原文已变更」**标签，正文中不挂错误边线。

#### 验收标准（FR-1）
- **AC-1.1**：Given 文档顶部有 12 行 YAML Frontmatter、中间有 1 个 Mermaid 代码块、第 25 行为单行正文段落，When 拖选第 25 行段落中的一句话并输入批注保存，Then 捕获的 `lineStart = 25, lineEnd = 25`（严格 1-based 物理行号无偏移），仅该 `<p>` 叶子元素挂上 `.review-annotated-block` 与 `data-review-count="1"`，右侧审阅面板展示该批注，且原 `.md` 文件内容与 `mtime` 零变化。
- **AC-1.2**：Given 文档包含 `[[WikiLink]]`、KaTeX 行内公式、代码块（带复制按钮）与图片，When 拖选跨过 `[[WikiLink]]` 与 KaTeX 公式并松手，Then 不触发链接跳转；提取的 `quote` 不包含双份 KaTeX MathML 或复制按钮文字；且随后直接点击代码块复制按钮或图片时，复制与灯箱正常工作不被误拦截。
- **AC-1.3**：Given 已批注段落中执行 `⌘F` 页内查找并命中该段文字，随后关闭查找条，Then `.review-annotated-block` 与 `data-review-count` 完好、无残留 `mark.in-page-find` 节点，且点击批注卡片仍正常滚动定位。
- **AC-1.4**：Given 文档含 1 条 `**加粗**` 段落批注（位于 L20，含超 300 字符截断划词）和 1 条 L35 批注，When 外部在文件顶部插入 5 行并改写 L20 原文，Then 热刷新后原 L35 批注自动迁移至 L40 且边线保留，原 L20 批注标记为「原文已变更」、正文边线移除并保留在列表供核对；若仅在顶部插入 5 行未改写 L20，则超 300 字符截断批注仍能成功重定位至 L25 不误报 `stale`。
- **AC-1.5**：Given 重启 Pyrus 重开同一文件，Then 批注从 `review-annotations.dat` 完整恢复，`.settings.dat` 中不包含批注数据；清空全部后该文件路径键从 `review-annotations.dat` 移除。

---

### FR-2：一键复制结构化 AI 审阅反馈（Copy Review for Agent）

把当前文档的多条审阅批注瞬间转换成 Claude Code / Cursor / Codex 最易精准执行的标准 Markdown Prompt。

#### 交互与行为
1. **入口与无冲突快捷键**：
   - 仅当 `reviewModeEnabled === true` 且当前文档批注数 `N >= 1`（含 `stale`）时，在顶栏审阅入口旁及审阅批注面板底部展示**「复制审阅意见（N）」** / **"Copy review (N)"**。
   - 快捷键：**`⌥⌘C`**（macOS）/ **`Ctrl+Alt+C`**（Windows / Linux，避开浏览器/WebView DevTools 占用的 `⇧⌘C` / `Ctrl+Shift+C`），仅在 `reviewModeEnabled === true`、当前文档 `N >= 1`、非文本输入焦点、且无全屏/模态遮罩（`!globalSearchOpen && !newWorkspaceOpen && !lightboxItem && !drawerOpen && !(compactEchoMode && knowledgeEchoExpanded)`）时触发（在 Diff 视图下同样可用）。
2. **结构化 Prompt 输出规范**：
   - **固定英文结构框架**（确保各主流 LLM / CLI Agent 稳定解析，不随界面中英文切换而改变指令结构；用户的 `quote` 与 `comment` 原样保留中英文）。
   - **文件路径规则**：仅当当前文件严格位于主知识库 `folderPath` 子目录内时，输出规范化 `/` 分隔的相对路径（如 `specs/auth/plan.md`）；关联外部文件夹/单文件来源与独立单文件一律输出完整绝对路径，确保 Agent 精准定位。
   - **排序与多行格式**：非 `stale` 批注按 `lineStart` 升序（同行号按 `createdAt` 升序）排在前，`stale` 批注排在末尾；多行 `quote` 每行加 `> `（截断项末尾加 `…`），多行 `comment` 每行统一缩进 3 个空格以保持有序列表结构合法：
     ```markdown
     Please address the following comments on `specs/auth/plan.md`:

     1. **Lines 42–45**
        > Token expiry is set to 30 days by default.
        Change default expiry to 7 days and add refresh token rotation.

     2. **Line 88**
        > Write directly to global config.
        Use project-local config instead of mutating global settings.

     3. **(Original text changed)**
        > Legacy fallback behavior...
        Double-check whether this section is still needed.
     ```
3. **非打断反馈**：
   - 复制成功后弹出 5 秒无阻塞 Toast（如「已复制 3 条审阅意见，可直接粘贴给 AI」），附次级操作按钮**「清空本轮批注」**；点击该按钮执行与 FR-1.2「清空全部」完全一致的逻辑（`>= 2` 条时转为 5 秒可撤销 Toast），超时不点击则默认保留所有批注。

#### 验收标准（FR-2）
- **AC-2.1**：Given 主知识库内 `docs/plan.md` 有 3 条批注（Lines 42–45、Line 12 多行评论、以及 1 条 `stale`），When 点击「复制审阅意见（3）」或按 `⌥⌘C` / `Ctrl+Alt+C`，Then 剪贴板收到固定英文框架、按 `Line 12` → `Lines 42–45` → `(Original text changed)` 排序、路径为 `docs/plan.md`、多行评论缩进对齐的合法 Markdown，并弹出含「清空本轮批注」的无阻塞 Toast；若为独立单文件或外部关联源，路径输出完整绝对路径。
- **AC-2.2**：Given Toast 显示期间点击「清空本轮批注」（共 3 条），Then 批注立即清空、审阅面板收起、正文边线与顶栏审阅按钮消失，并弹出 5 秒「已清空 3 条批注 · 撤销」Toast；点击「撤销」后 3 条批注完整恢复。

---

### FR-3：热刷新变更对比（Reading Diff）

当 AI 代理或外部编辑器改写当前打开的文档后，让读者一眼看清改了哪几行、是否误伤其他段落或 Frontmatter。

#### 交互与行为
1. **防断链文件监听、会话快照与累计改动检测**：
   - **父目录监听防原子替换断链**：将打开文件时的监听升级为监视其父目录（`watch(parentDirectory(path), ..., { recursive: false, delayMs: 150 })` 并按规范化文件名过滤），彻底免疫 Claude Code / Cursor / Vim 等工具 `write temp + rename` 原子写入导致的单文件 inode 监听断链（支持左右分屏不切焦点实时刷新）；同时保留 `window` `focus` 时的磁盘内容兜底比对。
   - **空文件瞬态防抖**：监听到变更后防抖 ~150ms 读取；若读到空字符串但上次快照非空，延迟 150ms 复读一次确认是否真实清空，避免闪现假全删 Diff。
   - **会话级内存快照（LRU 20 篇）**：按 `canonicalAnnotationPath` 在会话内存中缓存每篇已打开文档的对照起点文本（同一会话内切标签/切文档不丢；退出应用后清空，属于 MVP 明确边界）。
   - 当 `reviewModeEnabled === true` 且磁盘文本与对照起点存在差异时，通过纯函数行级 Diff 算法计算**累计改动**（覆盖整份文件含 YAML Frontmatter）：
     - 若总行数超出性能护栏（`oldLines.length + newLines.length > 4000` 或 Diff 步数超预算），不阻塞主线程，变更条降级显示**「文件已更新（文档较大，跳过行级对比）· 已阅」**（不展示「查看改动」）；
     - 否则在阅读区顶部展示轻量变更条：**「文件已更新：+N / -M 行」** + **「查看改动」** + **「已阅」**；若外部修改回退到与起点完全一致（`N === 0 && M === 0`），提示条自动消失。
2. **纯源码行级 Unified Diff 视图与交互协同**：
   - 点击「查看改动」切入源码 Unified Diff 视图（按钮切换为「返回阅读」）：
     - **保持 `.md-reader__markdown-content` 挂载不卸载**（使用专属隐藏类 `.reading-article--diff-hidden` 隐藏，确保切回阅读态保留本地图片/Mermaid 与滚动位置，且复制/打印可随时读取纯净正文）；
     - 展示双列物理行号（旧行号 | 新行号）、红删（`-`）绿增（`+`）行高亮；默认仅展示改动块及上下各 3 行上下文，中间连续未改动行折叠为可点击展开的**「展开省略的 K 行」**；
     - Diff 视图期间若外部再次修改文件，自动实时重算为「对照起点 → 最新磁盘文本」的累计改动；
     - 切换标签页再切回时，默认回到正常阅读态（但顶部「文件已更新：+N / -M 行 · 查看改动 · 已阅」变更条保留，方便一键再看 Diff）。
   - **与阅读器既有交互协同**：
     - 进入 Diff 视图时自动关闭 `FindBar` 与划词浮条；
     - 在 Diff 视图下按 `⌘/Ctrl+F`、点击侧栏 TOC 目录项、或点击右侧审阅面板的批注卡片时：**自动切回正常阅读态（保留顶部变更条）**并立即执行查找/跳转；
     - 点击**「已阅」**后：将当前最新磁盘文本更新为新的对照起点，隐藏变更提示条，若正处于 Diff 视图则自动切回正常阅读态。
   - 文件若被外部删除，复用既有 `readingError` 友好提示，不崩溃。
3. **导出与打印严格隔离**：
   - 无论处于阅读态还是 Diff 态，执行「复制为富文本」「复制 Markdown 原文」「导出 PDF / 打印」一律输出**纯净的最新完整正文**。
   - `@media print` 强制隐藏 `.reading-diff-view`、`.review-diff-banner`、`.review-panel`、`.review-floating-bar`、`.review-popover` 以及 `.review-annotated-block` 的边线/角标装饰，同时强制 `.md-reader__markdown-content { display: block !important; }`，确保 Diff 态下按 `⌘P` 打印绝不白纸或带出红绿源码。

#### 验收标准（FR-3）
- **AC-3.1**：Given 打开含 Frontmatter 与 20+ 行正文的 `plan.md`，When 外部工具通过原子 `write + rename` 替换 Frontmatter `status` 1 行、新增 3 行、删除 1 行，Then 即使 Pyrus 未切焦点也自动刷新并在顶部显示「文件已更新：+4 / -2 行 · 查看改动 · 已阅」；点击「查看改动」清晰呈现 Frontmatter 与正文红删绿增行号及中间可展开的折叠省略区。
- **AC-3.2**：Given 外部连续两次修改 `plan.md`（V0 → V1 → V2）期间未点「已阅」，Then 变更条与 Diff 显示 `V0 → V2` 累计改动；切去另一标签页再切回后变更条仍保留（切回默认阅读态）；若外部再把文件恢复为 V0，变更条自动消失。
- **AC-3.3**：Given 在阅读态或 Diff 态点击「已阅」，Then 变更条消失并回到阅读态；随后再次修改文件时仅从新快照开始累计。
- **AC-3.4**：Given 正处于 Diff 视图且文档含批注，When 执行「复制为富文本」「复制 Markdown 原文」或触发 `@media print` 打印，Then 均输出完整的最新纯净正文，完全不含空白页、Diff 红绿块、批注边线与批注面板。

---

### FR-4：全局键盘 `Esc` 分层顺序（Interaction Layering）

新增浮层与现有浮层严格遵循由顶至底的单一 `Esc` 消费顺序，避免一次 `Esc` 误关底层控件：
1. 顶层 `<dialog>`（`MediaLightbox` / 全局搜索 `command-palette` / 窄屏 `echo-peek`）→ 由各自 `oncancel` 处理，不向下穿透；
2. `newWorkspaceOpen` 弹窗；
3. 设置 `drawerOpen` 与窄屏审阅抽屉；
4. 顶部下拉菜单（`exportMenuOpen` / `externalMenuOpen` / `workspaceSwitcherOpen` / `tabMenu`）；
5. 批注输入/编辑卡片（守卫 `!event.isComposing`，且 `stopPropagation()`）；
6. 划词悬浮条（`添加批注`）；
7. `findBarOpen` 页内查找条。
（Diff 视图通过「返回阅读」按钮切回，不与 `Esc` 抢占冲突。）

---

## 2. 非功能需求与验收门禁（NFR & Verification Gate）

- **NFR-1（双语一致）**：全部新增 UI 开关、按钮、提示条、面板、Toast、空态文案提供完整简体中文与英文翻译（`src/lib/i18n.svelte.ts`）；Agent Prompt 模板按 FR-2.2 固定英文框架以保证跨 Agent 稳定解析。
- **NFR-2（5 套主题与打印兼容）**：全部新增组件复用现有 CSS 变量，适配 Light / Dusk / Paper / Terminal / Glass 5 套主题，且与 `@media print` 零冲突。
- **NFR-3（性能与向后兼容）**：
  - 纯阅读路径零 `review-annotations.dat` 写入；大文件 Diff 超过 `4000` 联合行或算法预算自动降级为紧凑提示条，绝不冻结主线程；
  - `.settings.dat` 仅新增可选布尔键 `reviewModeEnabled`（默认 `true`），老配置平滑升级。
- **NFR-4（自动化测试与启动实测门禁）**：
  - 所有新增纯逻辑（`review-annotations.ts` 路径归一化/重定位/截断探针/LRU/Prompt 格式化、`reading-diff.ts` 行级 Unified Diff 与 hunk 折叠及大文件降级）均配齐 `node --test` 单元测试且全绿；
  - `npm run build`、`cargo test --offline`、`cargo check --offline`、`svelte-check`（新增/修改模块）零错误零警告；
  - **必须实际启动运行程序执行端到端交互实测与截图核对**：完整走通 FR-0（零噪音默认 & 总开关）、FR-1（划词批注 + 叶子块边线 + `⌘F` 共存 + 跨链接不误触 + 热刷新重定位/原文已变更）、FR-2（`⌥⌘C`/按钮结构化 Prompt + Toast 清空/撤销）、FR-3（原子替换累计 Diff + 折叠展开 + 已阅 + Diff 态复制/打印隔离），肉眼核对截图无视觉和交互缺陷后方可交付。
