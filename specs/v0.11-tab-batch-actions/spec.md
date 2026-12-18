# Spec: 标签页批量管理与撤销（Tab Batch Actions & Undo）

- **关联意图**：[intent.md](./intent.md)
- **状态**：`Approved`（已确认）
- **适用平台**：macOS、Windows、Linux（Tauri 2 桌面端）

---

## 1. 术语与范围约定

- **标签集合（`TabSet`）**：当前工作区（或无工作区时）的 `{ tabs: ReaderTab[], activeId: string }`，每个 `ReaderTab` 包含自身阅读历史与滚动位置。
- **目标标签（Target Tab）**：用户右键点击的标签页（右键菜单场景），或当前激活标签页（标签栏右侧 `⋯` 菜单场景）。
- **快捷键约定**：`Mod` 表示 macOS 上的 `⌘`（`metaKey`），Windows / Linux 上的 `Ctrl`（`ctrlKey`）。

---

## 2. 功能需求（Functional Requirements）

### FR-1：标签页右键上下文菜单（Tab Context Menu）

#### 交互与行为
1. **触发与定位**：
   - 在标签栏（`.tab-strip`）中任意标签页上右键（`contextmenu`），阻止默认浏览器右键菜单，在指针位置弹出自定义上下文菜单。
   - 菜单位置根据视口宽高自动钳制，避免在窗口右侧或底部被裁切。
2. **菜单项与禁用条件**（按顺序）：
   - **关闭标签页（Close Tab）**：始终可用（等同点击该标签的 `×`）。
   - **关闭其他标签页（Close Other Tabs）**：仅当 `tabs.length > 1` 时可用。
   - **关闭右侧标签页（Close Tabs to the Right）**：仅当目标标签不是最后一个标签（`targetIndex < tabs.length - 1`）时可用。
   - **关闭左侧标签页（Close Tabs to the Left）**：仅当目标标签不是第一个标签（`targetIndex > 0`）时可用。
   - 分隔线
   - **重新打开关闭的标签页（Reopen Closed Tab）**：附平台快捷键提示（Windows/Linux 显示 `Ctrl+Shift+T`，macOS 显示 `⇧⌘T`）；仅当撤销栈非空时可用，栈空时禁用。
   - 分隔线
   - **关闭全部标签页（Close All Tabs）**：始终可用。
3. **关闭与互斥**：
   - 点击任意可用菜单项、点击菜单外任意位置、按 `Esc` 或窗口失焦时关闭菜单。
   - 打开标签右键菜单时自动关闭其他轻量下拉菜单（导出菜单、外部打开菜单、工作区切换菜单、标签栏 `⋯` 菜单）。

#### 验收标准（FR-1）
- **AC-1.1**：Given 已打开 4 个标签页 `[A, B, C, D]`，When 右键点击最左侧 `A`，Then 「关闭左侧标签页」为禁用态，「关闭右侧标签页」「关闭其他标签页」「关闭全部标签页」均可用。
- **AC-1.2**：Given 已打开 4 个标签页 `[A, B, C, D]`，When 右键点击最右侧 `D`，Then 「关闭右侧标签页」为禁用态，「关闭左侧标签页」可用。
- **AC-1.3**：Given 右键菜单已展开，When 按 `Esc` 或点击菜单外部，Then 菜单关闭且不影响正在阅读的内容或打开中的页内查找浮条。

---

### FR-2：标签栏右侧「⋯」管理菜单（Tab Strip Actions Menu）

#### 交互与行为
1. **展示位置**：当标签栏显示（`displayTabs.length > 1`）时，在尾部 `＋` 按钮旁展示低调的 `⋯` 按钮（支持键盘聚焦与 `aria-haspopup="menu"`）。
2. **菜单项**（以当前激活标签页 `activeTabId` 为基准目标）：
   - 关闭其他标签页
   - 关闭右侧标签页（当前标签在最右侧时禁用）
   - 关闭左侧标签页（当前标签在最左侧时禁用）
   - 分隔线
   - 重新打开关闭的标签页（附平台快捷键提示，撤销栈为空时禁用）
   - 分隔线
   - 关闭全部标签页
3. **关闭与互斥**：点击菜单项、外部点击或按 `Esc` 关闭，且与右键菜单及其他工具栏下拉互斥。

#### 验收标准（FR-2）
- **AC-2.1**：Given 已打开多个标签页且当前激活中间标签 `B`，When 点击标签栏右侧 `⋯` 按钮，Then 弹出菜单且「关闭其他 / 左侧 / 右侧 / 全部」均可用。
- **AC-2.2**：Given 仅剩 1 个标签页，When 观察顶部，Then 标签栏（含 `⋯` 按钮）保持隐藏。

---

### FR-3：批量关闭状态转移规则（Batch Close Semantics）

#### 行为规范
1. **关闭其他标签页（`closeOtherTabs(set, targetId)`）**：
   - 仅保留 `targetId`，`activeId` 变为 `targetId`。
   - 若 `targetId` 原本即是激活标签，**不重新加载文档、不重置滚动位置**；若原本激活的是其他标签，先保存当前阅读进度再切换到 `targetId`。
2. **关闭右侧标签页（`closeTabsToRight(set, targetId)`）**：
   - 移除 `index > targetIndex` 的所有标签。
   - 若原 `activeId` 位于保留集合内，保持 `activeId` 不变且不打断当前阅读；若原 `activeId` 被移除，保存进度并激活 `targetId`。
3. **关闭左侧标签页（`closeTabsToLeft(set, targetId)`）**：
   - 移除 `index < targetIndex` 的所有标签。
   - 若原 `activeId` 位于保留集合内，保持 `activeId` 不变且不打断当前阅读；若原 `activeId` 被移除，保存进度并激活 `targetId`。
4. **关闭全部标签页（`closeAllTabs()`）**：
   - 先保存当前文档阅读进度（`saveReadingProgress()`），然后重置为 1 个干净的知识库首页标签（无工作区时回到欢迎页/空标签），标签栏自动收起，**绝不关闭应用窗口**。
5. **持久化**：每次成功关闭后立即同步更新 `.settings.dat` 中的 `tabsByWorkspace`。
6. **零变化保护**：若目标不存在或实际被移除标签数为 `0`，不修改状态、不入撤销栈、不弹 Toast。

#### 验收标准（FR-3）
- **AC-3.1**：Given 标签 `[A, B, C, D]` 且当前激活 `C`，When 右键 `A` 执行「关闭其他」，Then 仅剩 `[A]` 且视图切换到 `A` 并恢复 `A` 的滚动位置。
- **AC-3.2**：Given 标签 `[A, B, C, D]` 且当前激活 `C`，When 右键 `B` 执行「关闭左侧」，Then 剩余 `[B, C, D]`，当前仍停留在 `C` 且滚动位置与页内查找状态不被打断。
- **AC-3.3**：Given 标签 `[A, B, C, D]` 且当前激活 `C`，When 右键 `B` 执行「关闭右侧」，Then 剩余 `[A, B]`，当前切换到 `B`。
- **AC-3.4**：Given 标签 `[A, B, C]` 且当前在工作区中阅读 `C`，When 执行「关闭全部」，Then `C` 的阅读进度已保存，应用切回单首页标签，标签栏收起，窗口保持打开。

---

### FR-4：即时撤销与快捷键恢复（Undo & Reopen Closed Tabs）

#### 交互与行为
1. **会话级撤销栈（Undo Stack）**：
   - 每次成功关闭标签（包括单个关闭 `closeTabById` 与 4 种批量关闭）前，保存一份不可变快照 `{ set: TabSet, closedCount: number }`（其中当前激活标签包含最新滚动位置 `scrollY`），压入内存撤销栈（容量上限 `10` 条，超出淘汰最旧条）。
   - 当用户**切换工作区**或**关闭工作区**时，清空撤销栈，避免跨知识库误恢复。
2. **Toast 一键撤销**：
   - 执行任意**批量关闭**（关闭其他 / 左侧 / 右侧 / 全部，且实际关闭数量 `>= 1`）后，底部展示带操作按钮的 Toast（持续 `5000ms`）：
     - 文案：`已关闭 N 个标签页` / `Closed N tab(s)`（关闭全部时可显示 `已关闭全部 N 个标签页` / `Closed all N tabs`）；
     - 附带「撤销 / Undo」按钮，点击立即执行恢复并关闭该 Toast。
   - 普通单个标签页关闭（点 `×` / 中键 / `⌘W`）不弹打扰式 Toast，但同样入撤销栈，支持 `Mod+Shift+T` 恢复。
3. **快捷键与跨平台恢复（`Ctrl+Shift+T` / `⇧⌘T`）**：
   - **Windows / Linux**（无原生顶部菜单栏）：前端全局键盘监听 `Ctrl+Shift+T`（同时匹配 `event.key.toLowerCase() === 't'` 或 `event.code === 'KeyT'`，防止 CapsLock/输入法大小写影响），且在标签右键菜单与尾部 `⋯` 菜单中均提供「重新打开关闭的标签页」鼠标入口与 `Ctrl+Shift+T` 提示。
   - **macOS**：在原生 `File` 菜单增加「Reopen Closed Tab（`⇧⌘T`）」触发 `menu://reopen-tab`，同时在右键菜单与尾部 `⋯` 菜单中提供鼠标入口与 `⇧⌘T` 提示。
   - 在非输入编辑状态且无顶层模态弹窗（全局搜索、媒体灯箱、新建工作区）阻挡时（**包含单标签/知识库首页状态**），执行恢复都会弹出撤销栈顶快照，完整还原该次关闭前的 `tabs`、`activeId` 与各标签阅读位置/历史，并持久化到 `.settings.dat`。
   - 支持连续按快捷键逐层回溯撤销栈；栈空时静默无操作。
   - 若被恢复的当前标签指向的文档已被外部删除，沿用既有 `readingError` 错误提示机制，不崩溃。

#### 验收标准（FR-4）
- **AC-4.1**：Given 打开 `[A, B, C, D]` 且在 `C` 滚动到 400px，When 执行「关闭全部」，Then 底部出现持续约 5 秒且含「撤销」按钮的 Toast；When 点击「撤销」，Then `[A, B, C, D]` 全部恢复，激活 `C` 且滚动位置回到约 400px。
- **AC-4.2**：Given 先单独关闭 `D`，再对 `[A, B, C]` 执行「关闭右侧（基于 `A`）」，When 按一次 `Mod+Shift+T`，Then 恢复为 `[A, B, C]`；When 再按一次 `Mod+Shift+T`，Then 恢复为 `[A, B, C, D]`。
- **AC-4.3**：Given 已关闭若干标签进入撤销栈，When 切换到另一个工作区后按 `Mod+Shift+T`，Then 不会把旧工作区的标签恢复到新工作区。
- **AC-4.4**：Given 撤销栈中连续记录超过 10 次关闭操作，Then 栈长度保持不超过 10，保留最近的 10 次记录。

---

## 3. 非功能需求（Non-Functional Requirements）

- **NFR-1（双语一致）**：所有新增菜单项、Tooltip、Toast 与撤销按钮文案均须提供简体中文与英文翻译，跟随 `locale` 实时切换。
- **NFR-2（主题与无障碍）**：右键菜单、`⋯` 菜单与可操作 Toast 复用既有 CSS 变量，兼容全部 5 套主题（Light / Dark / Newsprint / Terminal / Glass），支持 `role="menu"` / `role="menuitem"`、键盘与 `prefers-reduced-motion`。
- **NFR-3（Esc 分层不回归）**：`Esc` 优先级保持一致——标签菜单归入轻量下拉菜单层（低于模态弹窗与设置抽屉，高于页内查找浮条）。
- **NFR-4（零回归）**：既有单标签关闭、快捷键 `⌘T / ⌘W / ⌘1–9 / ⇧⌘W`（macOS 关闭窗口）、标签持久化与全部现有单测保持 100% 通过。
