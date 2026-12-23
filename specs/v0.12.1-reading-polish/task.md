# Tasks: v0.12.1 阅读体验收官打磨（Reading Polish）

- **关联设计**：[design.md](./design.md)
- **状态**：`Completed`

---

## 任务清单

### T1. 纯逻辑模块与前端单元测试
- [x] 新增 `src/lib/workspace-paths.ts`（`parentDirectory`）与 `tests/workspace-paths.test.mjs`
- [x] 新增 `src/lib/frontmatter.ts`（`parseFrontmatter` 含行号保真）与 `tests/frontmatter.test.mjs`
- [x] 新增 `src/lib/wikilinks.ts`（`parseWikiLinkTarget`、`markdownItWikiLinks`、`resolveWikiLink`）与 `tests/wikilinks.test.mjs`
- [x] 升级 `src/lib/reading-presentation.ts`（`splitSearchTerms`、多词 `highlightParts`）并扩充 `tests/reading-presentation.test.mjs`
- [x] 实测中发现并修复 `src/lib/reading-links.ts` 的 `fragmentCandidates`（补齐小写短横线 slug 匹配以兼容 `#Shortcuts`、`#Design Principles` 等 WikiLink 标题锚点），并补充 `tests/reading-links.test.mjs` 单测

### T2. Rust 后端多词 AND 与文件名优先搜索
- [x] 在 `src-tauri/src/lib.rs` 拆分 `tokenize_search_query`、`contextual_excerpt_terms`、`search_document_content`、`rank_search_hits` 并升级 `search_content`
- [x] 在 `src-tauri/src/lib.rs` 补充多词 AND、文件名优先、跨行匹配、特殊字符与中英文单元测试，验证 `cargo test --offline`（11/11）全绿

### T3. 元信息条组件、Markdown 插件与双语词条
- [x] 更新 `src/core/markdown.ts`：复用 `parseFrontmatter` 保证行号同源、接入 `markdownItWikiLinks` 插件
- [x] 新增 `src/lib/components/DocumentMetaBar.svelte`（适配 5 套主题、折叠自定义属性、像素级对齐正文边距、打印友好）
- [x] 更新 `src/lib/i18n.svelte.ts` 补充 FR-1 / FR-2 / FR-3 完整中英文词条

### T4. 主界面集成与样式打磨
- [x] 更新 `src/routes/+page.svelte`：
  - FR-1：`openContainingFolder()`、`.reading-context--standalone` 与 `.single-reading-guide` 按钮
  - FR-2：升级 `scrollToSearchMatch` / `highlightSearchMatch` 多词定位高亮
  - FR-3：接入 `currentFrontmatter`、`showFrontmatter` 持久化与设置开关、`.reading-article-column` 包裹、`handleMarkdownClick` 的 `[[WikiLink]]` 拦截与单文件同目录降级解析
- [x] 更新 `src/style/index.less`：补充 `.md-wikilink` 5 主题样式与 `@media print` 隔离样式

### T5. 全量自动化测试与构建验证
- [x] `node --test tests/*.test.mjs`：**63/63** 通过
- [x] `cd src-tauri && cargo test --offline && cargo check --offline`：**11/11** 通过，零警告
- [x] `npm run build` 成功且零新增警告；`svelte-check` 对新增与修改模块零诊断错误

### T6. 启动程序端到端实测与回归修复（必选门禁）
- [x] 构建真实测试文档集（含 Frontmatter、多种 `[[WikiLink]]`、多词搜索样例与独立单文件）
- [x] 启动真实 Tauri 桌面程序（`npm run tauri dev` → Vite 1420 + `target/debug/tauri-app`）确认正常启动运行零崩溃，并清理进程释放 1420 端口
- [x] 启动端到端交互测试脚本驱动编译后完整应用，逐项验证 FR-1 / FR-2 / FR-3 全部 AC 并完成 5 张截图的视觉核对
- [x] 实测修复 1（本地相对图片防 404）：新增 `src/lib/relative-images.ts` 与 `tests/relative-images.test.mjs`，渲染阶段将相对图片 `src` 暂存为 `data-local-src` 避免 WebView 发起无效 HTTP 404 请求
- [x] 实测修复 2（拖拽打开重型项目目录防卡死与导航锁假死）：前后端目录扫描过滤 `node_modules`/`target`/`dist` 等目录并加入取消令牌与上限保护；`openSpecificFile` 加 `try/finally` + `nextFrame()` 超时兜底 + 图片/Mermaid 异步非阻塞加载；`openContainingFolder` 原子切换状态，并通过拖拽 + 打开含 `node_modules` 目录 + 关 Tab 端到端回归测试
- [x] 清理所有测试进程与临时目录，仓库工作区干净
