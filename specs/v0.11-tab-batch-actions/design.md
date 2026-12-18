# Design: 标签页批量管理与撤销（Tab Batch Actions & Undo）

- **关联规范**：[spec.md](./spec.md)
- **状态**：`Approved`（已确认）

---

## 1. 模块划分与改动清单

保持核心逻辑可单测、UI 独立拆组件、主页面只做轻量状态粘合：

```text
src/
├── lib/
│   ├── tabs.ts                             # [修改] 新增批量关闭、可用性判定、撤销栈与菜单定位纯函数
│   ├── i18n.svelte.ts                      # [修改] 新增 tabs.* 批量关闭/撤销中英双语词条
│   └── components/
│       └── TabContextMenu.svelte           # [新增] 标签页右键菜单 & 尾部「⋯」共用菜单组件
├── routes/
│   └── +page.svelte                        # [修改] 接入右键触发、尾部「⋯」按钮、撤销栈、快捷键与可操作 Toast
└── style/
    └── index.less                          # [修改] @media print 隐藏 .tab-context-menu

src-tauri/src/
└── lib.rs                                  # [修改] macOS File 菜单增加 Reopen Closed Tab (CmdOrCtrl+Shift+T)

tests/
└── tabs.test.mjs                           # [修改] 补充批量关闭、可用性、撤销栈与菜单定位单元测试
```

---

## 2. 核心数据结构与纯函数设计（`src/lib/tabs.ts`）

### 2.1 批量关闭与可用性判定
```ts
export interface BatchCloseResult {
  next: TabSet;
  closedCount: number;
}

export interface TabBatchAvailability {
  canCloseOther: boolean;
  canCloseLeft: boolean;
  canCloseRight: boolean;
  canCloseAll: boolean;
}

export function tabBatchAvailability(tabs: ReaderTab[], targetId: string): TabBatchAvailability;
export function closeOtherTabs(set: TabSet, targetId: string): BatchCloseResult;
export function closeTabsToRight(set: TabSet, targetId: string): BatchCloseResult;
export function closeTabsToLeft(set: TabSet, targetId: string): BatchCloseResult;
export function closeAllTabs(set: TabSet, freshTabId: string): BatchCloseResult;
```

关键规则：
- `closeOtherTabs`：找不到 `targetId` 或 `tabs.length <= 1` 时返回 `{ next: set, closedCount: 0 }`；否则仅保留 `[target]` 且 `activeId = target.id`，`closedCount = set.tabs.length - 1`。
- `closeTabsToRight`：保留 `tabs.slice(0, index + 1)`，`closedCount = set.tabs.length - 1 - index`；若原 `activeId` 仍在保留数组中则保持 `set.activeId`，否则 `activeId = target.id`。
- `closeTabsToLeft`：保留 `tabs.slice(index)`，`closedCount = index`；若原 `activeId` 仍在保留数组中则保持 `set.activeId`，否则 `activeId = target.id`。
- `closeAllTabs`：若仅剩 1 个空首页标签（`tabs.length === 1 && !tabPath(tabs[0])`）返回 `{ next: set, closedCount: 0 }`；否则返回 `{ next: { tabs: [createTab(freshTabId)], activeId: freshTabId }, closedCount: set.tabs.length }`。

### 2.2 会话级撤销栈
```ts
export const TAB_UNDO_LIMIT = 10;

export interface TabUndoEntry {
  snapshot: TabSet;
  closedCount: number;
}

export function cloneTabSet(set: TabSet): TabSet;
export function pushTabUndo(
  stack: TabUndoEntry[],
  snapshot: TabSet,
  closedCount: number,
  limit?: number,
): TabUndoEntry[];
export function popTabUndo(stack: TabUndoEntry[]): {
  entry: TabUndoEntry | null;
  stack: TabUndoEntry[];
};
```
- `cloneTabSet` 深拷贝每个 `ReaderTab` 及其 `history` 数组，确保后续用户切换、滚动、前进/后退操作不会污染已保存的快照。
- `pushTabUndo` 在 `closedCount <= 0` 或 `snapshot.tabs.length === 0` 时返回原栈；否则追加深拷贝快照并截断保留最新 `TAB_UNDO_LIMIT`（10）条。

### 2.3 菜单视口边界钳制
```ts
export function clampMenuPosition(
  x: number,
  y: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): { x: number; y: number };
```
- 保证右键菜单和 `⋯` 菜单在窗口右边缘/底边缘附近打开时自动向左/向上回缩，不溢出视口。

---

## 3. UI 与交互集成设计

### 3.1 `TabContextMenu.svelte`
- 使用 `position: fixed; left: {pos.x}px; top: {pos.y}px; z-index: 70;` 渲染在根层，避免被 `.tab-strip` 的 `overflow-x: auto; overflow-y: hidden;` 裁切（这是标签栏下拉菜单最容易踩的布局坑！）。
- 通过 `showCloseSingle` 区分两种入口：
  - **标签右键菜单**：`showCloseSingle = true`，坐标为 `(event.clientX, event.clientY)`，目标为被右键的 `tab.id`；
  - **尾部 `⋯` 按钮菜单**：`showCloseSingle = false`，坐标锚定在按钮左下角（按菜单宽度右对齐），目标为 `activeTabId`。
- 两种入口均包含「重新打开关闭的标签页」（附平台快捷键 `<kbd>{isMac ? '⇧⌘T' : 'Ctrl+Shift+T'}</kbd>`，由 `canReopen` 控制禁用态），确保无原生顶部菜单栏的 Windows / Linux 用户用鼠标也能直接发现并点击恢复。
- 菜单挂载后通过 `clampMenuPosition` 结合视口尺寸确保完全可见。

### 3.2 `+page.svelte` 状态与零打断优化
1. **统一快照捕获 `captureLiveTabSet()`**：
   - 合并 `displayTabs` 并用当前 `Math.round(window.scrollY)` 更新激活标签的当前访问位，调用 `cloneTabSet` 生成不可变快照。
2. **零打断批量关闭 `applyBatchClose(kind, targetId)`**：
   - 先获取 `before = captureLiveTabSet()`；
   - 按 `kind` 计算 `{ next, closedCount }`，若 `closedCount === 0` 直接返回；
   - 若执行的是 `closeAll` 或目标移除了当前激活标签，先调用 `saveReadingProgress()`；
   - `tabUndoStack = pushTabUndo(tabUndoStack, before, closedCount)`；
   - **关键无打断判断**：检查 `next.activeId === activeTabId && tabPath(nextActive) === tabPath(beforeActive)`：
     - **为真**（例如关闭左侧/右侧未涉及当前标签，或对当前标签点关闭其他）：仅更新 `tabs = next.tabs` 并 `void syncStore()`，**不调用 `showTab`**，阅读位置、DOM 与页内查找高亮完全不受打断！
     - **为假**：更新 `tabs = next.tabs` 并 `await showTab(nextActive)`；
   - 调用增强版 `showToast(message, { durationMs: 5000, action: { label: t('tabs.undo'), onClick: () => void reopenClosedTabs() } })`。
3. **单标签关闭接入撤销栈**：
   - 在 `closeTabById(id)` 真正关闭标签（含最后 1 个文档标签退回知识库首页）前，把 `captureLiveTabSet()` 以 `closedCount: 1` 压入 `tabUndoStack`，但不弹打扰式 Toast，支持 `⇧⌘T` / `Ctrl+Shift+T` 立即拉回。
4. **撤销恢复 `reopenClosedTabs()`**：
   - 弹出栈顶 `entry`；关闭当前 Toast；更新 `tabs = cloneTabSet(entry.snapshot).tabs` 并 `await showTab(activeTab)`（自动恢复激活文档、滚动位置、前进/后退历史并持久化）。
5. **工作区隔离**：
   - `activateWorkspaceFolder` 与 `closeWorkspace` 中清空 `tabUndoStack = []` 并关闭 `tabMenu`。

### 3.3 跨平台快捷键与菜单（Windows / Linux / macOS）
- **Windows / Linux**：应用采用无原生顶部菜单栏的现代窗口，前端 `handleGlobalShortcut` 直接捕获 `(event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && (key === 't' || event.code === 'KeyT')`（非编辑态、无顶层模态弹窗拦截，且不限制 `tabs.length > 1`，确保「关闭全部」收起标签栏后仍可立即恢复）；同时右键菜单和尾部 `⋯` 菜单均内置「重新打开关闭的标签页（`Ctrl+Shift+T`）」鼠标入口。
- **macOS**：因为 macOS 原生菜单栏先于页面截获 `⌘` 快捷键，在 `macos_menu` 的 `File` 子菜单中新增：
  ```rust
  const MENU_REOPEN_TAB: &str = "reopen-tab";
  // File menu:
  // New Tab (CmdOrCtrl+T)
  // Reopen Closed Tab (CmdOrCtrl+Shift+T)
  // Close Tab (CmdOrCtrl+W)
  // ---
  // Close Window (CmdOrCtrl+Shift+W)
  ```
  `on_menu_event` 发射 `menu://reopen-tab`，前端 `onMount` 监听并调用 `reopenClosedTabs()`；右键菜单和尾部 `⋯` 菜单同样提供「重新打开关闭的标签页（`⇧⌘T`）」入口。

---

## 4. 风险与边界处理

1. **`.tab-strip` 的 `overflow-y: hidden` 裁切风险**：`TabContextMenu` 挂载在页面顶层并用 `position: fixed`，彻底规避被标签栏横向滚动容器裁切。
2. **右键关闭时 `navigating` 竞态**：若正在异步加载新文件（`navigating === true`），忽略批关与撤销触发，防止并发切文档乱序。
3. **可操作 Toast 计时器冲突**：当新 Toast 触发时清理旧定时器与旧 `toastAction`，点击「撤销」后立即清除 Toast 与定时器。

---

## 5. 测试与验证策略

1. **前端单元测试（`tests/tabs.test.mjs`）**：
   - `closeOtherTabs`（保留当前 / 保留非当前 / 单标签无变化 / 未知 ID）
   - `closeTabsToRight`（激活在左保持不变 / 激活在右切回目标 / 右键最右无变化）
   - `closeTabsToLeft`（激活在右保持不变 / 激活在左切回目标 / 右键最左无变化）
   - `closeAllTabs`（多标签清空为单首页 / 仅剩空首页无变化）
   - `tabBatchAvailability`（首、中、尾、单标签边界）
   - `pushTabUndo` / `popTabUndo` / `cloneTabSet`（深拷贝隔离、上限 10 淘汰、连续弹出、空栈）
   - `clampMenuPosition`（正常位置、靠右回缩、靠底回缩、极窄视口）
2. **Rust 编译与测试**：`cd src-tauri && cargo test && cargo check`
3. **前端构建与类型检查**：`node --test tests/*.test.mjs`、`npm run build`、确认新增/修改模块 `svelte-check` 零错误零警告。
