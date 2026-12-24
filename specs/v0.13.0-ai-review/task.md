# Task List: v0.13.0 AI 文档审阅工作台 MVP（AI Document Review Workbench）

- **关联意图**：[intent.md](./intent.md)（`Approved`）
- **关联规格**：[spec.md](./spec.md)（`Approved`）
- **关联设计**：[design.md](./design.md)（`Approved`）
- **状态**：`Completed`

---

## 任务清单

### Phase 1：纯逻辑模块与单元测试
- [x] **T1.1** 创建 `src/lib/review-annotations.ts`：实现跨平台路径归一化（含 Windows `\\?\` 与 macOS NFC/NFD）、`canonicalBasename`、统一文本净化与 300 字符代理对安全截断、`collectLeafSourceBlocks`（含 `<tr>` 终端块与紧凑嵌套 `<li>`）、`reanchorAnnotations`、`parseReviewStoreData`、`upsertFileAnnotations`（200 篇 LRU）、`resolveReviewDisplayPath`、`formatReviewPrompt`。
- [x] **T1.2** 创建 `src/lib/reading-diff.ts`：实现 POSIX 尾换行友好的行拆分、Myers O(ND) 行级 Diff + 4000 联合行 / 1200 编辑距离双重预算降级、3 行上下文折叠分组（单行夹缝不折）、`SnapshotLruMap`（20 篇会话快照 LRU）。
- [x] **T1.3** 创建 `tests/review-annotations.test.mjs` 与 `tests/reading-diff.test.mjs`，运行 `node --test tests/*.test.mjs` 全部通过。

### Phase 2：核心渲染/导出补强、双语文案与 3 个 Svelte 5 组件
- [x] **T2.1** 更新 `src/core/markdown.ts`：为 `md.renderer.rules.math_block` 补齐 `data-source-start` / `data-source-end`。
- [x] **T2.2** 更新 `src/lib/mermaid-diagrams.ts`：`renderMermaidDiagrams` 透传 `data-source-start` / `data-source-end` 到 `.mermaid-diagram`。
- [x] **T2.3** 更新 `src/lib/export-document.ts`：`rasterizeSvg` 增加 `viewBox` 属性字符串兜底解析，保障 Diff 隐藏态富文本复制 Mermaid SVG。
- [x] **T2.4** 更新 `src/lib/i18n.svelte.ts`：新增 `review.*`、`diff.*` 与 `settings.review_mode` 完整中英双语文案。
- [x] **T2.5** 创建 `src/lib/components/ReviewSelectionBar.svelte`（`.review-floating-bar` + `.review-popover`，含 IME 守卫、`⌘/Ctrl+Enter`、`Esc`）。
- [x] **T2.6** 创建 `src/lib/components/ReviewPanel.svelte`（278px 宽屏槽位 + 窄屏抽屉，含行内编辑、`cancelEditing()`、删除、清空、一键复制）。
- [x] **T2.7** 创建 `src/lib/components/ReadingDiffView.svelte`（`.review-diff-banner` + 只读 `.reading-diff-view` 双列行号与折叠区展开）。

### Phase 3：页面编排与主题/打印样式
- [x] **T3.1** 更新 `src/routes/+page.svelte`：
  - `reviewModeEnabled` 偏好开关与零噪音默认态；
  - 懒检测 `exists('review-annotations.dat', { baseDir: BaseDirectory.AppData })` + 顶层 `{ schemaVersion: 1, files }` 串行立即落盘；
  - 父目录防断链 `watch`（过滤 `access`、兼容 `/private/var` 与 `\\?\`）+ `focus` 串行刷新 + 空文件复读保护；
  - 手势感知 `handleMarkdownClick`（复制按钮永远放行、真实拖选防误触、左边缘坐标热区点击）+ 三击精准行号捕获；
  - 最内层叶子块 `.review-annotated-block` 装饰（含 `drawDiagrams` 异步重挂）；
  - 右侧 278px 槽位统一互斥（含 `.reading-context--standalone` 对齐与 `echoResizeObserver` 保护）；
  - 统一 `showToast` 清理旧直赋点 + `Copy / Clear / 5s Undo` 绑定文档状态机；
  - `enterDiffView`/`exitDiffView` 滚动与进度保护、`showDiffBody` 防白屏、Diff 态自动切回阅读态；
  - `⌥⌘C` / `Ctrl+Alt+C`（`event.code === 'KeyC'`）与 8 级全局 `Esc` 消费栈。
- [x] **T3.2** 更新 `src/style/index.less`：`.review-annotated-block` 左侧页边槽伪元素边线与角标、`tr.review-annotated-block` 首列内阴影、脉冲动画、`.reading-article--diff-hidden`、`@media print` 严格隔离。

### Phase 4：构建验证与真实程序启动 E2E 实测
- [x] **T4.1** 运行 `node --test tests/*.test.mjs`、`cargo test --offline`、`cargo check --offline`、`npm run build`、`npx svelte-check` 确认零错误零警告。
- [x] **T4.2** 实际启动原生 Tauri 烟雾测试 + Headless Chrome CDP 驱动真实界面执行 FR-0 / FR-1 / FR-2 / FR-3 / FR-4 全链路 E2E 测试，截取关键页面截图并人工视觉核对。
- [x] **T4.3** 清理临时脚本与测试进程，将 `task.md` 标为 `Completed` 并汇报交付结果。
