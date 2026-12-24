<script lang="ts">
  import { open, ask } from '@tauri-apps/plugin-dialog';
  import { readFile, readTextFile, writeTextFile, mkdir, exists, watch, readDir, BaseDirectory } from '@tauri-apps/plugin-fs';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { load } from '@tauri-apps/plugin-store';
  import { resolve, dirname, join } from '@tauri-apps/api/path';
  import { i18nState, t, systemLanguageTag } from '$lib/i18n.svelte';
  import { resolveLocale } from '$lib/locale';
  import { articleHtmlForClipboard } from '$lib/export-document';
  import { renderMermaidDiagrams } from '$lib/mermaid-diagrams';
  import {
    createTab,
    tabPath,
    findTabShowing,
    insertAfter,
    closeTab,
    cycleTab,
    tabByNumber,
    trimHistory,
    restoreTabs,
    tabBatchAvailability,
    closeOtherTabs,
    closeTabsToRight,
    closeTabsToLeft,
    closeAllTabs,
    cloneTabSet,
    pushTabUndo,
    popTabUndo,
    type ReaderTab,
    type TabSet,
    type TabUndoEntry,
  } from '$lib/tabs';
  import { writeHtml, writeText as writeClipboardText } from '@tauri-apps/plugin-clipboard-manager';
  import { check } from '@tauri-apps/plugin-updater';
  import { relaunch } from '@tauri-apps/plugin-process';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { mdRender } from '@/core/markdown';
  import { tick, onMount, untrack } from 'svelte';
  import { fade, fly, slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { parseReadingLink, fragmentCandidates } from '$lib/reading-links';
  import { readingPercent, unfinishedDocuments, groupSearchHits, highlightParts, splitSearchTerms, documentContext, changeStatus, documentLocation } from '$lib/reading-presentation';
  import { parentDirectory, shouldIgnoreDirectory } from '$lib/workspace-paths';
  import { parseFrontmatter, type DocumentFrontmatter } from '$lib/frontmatter';
  import { parseWikiLinkTarget, resolveWikiLink } from '$lib/wikilinks';
  import { applyInPageHighlights, clearInPageHighlights, nextMatchIndex, sanitizeFindSeed, setActiveHighlight } from '$lib/in-page-find';
  import { DEFAULT_TYPOGRAPHY, FONT_SIZE_MIN, FONT_SIZE_MAX, WIDTH_PRESETS, LINE_HEIGHT_PRESETS, normalizeTypography, isDefaultTypography, typographyCssVars, type ReadingTypography } from '$lib/reading-typography';
  import { shouldOpenImageLightbox, scopeSvgIds } from '$lib/media-lightbox';
  import { recordRecentWorkspace, removeRecentWorkspace, restoreRecentWorkspaces } from '$lib/recent-workspaces';
  import FindBar from '$lib/components/FindBar.svelte';
  import MediaLightbox, { type LightboxItem } from '$lib/components/MediaLightbox.svelte';
  import WorkspaceSwitcher from '$lib/components/WorkspaceSwitcher.svelte';
  import TabContextMenu from '$lib/components/TabContextMenu.svelte';
  import DocumentMetaBar from '$lib/components/DocumentMetaBar.svelte';
  import ReviewSelectionBar from '$lib/components/ReviewSelectionBar.svelte';
  import ReviewPanel from '$lib/components/ReviewPanel.svelte';
  import ReadingDiffView from '$lib/components/ReadingDiffView.svelte';
  import {
    REVIEW_STORE_SCHEMA_VERSION,
    canonicalAnnotationPath,
    canonicalBasename,
    normalizeQuoteText,
    extractCleanTextFromFragment,
    collectLeafSourceBlocks,
    reanchorAnnotations,
    createEmptyReviewStoreData,
    parseReviewStoreData,
    upsertFileAnnotations,
    resolveReviewDisplayPath,
    formatReviewPrompt,
    type PlatformKind,
    type ReviewAnnotation,
    type ReviewAnnotationsStoreData,
  } from '$lib/review-annotations';
  import {
    computeReadingDiff,
    SnapshotLruMap,
    type ReadingDiffResult,
  } from '$lib/reading-diff';
  import '@/style/index.less';

  onMount(() => {
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotionPreference = () => reducedMotion = motionPreference.matches;
    updateMotionPreference();
    motionPreference.addEventListener('change', updateMotionPreference);
    let unlistenPromise: ReturnType<typeof listen> | null = null;
    let unlistenDrop: (() => void) | null = null;
    const menuUnlisteners: ReturnType<typeof listen>[] = [];
    let echoResizeObserver: ResizeObserver | null = null;
    const dayRefreshTimer = window.setInterval(() => currentDayKey = localDayKey(), 60000);
    // Notes written by other apps (often AI tools) should show up without a manual refresh.
    const refreshRecentChanges = () => {
      if (folderPath && !filePath) recentChangesRefresh += 1;
      if (filePath && !navigating) void checkExternalDiskChange(filePath);
    };
    const recentChangesTimer = window.setInterval(refreshRecentChanges, RECENT_CHANGES_POLL_MS);
    window.addEventListener('focus', refreshRecentChanges);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') void flushReviewSave();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    if ('__TAURI_INTERNALS__' in window) {
      unlistenPromise = listen<string | string[]>('sys-open-file', (event) => {
        const payload = event.payload;
        const incoming = Array.isArray(payload) ? payload : typeof payload === 'string' ? [payload] : [];
        if (incoming.length > 0) {
          void openIncomingMarkdownPaths(incoming);
        }
      });
      void invoke<string[]>('drain_pending_open_files')
        .then(pending => {
          if (Array.isArray(pending) && pending.length > 0) {
            void openIncomingMarkdownPaths(pending);
          }
        })
        .catch(() => {});
      menuUnlisteners.push(
        listen('menu://new-tab', () => void openHomeTab()),
        listen('menu://reopen-tab', () => void reopenClosedTabs()),
        listen('menu://close-tab', () => void closeTabById())
      );
      getCurrentWindow().onDragDropEvent((event) => {
        if (event.payload.type === 'over') {
          isFileDragOver = true;
        } else if (event.payload.type === 'drop') {
          isFileDragOver = false;
          void handleDroppedPaths(event.payload.paths);
        } else {
          isFileDragOver = false;
        }
      }).then(unlisten => { unlistenDrop = unlisten; });
    }
    window.addEventListener('scroll', saveReadingProgress, { passive: true });
    // Capture before SvelteKit's delegated router interprets note links as app routes.
    document.addEventListener('click', handleMarkdownClick, true);
    // Middle-click on a note link opens it in a new tab.
    document.addEventListener('auxclick', handleMarkdownClick, true);
    document.addEventListener('pointerdown', handleArticlePointerDown, true);
    document.addEventListener('pointerup', handleArticlePointerUp, true);
    document.addEventListener('selectionchange', handleDocumentSelectionChange);
    const handleArticleKeyup = (event: KeyboardEvent) => {
      if (!reviewModeEnabled || showDiffBody || !filePath) return;
      if (event.shiftKey || event.key === 'Shift' || event.key.startsWith('Arrow')) {
        evaluateArticleSelection();
      }
    };
    document.addEventListener('keyup', handleArticleKeyup);
    const handleGlobalShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const editing = target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (!editing && !drawerOpen && !globalSearchOpen && !newWorkspaceOpen && !(compactEchoMode && knowledgeEchoExpanded)) {
        if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
          event.preventDefault();
          void navigateReadingHistory(event.key === 'ArrowLeft' ? -1 : 1);
        }
        if ((event.metaKey || event.ctrlKey) && event.code === 'Backslash') {
          event.preventDefault();
          toggleSidebar();
        }
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !globalSearchOpen && !newWorkspaceOpen && !lightboxItem) {
        const key = event.key.toLowerCase();
        // On macOS ⌘T/⇧⌘T/⌘W come from the File menu (the menu sees them before the page does).
        if (!isMac && !event.shiftKey && key === 't') { event.preventDefault(); void openHomeTab(); }
        else if (!isMac && !editing && event.shiftKey && (key === 't' || event.code === 'KeyT')) { event.preventDefault(); void reopenClosedTabs(); }
        else if (!isMac && !event.shiftKey && key === 'w') { event.preventDefault(); void closeTabById(); }
        else if (/^[1-9]$/.test(event.key) && tabs.length > 1) {
          const id = tabByNumber(displayTabs, Number(event.key));
          if (id) { event.preventDefault(); void activateTab(id); }
        } else if (isMac && event.metaKey && event.shiftKey && ['BracketRight', 'BracketLeft'].includes(event.code) && tabs.length > 1) {
          event.preventDefault();
          void activateTab(cycleTab({ tabs: displayTabs, activeId: activeTabId }, event.code === 'BracketRight' ? 1 : -1));
        }
      }
      if (event.ctrlKey && event.key === 'Tab' && tabs.length > 1) {
        event.preventDefault();
        void activateTab(cycleTab({ tabs: displayTabs, activeId: activeTabId }, event.shiftKey ? -1 : 1));
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f' && filePath) {
        if (!globalSearchOpen && !newWorkspaceOpen && !lightboxItem) {
          event.preventDefault();
          openFindBar();
        }
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'p' && filePath) {
        // Print the note, not the app window.
        event.preventDefault();
        void exportPdf();
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openGlobalSearch();
      }
      const copyReviewCombo =
        ((isMac && event.metaKey && event.altKey && !event.ctrlKey) ||
          (!isMac && event.ctrlKey && event.altKey && !event.metaKey)) &&
        !event.shiftKey &&
        event.code === 'KeyC';
      if (
        copyReviewCombo &&
        reviewModeEnabled &&
        filePath &&
        currentAnnotations.length > 0 &&
        !editing &&
        !globalSearchOpen &&
        !newWorkspaceOpen &&
        !lightboxItem &&
        !drawerOpen &&
        !(compactEchoMode && knowledgeEchoExpanded)
      ) {
        event.preventDefault();
        void copyReviewPrompt();
      }
      if (event.key === 'Escape') {
        if (event.isComposing) return;
        isFileDragOver = false;
        if (lightboxItem || globalSearchOpen || (compactEchoMode && knowledgeEchoExpanded)) {
          // Handled by the active top-layer <dialog> cancel event.
        } else if (newWorkspaceOpen && !isCreatingWorkspace) {
          newWorkspaceOpen = false;
        } else if (drawerOpen) {
          drawerOpen = false;
        } else if (exportMenuOpen || externalMenuOpen || workspaceSwitcherOpen || tabMenu) {
          exportMenuOpen = false;
          externalMenuOpen = false;
          workspaceSwitcherOpen = false;
          tabMenu = null;
        } else if (selectionBarMode === 'composer') {
          dismissSelectionBar();
        } else if (reviewPanelEditing) {
          reviewPanelRef?.cancelEditing();
        } else if (compactEchoMode && reviewPanelOpen) {
          reviewPanelOpen = false;
        } else if (selectionBarMode === 'pill') {
          dismissSelectionBar();
        } else if (findBarOpen) {
          closeFindBar();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalShortcut);
    const closeMenusOnOutsideClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (exportMenuOpen && !target?.closest?.('.export-menu')) exportMenuOpen = false;
      if (externalMenuOpen && !target?.closest?.('.external-menu')) externalMenuOpen = false;
      if (workspaceSwitcherOpen && !target?.closest?.('.workspace-switcher')) workspaceSwitcherOpen = false;
      if (tabMenu && !target?.closest?.('.tab-context-menu') && !target?.closest?.('.tab-strip__more')) tabMenu = null;
    };
    const closeTabMenuOnWindowChange = () => {
      if (tabMenu) tabMenu = null;
      if (isFileDragOver) isFileDragOver = false;
      if (selectionBarMode === 'pill') dismissSelectionBar();
      else if (selectionBarMode === 'composer') clampComposerPosition();
    };
    const handleWindowScrollSelection = () => {
      if (selectionBarMode === 'pill') dismissSelectionBar();
    };
    window.addEventListener('click', closeMenusOnOutsideClick);
    window.addEventListener('blur', closeTabMenuOnWindowChange);
    window.addEventListener('resize', closeTabMenuOnWindowChange);
    window.addEventListener('scroll', handleWindowScrollSelection, { passive: true });
    requestAnimationFrame(() => {
      const readingBody = document.querySelector('.md-reader__body');
      if (!readingBody || typeof ResizeObserver === 'undefined') return;
      echoResizeObserver = new ResizeObserver(entries => {
        const isCompact = (entries[0]?.contentRect.width || 0) < 1100;
        if (isCompact === compactEchoMode) return;
        compactEchoMode = isCompact;
        if (isCompact) {
          reviewPanelOpen = false;
          knowledgeEchoExpanded = false;
        } else if (!reviewPanelOpen) {
          knowledgeEchoExpanded = true;
        }
      });
      echoResizeObserver.observe(readingBody);
    });
    return () => {
      motionPreference.removeEventListener('change', updateMotionPreference);
      window.removeEventListener('scroll', saveReadingProgress);
      window.removeEventListener('scroll', handleWindowScrollSelection);
      document.removeEventListener('click', handleMarkdownClick, true);
      document.removeEventListener('pointerdown', handleArticlePointerDown, true);
      document.removeEventListener('pointerup', handleArticlePointerUp, true);
      document.removeEventListener('selectionchange', handleDocumentSelectionChange);
      document.removeEventListener('keyup', handleArticleKeyup);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('keydown', handleGlobalShortcut);
      window.removeEventListener('click', closeMenusOnOutsideClick);
      window.removeEventListener('blur', closeTabMenuOnWindowChange);
      window.removeEventListener('resize', closeTabMenuOnWindowChange);
      if (findTimer) clearTimeout(findTimer);
      clearExternalRefreshTimer();
      window.clearInterval(dayRefreshTimer);
      window.clearInterval(recentChangesTimer);
      window.removeEventListener('focus', refreshRecentChanges);
      echoResizeObserver?.disconnect();
      unlistenPromise?.then(unlisten => unlisten());
      unlistenDrop?.();
      menuUnlisteners.forEach(unlisten => unlisten.then(stop => stop()));
      document.removeEventListener('auxclick', handleMarkdownClick, true);
    };
  });

  let markdownHtml = $state('<div style="text-align: center; margin-top: 40vh; color: #888;">Double click anywhere or click the gear to open a markdown file.</div>');
  let filePath = $state('');
  type ReadingVisit = { path: string; position: number; fromEcho: boolean };
  let readingHistory = $state<ReadingVisit[]>([{ path: '', position: 0, fromEcho: false }]);
  let readingHistoryIndex = $state(0);
  // Tabs. The active tab's history lives in readingHistory/readingHistoryIndex above;
  // `tabs` holds a snapshot of every tab and is refreshed whenever the reader switches.
  let tabs = $state<ReaderTab[]>([]);
  let activeTabId = $state('');
  let tabsByWorkspace = $state<Record<string, { tabs: ReaderTab[]; activeId: string }>>({});
  let tabsDiscovered = $state(false);
  let tabUndoStack = $state<TabUndoEntry[]>([]);
  let tabMenu = $state<{ targetId: string; x: number; y: number; showCloseSingle: boolean } | null>(null);
  let tabSequence = 0;
  let displayTabs = $derived(tabs.map(tab => tab.id === activeTabId ? { ...tab, history: readingHistory, index: readingHistoryIndex } : tab));
  let tabMenuAvailability = $derived(tabMenu ? tabBatchAvailability(displayTabs, tabMenu.targetId) : { canCloseOther: false, canCloseLeft: false, canCloseRight: false, canCloseAll: false });
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
  const isWindows = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent);
  const currentPlatform: PlatformKind = isMac ? 'mac' : isWindows ? 'win' : 'linux';
  let navigating = $state(false);
  let navigationRequest = 0;
  let workspaceScanRequest = 0;
  const MAX_SCAN_ENTRIES = 1500;
  
  let drawerOpen = $state(false);
  let reducedMotion = $state(false);
  const appearanceThemes = ['light', 'dark', 'newsprint', 'terminal', 'glass'];
  let showSidebar = $state(true);
  let showFrontmatter = $state(true);
  let reviewModeEnabled = $state(true);
  let currentFrontmatter = $state<DocumentFrontmatter | null>(null);
  let reviewStore: any = null;
  let reviewStoreData = $state<ReviewAnnotationsStoreData>(createEmptyReviewStoreData());
  let reviewSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let reviewSaveChain: Promise<void> = Promise.resolve();
  let reviewPanelOpen = $state(false);
  let reviewPanelEditing = $state(false);
  let reviewPanelRef = $state<{ cancelEditing: () => void } | undefined>(undefined);
  let activeReviewAnnotationId = $state<string | null>(null);
  let selectionBarRef = $state<{ hasDraftText: () => boolean } | undefined>(undefined);
  let selectionBarMode = $state<'hidden' | 'pill' | 'composer'>('hidden');
  let selectionBarPos = $state({ left: 0, top: 0 });
  let pendingSelection = $state({ lineStart: 1, lineEnd: 1, quote: '', quoteTruncated: false });
  let lastRenderedRaw = '';
  const diffSnapshots = new SnapshotLruMap();
  let currentDiff = $state<ReadingDiffResult | null>(null);
  let diffViewOpen = $state(false);
  let preDiffScrollY = 0;
  let externalRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshInFlight = false;
  let refreshPending = false;
  let activeToastTag: 'review-copy' | 'review-undo' | null = null;
  let pendingReviewUndo: { canonicalKey: string; filePath: string; annotations: ReviewAnnotation[] } | null = null;
  let articlePointerDown = { active: false, x: 0, y: 0, prevSel: '' };
  let suppressNextArticleClickUntil = 0;
  let currentCanonicalKey = $derived(filePath ? canonicalAnnotationPath(filePath, currentPlatform) : '');
  let currentAnnotations = $derived<ReviewAnnotation[]>(
    currentCanonicalKey ? (reviewStoreData.files[currentCanonicalKey]?.annotations ?? []) : []
  );
  let showDiffBody = $derived(reviewModeEnabled && diffViewOpen && Boolean(currentDiff && !currentDiff.tooLarge));
  let activeRightRail = $derived<'review' | 'echo' | null>(
    !filePath
      ? null
      : (reviewModeEnabled && reviewPanelOpen && currentAnnotations.length > 0)
        ? 'review'
        : (knowledgeEchoExpanded && (knowledgeEchoLoading || knowledgeEchoes.length > 0))
          ? 'echo'
          : null
  );
  let showDesktopRightRail = $derived(!compactEchoMode && activeRightRail !== null);
  let currentTheme = $state('light');
  let appFont = $state('auto');
  let readingTypography = $state<ReadingTypography>({ ...DEFAULT_TYPOGRAPHY });
  let typographyVars = $derived(typographyCssVars(readingTypography));
  let typographyIsDefault = $derived(isDefaultTypography(readingTypography));
  let externalEditor = $state('');
  let externalMenuOpen = $state(false);
  let recentWorkspaces = $state<string[]>([]);
  let workspaceSwitcherOpen = $state(false);
  let findBarOpen = $state(false);
  let findQuery = $state('');
  let findMarks: HTMLElement[] = [];
  let findMatchCount = $state(0);
  let findActiveIndex = $state(-1);
  let findBarRef = $state<{ focusInput: (selectAll?: boolean) => void } | undefined>(undefined);
  let findTimer: ReturnType<typeof setTimeout> | null = null;
  let findReturnFocus: HTMLElement | null = null;
  let lightboxItem = $state<LightboxItem | null>(null);
  let lightboxReturnFocus: HTMLElement | null = null;
  /** False while the language follows the system; true once the reader picks one in Settings. */
  let localeChosen = $state(false);
  let exportMenuOpen = $state(false);
  let customFontInput = $state('');
  
  let sidebarTab = $state<'files' | 'toc'>('toc');
  let folderPath = $state('');
  type FolderEntry = {name: string, path: string, depth: number, isDir?: boolean, isSource?: boolean};
  let folderFiles = $state<FolderEntry[]>([]);
  let linkedSourcesByWorkspace = $state<Record<string, string[]>>({});
  let linkedFilesByWorkspace = $state<Record<string, string[]>>({});
  let standaloneFilePath = $state('');
  let singleReadingGuideDismissed = $state(false);
  let feedbackNudgeDismissed = $state(false);
  let isFileDragOver = $state(false);
  let collapsedFolders = $state(new Set<string>());
  let recentFiles = $state<string[]>([]);
  let pinnedFiles = $state<string[]>([]);
  let readingProgress = $state<Record<string, { position: number; total: number; updatedAt: number }>>({});
  /** When each note was last opened or shown, so edits made afterwards can be flagged. */
  let lastSeenAt = $state<Record<string, number>>({});
  interface RecentChange {
    file_path: string;
    file_name: string;
    modified_at: number;
  }
  const RECENT_CHANGES_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  const RECENT_CHANGES_POLL_MS = 30000;
  const LAST_SEEN_LIMIT = 500;
  let recentChanges = $state<RecentChange[]>([]);
  let recentChangesRefresh = $state(0);
  let recentChangesRequest = 0;
  interface RediscoveryPreference {
    snoozedUntil?: number;
    dismissed?: boolean;
    helpfulCount?: number;
    lastHelpfulAt?: number;
    lastHelpfulDay?: string;
    reflection?: string;
  }
  type RediscoveryKind = 'sleeping' | 'pinned' | 'unread';
  interface RediscoveryDocument {
    name: string;
    path: string;
    depth: number;
    kind: RediscoveryKind;
  }
  let rediscoveryPreferences = $state<Record<string, RediscoveryPreference>>({});
  let currentDayKey = $state(localDayKey());
  let dailyEchoFinishedDay = $state('');
  let dailyEchoSelections = $state<Record<string, { day: string; document: RediscoveryDocument | null; read: boolean; finished?: boolean }>>({});
  let dailyEchoReady = $state(false);
  let dailyEchoPreview = $state('');
  let dailyEchoPreviewLoading = $state(false);
  let dailyEchoReflectionOpen = $state(false);
  let dailyEchoReflectionDraft = $state('');
  let dailyEchoPreviewRequestId = 0;
  interface KnowledgeEcho {
    file_path: string;
    file_name: string;
    snippet: string;
    matched_terms: string[];
    score: number;
  }
  interface EchoPreference {
    snoozedUntil?: number;
    dismissed?: boolean;
    helpfulCount?: number;
    openedCount?: number;
    lastOpenedAt?: number;
  }
  let knowledgeEchoes = $state<KnowledgeEcho[]>([]);
  let knowledgeEchoIndex = $state(0);
  let knowledgeEchoLoading = $state(false);
  let knowledgeEchoExpanded = $state(false);
  let compactEchoMode = $state(true);
  let echoTrigger = $state<HTMLButtonElement | undefined>(undefined);
  let echoReturnFocus: HTMLElement | null = null;
  let echoPeekScroll = 0;
  let knowledgeEchoEnabled = $state(true);
  let echoPreferences = $state<Record<string, EchoPreference>>({});
  let echoRequestId = 0;
  let progressSaveTimer: ReturnType<typeof setTimeout> | null = null;
  type OpenFileOptions = { history?: boolean; position?: number; fromEcho?: boolean; standalone?: boolean; anchor?: string; search?: { term: string; line: number } };
  let readingError = $state<{ path: string; options: OpenFileOptions } | null>(null);
  let retryingReading = $state(false);

  let searchQuery = $state('');
  
  interface SearchResult {
    file_path: string;
    file_name: string;
    line_number: number;
    snippet: string;
  }
  
  let searchResults = $state<SearchResult[]>([]);
  let sidebarSearchGroups = $derived(groupSearchHits(searchResults));
  let isSearching = $state(false);
  let sidebarSearchError = $state(false);
  let sidebarSearchRetry = $state(0);
  let searchTimer: any = null;
  let globalSearchOpen = $state(false);
  let globalSearchQuery = $state('');
  let globalSearchResults = $state<SearchResult[]>([]);
  let globalSearchGroups = $derived(groupSearchHits(globalSearchResults));
  let isGlobalSearching = $state(false);
  let globalSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let globalSearchInput = $state<HTMLInputElement | undefined>(undefined);
  let selectedSearchIndex = $state(0);
  let globalSearchError = $state(false);
  let globalSearchRetry = $state(0);
  let searchReturnFocus: HTMLElement | null = null;
  let toastMessage = $state('');
  let toastAction = $state<{ label: string; onClick: () => void } | null>(null);
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let newWorkspaceOpen = $state(false);
  let newWorkspaceName = $state('My Knowledge Base');
  let newWorkspaceError = $state('');
  let isCreatingWorkspace = $state(false);

  $effect(() => {
    const query = searchQuery.trim();
    const workspace = sourcePaths;
    void sidebarSearchRetry;
    let cancelled = false;
    sidebarSearchError = false;
    if (query === '' || workspace.length === 0 || isStandaloneFile) {
       searchResults = [];
       isSearching = false;
       return;
    }
    
    if (searchTimer) clearTimeout(searchTimer);
    isSearching = true;
    
    searchTimer = setTimeout(async () => {
       try {
         const res = await invoke('search_content', { rootPaths: workspace, query });
         if (!cancelled) searchResults = res as SearchResult[];
       } catch(e) {
         console.error("Search failed:", e);
         if (!cancelled) { searchResults = []; sidebarSearchError = true; }
       } finally {
         if (!cancelled) isSearching = false;
       }
    }, 300);
    return () => { cancelled = true; if (searchTimer) clearTimeout(searchTimer); };
  });

  $effect(() => {
    const query = globalSearchQuery.trim();
    const workspace = sourcePaths;
    void globalSearchRetry;
    let cancelled = false;
    selectedSearchIndex = 0;
    globalSearchError = false;
    if (!globalSearchOpen || query === '' || workspace.length === 0 || isStandaloneFile) {
      globalSearchResults = [];
      isGlobalSearching = false;
      return;
    }
    if (globalSearchTimer) clearTimeout(globalSearchTimer);
    isGlobalSearching = true;
    globalSearchTimer = setTimeout(async () => {
      try {
        const results = await invoke('search_content', { rootPaths: workspace, query }) as SearchResult[];
        if (!cancelled) globalSearchResults = results;
      } catch (error) {
        console.error('Global search failed:', error);
        if (!cancelled) { globalSearchResults = []; globalSearchError = true; }
      } finally {
        if (!cancelled) isGlobalSearching = false;
      }
    }, 180);
    return () => { cancelled = true; if (globalSearchTimer) clearTimeout(globalSearchTimer); };
  });
  let filteredFiles = $derived(folderFiles.filter(f => (searchQuery === '' || (!f.isDir && f.name.toLowerCase().includes(searchQuery.toLowerCase())))));
  let visibleTreeFiles = $derived(filteredFiles.filter(item => {
    // Check if item should be hidden due to a collapsed parent
    for (const collapsedPath of collapsedFolders) {
      if (item.path !== collapsedPath && isPathInside(item.path, collapsedPath)) {
         return false;
      }
    }
    return true;
  }));
  let maxDepth = $state(2);
  let sidebarWidth = $state(260);
  let markdownFiles = $derived(folderFiles.filter(file => !file.isDir));
  let workspaceName = $derived(folderPath.split(/[/\\]/).filter(Boolean).pop() || t('misc.reader_title'));
  let linkedSourcePaths = $derived(folderPath ? (linkedSourcesByWorkspace[folderPath] || []) : []);
  let linkedFilePaths = $derived(folderPath ? (linkedFilesByWorkspace[folderPath] || []) : []);
  let sourcePaths = $derived(folderPath ? [folderPath, ...linkedSourcePaths, ...linkedFilePaths] : []);
  let isStandaloneFile = $derived(Boolean(standaloneFilePath && filePath === standaloneFilePath));
  let showSingleReadingGuide = $derived(isStandaloneFile && !singleReadingGuideDismissed);
  let showFeedbackNudge = $derived(Boolean(folderPath && markdownFiles.length >= 3 && recentFiles.length >= 3 && !feedbackNudgeDismissed));

  $effect(() => {
    const appTitle = t('misc.reader_title');
    const noteTitle = filePath ? (filePath.split(/[/\\]/).pop() || '').replace(/\.(md|markdown|mdx)$/i, '') : '';
    // While reading, the note's name is also what the print dialog proposes for the PDF.
    if (typeof document !== 'undefined') document.title = noteTitle || appTitle;
    if (typeof window !== 'undefined' && !folderPath && !filePath && '__TAURI_INTERNALS__' in window) {
      void getCurrentWindow().setTitle(appTitle);
    }
  });

  let continueDocuments = $derived(unfinishedDocuments(markdownFiles, readingProgress));
  let resumeDocument = $derived(continueDocuments[0]);
  let moreContinueDocuments = $derived(continueDocuments.slice(1));
  let recentDocuments = $derived(recentFiles.map(path => markdownFiles.find(file => file.path === path))
    .filter((file): file is FolderEntry => Boolean(file) && !continueDocuments.some(doc => doc.path === file!.path)));
  let pinnedDocuments = $derived(pinnedFiles.map(path => markdownFiles.find(file => file.path === path)).filter((file): file is FolderEntry => Boolean(file)));
  let dailyEcho = $derived(buildDailyEcho());
  let recentChangeItems = $derived(recentChanges.map(change => ({
    ...change,
    status: changeStatus(change.modified_at, seenAt(change.file_path))
  })));
  let recentNewCount = $derived(recentChangeItems.filter(change => change.status === 'new').length);
  let recentUpdatedCount = $derived(recentChangeItems.filter(change => change.status === 'updated').length);
  $effect(() => {
    const roots = sourcePaths;
    const onHome = Boolean(folderPath) && !filePath && !standaloneFilePath;
    void recentChangesRefresh;
    if (!onHome || roots.length === 0) return;
    const request = ++recentChangesRequest;
    void (async () => {
      try {
        const changes = await invoke('recent_markdown_changes', {
          rootPaths: roots,
          sinceMs: Date.now() - RECENT_CHANGES_WINDOW_MS,
          limit: 8
        }) as RecentChange[];
        if (request === recentChangesRequest) recentChanges = changes;
      } catch (error) {
        console.warn('Unable to load recent changes:', error);
        if (request === recentChangesRequest) recentChanges = [];
      }
    })();
  });
  $effect(() => {
    if (!dailyEchoReady || !folderPath || markdownFiles.length === 0) return;
    const saved = dailyEchoSelections[folderPath];
    if (saved?.day === currentDayKey && (!saved.document || isWorkspaceFile(saved.document.path))) return;
    dailyEchoSelections = { ...dailyEchoSelections, [folderPath]: { day: currentDayKey, document: selectDailyEcho(), read: false } };
    void syncStore();
  });
  let hiddenRediscoveryCount = $derived(markdownFiles.filter(file => rediscoveryPreferences[file.path]?.dismissed).length);
  let hiddenEchoCount = $derived(Object.values(echoPreferences).filter(preference => preference.dismissed).length);

  $effect(() => {
    const path = dailyEcho?.path || '';
    dailyEchoReflectionOpen = false;
    dailyEchoReflectionDraft = path ? (rediscoveryPreferences[path]?.reflection || '') : '';
    void loadDailyEchoPreview(path);
  });
  
  let headers = $state<{id: string, text: string, level: number}[]>([]);
  let activeHeaderId = $state('');
  let unwatch: (() => void) | null = null;
  
  // Persistent Store Logic
  let store: any = null;
  let isStoreReady = false;

  async function syncStore() {
    if (!isStoreReady || !store) return;
    await store.set('folderPath', folderPath);
    await store.set('filePath', filePath);
    await store.set('standaloneFilePath', standaloneFilePath);
    await store.set('singleReadingGuideDismissed', singleReadingGuideDismissed);
    await store.set('feedbackNudgeDismissed', feedbackNudgeDismissed);
    await store.set('linkedSourcesByWorkspace', linkedSourcesByWorkspace);
    await store.set('linkedFilesByWorkspace', linkedFilesByWorkspace);
    await store.set('maxDepth', maxDepth);
    await store.set('sidebarWidth', sidebarWidth);
    await store.set('showSidebar', showSidebar);
    await store.set('showFrontmatter', showFrontmatter);
    await store.set('reviewModeEnabled', reviewModeEnabled);
    await store.set('sidebarTab', sidebarTab);
    await store.set('locale', i18nState.locale);
    await store.set('localeChosen', localeChosen);
    await store.set('appTheme', currentTheme);
    await store.set('appFont', appFont);
    await store.set('customFontInput', customFontInput);
    await store.set('readingTypography', $state.snapshot(readingTypography));
    await store.set('externalEditor', externalEditor);
    await store.set('recentWorkspaces', $state.snapshot(recentWorkspaces));
    await store.set('recentFiles', recentFiles);
    await store.set('pinnedFiles', pinnedFiles);
    await store.set('readingProgress', readingProgress);
    await store.set('tabsByWorkspace', tabsForStore());
    await store.set('tabsDiscovered', tabsDiscovered);
    await store.set('lastSeenAt', lastSeenAt);
    await store.set('rediscoveryPreferences', rediscoveryPreferences);
    await store.set('dailyEchoFinishedDay', dailyEchoFinishedDay);
    await store.set('dailyEchoSelections', dailyEchoSelections);
    await store.set('echoPreferences', echoPreferences);
    await store.set('knowledgeEchoEnabled', knowledgeEchoEnabled);
    await store.save();
    console.log("[Store] Saved data:", {folderPath, filePath, maxDepth, sidebarWidth, locale: i18nState.locale, appTheme: currentTheme, appFont});
  }

  $effect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-md-reader-theme', currentTheme);
    }
  });

  $effect(() => {
    if (typeof document !== 'undefined') {
      if (appFont === 'auto') {
        document.body.style.removeProperty('--font-family-body');
      } else if (appFont === 'custom' && customFontInput.trim() !== '') {
        document.body.style.setProperty('--font-family-body', `"${customFontInput.trim()}", sans-serif`);
      } else {
        document.body.style.setProperty('--font-family-body', appFont);
      }
    }
  });

  $effect(() => {
    async function initSettings() {
      try {
        store = await load('.settings.dat', { autoSave: false });

        const savedLocale = await store.get('locale') as { value?: string } | string | null;
        const resolvedLocale = resolveLocale(
          typeof savedLocale === 'string' ? savedLocale : savedLocale?.value,
          await store.get('localeChosen'),
          systemLanguageTag()
        );
        i18nState.locale = resolvedLocale.locale;
        localeChosen = resolvedLocale.chosen;
        store.set('locale', i18nState.locale);
        store.set('localeChosen', localeChosen);

        const savedTheme = await store.get<{value?: string} | string>('appTheme');
        if (savedTheme) {
            currentTheme = typeof savedTheme === 'string' ? savedTheme : (savedTheme.value || 'light');
        }

        const savedFont = await store.get<{value?: string} | string>('appFont');
        if (savedFont) {
            appFont = typeof savedFont === 'string' ? savedFont : (savedFont.value || 'auto');
        }

        const savedCustomFont = await store.get<{value?: string} | string>('customFontInput');
        if (savedCustomFont) {
            customFontInput = typeof savedCustomFont === 'string' ? savedCustomFont : (savedCustomFont.value || '');
        }

        const savedTypography = await store.get('readingTypography');
        readingTypography = normalizeTypography(savedTypography);

        const savedExternalEditor = await store.get('externalEditor');
        if (typeof savedExternalEditor === 'string') {
            externalEditor = savedExternalEditor;
        }

        const savedDepth = await store.get<{value?: number} | number>('maxDepth');
        if (savedDepth) maxDepth = typeof savedDepth === 'number' ? savedDepth : (savedDepth.value || maxDepth);

        const savedWidth = await store.get<{value?: number} | number>('sidebarWidth');
        if (savedWidth) sidebarWidth = typeof savedWidth === 'number' ? savedWidth : (savedWidth.value || sidebarWidth);
        const savedSidebar = await store.get('showSidebar');
        if (typeof savedSidebar === 'boolean') showSidebar = savedSidebar;
        const savedShowFrontmatter = await store.get('showFrontmatter');
        if (typeof savedShowFrontmatter === 'boolean') showFrontmatter = savedShowFrontmatter;
        const savedReviewMode = await store.get('reviewModeEnabled');
        if (typeof savedReviewMode === 'boolean') reviewModeEnabled = savedReviewMode;
        await loadReviewStoreIfExists();
        const savedSidebarTab = await store.get('sidebarTab');
        if (savedSidebarTab === 'files' || savedSidebarTab === 'toc') sidebarTab = savedSidebarTab;

        const savedFolderPath = await store.get<{value?: string} | string>('folderPath');
        if (savedFolderPath) {
          let fp = typeof savedFolderPath === 'string' ? savedFolderPath : savedFolderPath.value;
          if (fp) {
             folderPath = fp;
          }
        }

        const savedRecent = await store.get<string[]>('recentFiles');
        if (Array.isArray(savedRecent)) recentFiles = savedRecent;
        const savedPinned = await store.get<string[]>('pinnedFiles');
        if (Array.isArray(savedPinned)) pinnedFiles = savedPinned;
        const savedProgress = await store.get<Record<string, { position: number; total: number; updatedAt: number }>>('readingProgress');
        if (savedProgress && typeof savedProgress === 'object') readingProgress = savedProgress;
        const savedLastSeen = await store.get('lastSeenAt') as Record<string, number> | null;
        if (savedLastSeen && typeof savedLastSeen === 'object') lastSeenAt = savedLastSeen;
        const savedRediscoveryPreferences = await store.get<Record<string, RediscoveryPreference>>('rediscoveryPreferences');
        if (savedRediscoveryPreferences && typeof savedRediscoveryPreferences === 'object') rediscoveryPreferences = savedRediscoveryPreferences;
        const savedDailyEchoFinishedDay = await store.get<string>('dailyEchoFinishedDay');
        if (typeof savedDailyEchoFinishedDay === 'string') dailyEchoFinishedDay = savedDailyEchoFinishedDay;
        const savedSelections = await store.get('dailyEchoSelections');
        if (savedSelections && typeof savedSelections === 'object') dailyEchoSelections = savedSelections;
        const savedEchoPreferences = await store.get<Record<string, EchoPreference>>('echoPreferences');
        if (savedEchoPreferences && typeof savedEchoPreferences === 'object') echoPreferences = savedEchoPreferences;
        const savedKnowledgeEchoEnabled = await store.get('knowledgeEchoEnabled') as boolean | null;
        if (typeof savedKnowledgeEchoEnabled === 'boolean') knowledgeEchoEnabled = savedKnowledgeEchoEnabled;
        const savedLinkedSources = await store.get<Record<string, string[]>>('linkedSourcesByWorkspace');
        if (savedLinkedSources && typeof savedLinkedSources === 'object') linkedSourcesByWorkspace = savedLinkedSources;
        const savedLinkedFiles = await store.get<Record<string, string[]>>('linkedFilesByWorkspace');
        if (savedLinkedFiles && typeof savedLinkedFiles === 'object') linkedFilesByWorkspace = savedLinkedFiles;
        if (folderPath) void refreshFolder();
        const savedStandaloneFilePath = await store.get<string>('standaloneFilePath');
        if (typeof savedStandaloneFilePath === 'string') standaloneFilePath = savedStandaloneFilePath;
        const savedSingleReadingGuideDismissed = await store.get('singleReadingGuideDismissed');
        if (typeof savedSingleReadingGuideDismissed === 'boolean') singleReadingGuideDismissed = savedSingleReadingGuideDismissed;
        const savedFeedbackNudgeDismissed = await store.get('feedbackNudgeDismissed');
        if (typeof savedFeedbackNudgeDismissed === 'boolean') feedbackNudgeDismissed = savedFeedbackNudgeDismissed;

        const savedTabsDiscovered = await store.get('tabsDiscovered');
        if (typeof savedTabsDiscovered === 'boolean') tabsDiscovered = savedTabsDiscovered;
        const savedTabs = await store.get('tabsByWorkspace');
        if (savedTabs && typeof savedTabs === 'object') tabsByWorkspace = savedTabs as typeof tabsByWorkspace;
        const savedRecentWorkspaces = await store.get('recentWorkspaces');
        const legacyWorkspaces = Object.keys(tabsByWorkspace).filter(Boolean);
        recentWorkspaces = restoreRecentWorkspaces(
          Array.isArray(savedRecentWorkspaces) && savedRecentWorkspaces.length > 0
            ? savedRecentWorkspaces
            : legacyWorkspaces,
          folderPath
        );
        const restoredTabs = restoreTabs(tabsByWorkspace[folderPath || '']);
        if (restoredTabs) {
          tabs = restoredTabs.tabs;
          await showTab(restoredTabs.tabs.find(tab => tab.id === restoredTabs.activeId)!);
        } else {
          // First run with tabs: reopen the note from the previous version, in a single tab.
          const savedFilePath = await store.get<{value?: string} | string>('filePath');
          if (savedFilePath) {
            let fp = typeof savedFilePath === 'string' ? savedFilePath : savedFilePath.value;
            if (fp) {
               await openSpecificFile(fp, { standalone: fp === standaloneFilePath || !isWorkspaceFile(fp) });
            }
          }
          ensureTabs();
        }
        console.log("[Store] Loaded data:", await store.entries());
      } catch (e) {
        console.error("[Store] Failed to load settings:", e);
      } finally {
        if (store) isStoreReady = true;
        dailyEchoReady = true;
      }
    }
    initSettings();
  });

  $effect(() => {
    if (typeof document !== 'undefined') {
      if (showSidebar) {
        document.body.classList.add('side-expanded');
        document.body.classList.remove('side-collapsed');
      } else {
        document.body.classList.add('side-collapsed');
        document.body.classList.remove('side-expanded');
      }
    }
  });

  let isCheckingUpdate = $state(false);

  async function checkUpdate(manual = false) {
    if (isCheckingUpdate) return;
    isCheckingUpdate = true;
    try {
      const update = await check();
      if (update && update.available) {
        const yes = await ask(`${t('update.new_version')} ${update.version}！\n\n${t('update.content')}: ${update.body || t('update.regular')}\n\n${t('update.prompt')}？`, { title: `${t('misc.reader_title')} ${t('update.title')}`, kind: 'info' });
        if (yes) {
          await update.downloadAndInstall();
          await relaunch();
        }
      } else if (manual) {
        await ask(t('update.up_to_date'), { title: `${t('misc.reader_title')} ${t('update.title')}`, kind: 'info' });
      }
    } catch (e: any) {
      console.warn("Auto-updater check failed:", e);
      if (manual) {
        await ask(`${t('update.error')} ${e.message || String(e)}`, { title: `${t('misc.reader_title')} ${t('update.title')}`, kind: 'error' });
      }
    } finally {
      isCheckingUpdate = false;
    }
  }

  $effect(() => {
    const hasChecked = sessionStorage.getItem('has_checked_update');
    if (!hasChecked) {
      checkUpdate(false);
      sessionStorage.setItem('has_checked_update', '1');
    }
  });
  
  /** Wait for one animation frame without hanging when macOS throttles rAF in background/dragged windows. */
  function nextFrame(): Promise<void> {
    return new Promise(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(done, 48);
      requestAnimationFrame(done);
    });
  }

  type PreparedDocument = { html: string; meta: DocumentFrontmatter | null; raw: string };

  function renderReadingDocument(content: string): PreparedDocument {
    const { meta } = parseFrontmatter(content);
    const html = mdRender(content, { theme: 'light', plugins: [
      'Emoji', 'Sub', 'Sup', 'Ins', 'Abbr', 'Katex', 'Mermaid',
      'Mark', 'Deflist', 'Footnote', 'TaskLists', 'TOC', 'Alert'
    ] });
    return { html, meta, raw: content };
  }

  async function loadContent(prepared?: PreparedDocument, options: OpenFileOptions = {}) {
      if (!filePath) return;
      const requestedPath = filePath;
      try {
        const rendered = prepared ?? renderReadingDocument(await readTextFile(requestedPath));
        if (requestedPath !== filePath) return;
        lastRenderedRaw = rendered.raw;
        if (readingError?.path === requestedPath) readingError = null;
        markdownHtml = rendered.html;
        currentFrontmatter = rendered.meta;
        headers = [];
        activeHeaderId = '';
        await tick();
        if (requestedPath !== filePath) return;
        {
           const article = document.querySelector('.md-reader__markdown-content');
           if (article) {
              const hElements = Array.from(article.querySelectorAll('h1, h2, h3, h4, h5, h6')) as HTMLElement[];
              headers = hElements.map(h => {
                let id = h.id;
                if (!id) {
                  id = encodeURIComponent((h.textContent || '').toLowerCase().replace(/\s+/g, '-'));
                  h.id = id;
                }
                return {
                   id,
                   text: h.innerText.replace(/^#+/, '').trim(),
                   level: parseInt(h.tagName[1])
                };
              });
              activeHeaderId = headers[0]?.id || '';
              requestAnimationFrame(updateActiveHeader);
           }
           if (options.anchor !== undefined) {
             if (!await scrollToFragment(options.anchor)) {
               window.scrollTo({ top: 0, behavior: 'instant' });
               showToast(t('reading.anchor_missing'));
             }
           } else if (options.search) {
             await scrollToSearchMatch(options.search.term, options.search.line);
           } else if (options.position !== undefined) {
             const position = options.position;
             await nextFrame();
             if (requestedPath === filePath) window.scrollTo({ top: position, behavior: 'instant' });
           }
           if (findBarOpen) {
             if (findQuery.trim()) runInPageFind(findQuery, true);
             else clearFindState();
           }
           applyAnnotatedBlockMarkers();
        }
        // Load local images and Mermaid diagrams without blocking navigation/tab interactivity.
        void loadRelativeImages(requestedPath).then(() => {
          if (requestedPath === filePath) {
            return drawDiagrams().then(() => {
              if (requestedPath === filePath) applyAnnotatedBlockMarkers();
            });
          }
        });
      } catch (e: any) {
        if (requestedPath !== filePath) return;
        // Keep the last successfully rendered article and its matching outline.
        readingError = { path: requestedPath, options };
        console.error("loadContent Error:", e);
      }
  }

  async function loadRelativeImages(markdownPath: string) {
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article) return;
    const imageRoots = [await dirname(markdownPath)];
    if (folderPath && isWorkspaceFile(markdownPath)) imageRoots.push(...sourcePaths);

    const images = Array.from(article.querySelectorAll<HTMLImageElement>('img[data-local-src], img[src]'));
    await Promise.all(images.map(async image => {
      const source = (image.getAttribute('data-local-src') || image.getAttribute('src'))?.trim();
      if (!source || /^(?:[a-z][a-z\d+.-]*:|\/\/|\/|#)/i.test(source)) return;

      try {
        const pathPart = decodeURIComponent(source.split(/[?#]/, 1)[0]);
        const imagePath = await resolve(await dirname(markdownPath), pathPart);
        if (!imageRoots.some(root => isPathInside(imagePath, root))) return;

        const bytes = await readFile(imagePath);
        const extension = imagePath.split('.').pop()?.toLowerCase();
        const mimeTypes: Record<string, string> = {
          avif: 'image/avif', bmp: 'image/bmp', gif: 'image/gif', ico: 'image/x-icon',
          jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml',
          tif: 'image/tiff', tiff: 'image/tiff', webp: 'image/webp'
        };
        const mimeType = mimeTypes[extension || ''];
        if (!mimeType) return;

        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        }
        image.src = `data:${mimeType};base64,${btoa(binary)}`;
        image.removeAttribute('data-local-src');
      } catch (error) {
        console.warn('Unable to load relative Markdown image:', source, error);
      }
    }));
  }

  function normalizedPath(path: string) {
    return path.replace(/\\/g, '/').replace(/\/+$/, '');
  }

  function isMarkdownPath(path: string) {
    return /\.(md|markdown|mdx)$/i.test(path);
  }

  function isPathInside(path: string, root: string) {
    const normalizedRoot = normalizedPath(root);
    const normalizedTarget = normalizedPath(path);
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`);
  }

  function isWorkspaceFile(path: string) {
    return sourcePaths.some(root => isPathInside(path, root));
  }

  function sourceName(path: string) {
    return path.split(/[/\\]/).filter(Boolean).pop() || path;
  }

  async function scanFolder(
    currentPath: string,
    currentDepth: number,
    scanId: number,
    budget: { remaining: number }
  ): Promise<FolderEntry[]> {
    if (currentDepth > maxDepth || scanId !== workspaceScanRequest || budget.remaining <= 0) return [];

    const results: FolderEntry[] = [];
    try {
      const entries = await readDir(currentPath);
      if (scanId !== workspaceScanRequest) return [];
      const sep = currentPath.endsWith('/') || currentPath.endsWith('\\')
        ? ''
        : (currentPath.includes('\\') && !currentPath.includes('/') ? '\\' : '/');

      for (const entry of entries) {
        if (scanId !== workspaceScanRequest || budget.remaining <= 0) break;
        if (!entry.name || entry.name.startsWith('.')) continue;

        const fullPath = `${currentPath}${sep}${entry.name}`;
        if (entry.isDirectory) {
          if (shouldIgnoreDirectory(entry.name)) continue;
          const subFiles = await scanFolder(fullPath, currentDepth + 1, scanId, budget);
          if (scanId !== workspaceScanRequest) return [];
          if (subFiles.length > 0) {
            results.push({ name: entry.name, path: fullPath, depth: currentDepth, isDir: true });
            results.push(...subFiles);
          }
        } else if (entry.isFile && isMarkdownPath(entry.name)) {
          results.push({ name: entry.name, path: fullPath, depth: currentDepth });
          budget.remaining -= 1;
        }
      }
    } catch (e) {
      console.warn("Failed to read dir:", e);
    }
    return results;
  }

  async function scanWorkspaceSources(scanId = ++workspaceScanRequest) {
    if (!folderPath) return [];
    const budget = { remaining: MAX_SCAN_ENTRIES };
    const results = await scanFolder(folderPath, 1, scanId, budget);
    if (scanId !== workspaceScanRequest) return [];
    for (const linkedPath of linkedSourcePaths) {
      if (scanId !== workspaceScanRequest || budget.remaining <= 0) break;
      if (normalizedPath(linkedPath) === normalizedPath(folderPath)) continue;
      const children = (await scanFolder(linkedPath, 1, scanId, budget)).map(entry => ({ ...entry, depth: entry.depth + 1 }));
      if (scanId !== workspaceScanRequest) return [];
      results.push({ name: sourceName(linkedPath), path: linkedPath, depth: 1, isDir: true, isSource: true });
      results.push(...children);
    }
    for (const linkedFile of linkedFilePaths) {
      results.push({ name: sourceName(linkedFile), path: linkedFile, depth: 1, isSource: true });
    }
    return results;
  }

  function resetWorkspaceReadingState() {
    saveReadingProgress();
    void flushReviewSave();
    clearExternalRefreshTimer();
    if (unwatch) { unwatch(); unwatch = null; }
    resetReadingHistory();
    closeFindBar(false);
    dismissSelectionBar();
    clearReviewToastState();
    reviewPanelOpen = false;
    activeReviewAnnotationId = null;
    diffViewOpen = false;
    currentDiff = null;
    lastRenderedRaw = '';
    lightboxItem = null;
    externalMenuOpen = false;
    exportMenuOpen = false;
    workspaceSwitcherOpen = false;
    drawerOpen = false;
    isFileDragOver = false;
    readingError = null;
    standaloneFilePath = '';
    folderFiles = [];
    filePath = '';
    markdownHtml = '';
    currentFrontmatter = null;
    activeHeaderId = '';
  }

  async function activateWorkspaceFolder(path: string) {
    tabsForStore();
    tabUndoStack = [];
    tabMenu = null;
    resetWorkspaceReadingState();
    recentChanges = [];
    folderPath = path;
    recentWorkspaces = recordRecentWorkspace(recentWorkspaces, path);
    sidebarTab = 'files';
    const scanId = ++workspaceScanRequest;
    const scanned = await scanWorkspaceSources(scanId);
    if (scanId !== workspaceScanRequest || folderPath !== path) return;
    folderFiles = scanned;
    await restoreWorkspaceTabs();
    void syncStore();
  }

  async function switchWorkspace(path: string) {
    workspaceSwitcherOpen = false;
    try {
      // readDir has full fs:allow-read-dir capability and verifies the directory is accessible.
      await readDir(path);
      await activateWorkspaceFolder(path);
      if (!filePath && '__TAURI_INTERNALS__' in window) {
        void getCurrentWindow().setTitle(workspaceName);
      }
    } catch (error) {
      console.warn('Unable to switch workspace:', error);
      showToast(t('workspace.missing_toast'));
    }
  }

  function removeRecentWorkspaceEntry(path: string) {
    recentWorkspaces = removeRecentWorkspace(recentWorkspaces, path);
    void syncStore();
  }

  async function openFolder() {
    drawerOpen = false;
    const selected = await open({
      directory: true,
      multiple: false
    });
    
    if (selected) {
      await activateWorkspaceFolder(selected as string);
    }
  }

  function showNewWorkspace() {
    drawerOpen = false;
    newWorkspaceError = '';
    newWorkspaceOpen = true;
    tick().then(() => document.getElementById('workspace-name')?.focus());
  }

  async function createWorkspace() {
    const name = newWorkspaceName.trim();
    if (!name || /[\\/]/.test(name)) {
      newWorkspaceError = t('workspace.invalid_name');
      return;
    }
    const selected = await open({ directory: true, multiple: false, title: 'Choose where to create your knowledge base' });
    if (!selected) return;

    isCreatingWorkspace = true;
    newWorkspaceError = '';
    try {
      const workspacePath = await join(selected as string, name);
      if (await exists(workspacePath)) {
        newWorkspaceError = t('workspace.exists');
        return;
      }
      await mkdir(workspacePath);
      const welcomePath = await join(workspacePath, 'Welcome.md');
      await writeTextFile(welcomePath, createWelcomeNote(name));
      saveReadingProgress();
      resetReadingHistory();
      await activateWorkspaceFolder(workspacePath);
      newWorkspaceOpen = false;
      await openSpecificFile(welcomePath);
      showToast(`Welcome to ${name}`);
    } catch (error) {
      console.error('Failed to create workspace:', error);
      newWorkspaceError = t('workspace.create_failed');
    } finally {
      isCreatingWorkspace = false;
    }
  }

  function createWelcomeNote(name: string) {
    if (i18nState.locale === 'zh') {
      return `# 欢迎来到 ${name}\n\n这里是你的私密阅读空间。所有内容都保存在这个文件夹和你的设备上。\n\n## 从这里开始\n\n- 把 Markdown 文件放进这个文件夹，知返会自动发现它们。\n- 点击 ✦ 固定重要笔记。\n- 随时按下 **⌘K**，搜索你的整个知识库。\n\n> 知返会记住你的阅读位置，让你每次都能从上次停下的地方继续。\n\n开始阅读吧。\n`;
    }
    return `# Welcome to ${name}\n\nThis is your private reading space. Everything stays in this folder, on your device.\n\n## Start here\n\n- Add Markdown files to this folder and Pyrus will find them automatically.\n- Pin an important note with the ✦ button.\n- Press **⌘K** anytime to search your knowledge base.\n\n> Pyrus remembers where you stopped reading, so you can always pick up where you left off.\n\nHappy reading.\n`;
  }

  async function refreshFolder() {
    const targetFolder = folderPath;
    if (!targetFolder) return;
    const scanId = ++workspaceScanRequest;
    const scanned = await scanWorkspaceSources(scanId);
    if (scanId === workspaceScanRequest && folderPath === targetFolder) {
      folderFiles = scanned;
    }
  }

  async function openFile() {
    drawerOpen = false;
    const selected = await open({
      multiple: false,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdx'] }]
    });
    
    if (selected) {
      openSpecificFile(selected as string, { standalone: !isWorkspaceFile(selected as string) });
    }
  }

  async function addLinkedFolder() {
    if (!folderPath) return;
    drawerOpen = false;
    const selected = await open({ directory: true, multiple: false, title: t('workspace.add_source') });
    if (!selected) return;
    await linkFolder(selected as string);
  }

  async function linkFolder(path: string) {
    if (!folderPath || normalizedPath(path) === normalizedPath(folderPath)) return;
    const current = linkedSourcesByWorkspace[folderPath] || [];
    if (sourcePaths.some(root => isPathInside(path, root) || isPathInside(root, path))) {
      showToast(t('workspace.source_exists'));
      return;
    }
    linkedSourcesByWorkspace = { ...linkedSourcesByWorkspace, [folderPath]: [...current, path] };
    await refreshFolder();
    await syncStore();
    showToast(t('workspace.source_added'));
  }

  async function removeLinkedFolder(path: string) {
    if (!folderPath) return;
    linkedSourcesByWorkspace = {
      ...linkedSourcesByWorkspace,
      [folderPath]: (linkedSourcesByWorkspace[folderPath] || []).filter(item => normalizedPath(item) !== normalizedPath(path))
    };
    await refreshFolder();
    await syncStore();
    showToast(t('workspace.source_removed'));
  }

  async function linkFile(path: string) {
    if (!folderPath || !isMarkdownPath(path)) return;
    if (isWorkspaceFile(path)) {
      standaloneFilePath = '';
      return;
    }
    const current = linkedFilesByWorkspace[folderPath] || [];
    if (current.some(item => normalizedPath(item) === normalizedPath(path))) return;
    linkedFilesByWorkspace = { ...linkedFilesByWorkspace, [folderPath]: [...current, path] };
    standaloneFilePath = '';
    await refreshFolder();
    await syncStore();
    showToast(t('workspace.file_added'));
  }

  async function addCurrentFileToWorkspace() {
    if (!filePath) return;
    const targetFile = filePath;
    if (!folderPath) {
      const selected = await open({ directory: true, multiple: false, title: t('first_reading.choose_title') });
      if (!selected) return;
      await activateWorkspaceFolder(selected as string);
      await linkFile(targetFile);
      await openSpecificFile(targetFile, { standalone: false });
      return;
    }
    await linkFile(targetFile);
    void loadKnowledgeEchoes(targetFile);
  }

  async function openContainingFolder() {
    if (!filePath) return;
    const targetFile = filePath;
    const parentDir = parentDirectory(targetFile);
    if (!parentDir) {
      showToast(t('workspace.open_parent_failed'));
      return;
    }
    try {
      await readDir(parentDir);
    } catch (error) {
      console.warn('Unable to open containing folder:', error);
      showToast(t('workspace.open_parent_failed'));
      return;
    }

    // Cancel any in-flight navigation lock and dismiss transient menus immediately so controls stay responsive.
    navigationRequest += 1;
    navigating = false;
    isFileDragOver = false;
    drawerOpen = false;
    exportMenuOpen = false;
    externalMenuOpen = false;
    workspaceSwitcherOpen = false;
    tabMenu = null;

    const preservedScroll = Math.round(window.scrollY);
    if (folderPath && normalizedPath(folderPath) === normalizedPath(parentDir)) {
      standaloneFilePath = '';
      showSidebar = true;
      sidebarTab = 'files';
      await refreshFolder();
      void loadKnowledgeEchoes(targetFile);
      void syncStore();
      showToast(t('workspace.opened_parent_toast'));
      return;
    }

    tabsForStore();
    saveReadingProgress();
    tabUndoStack = [];
    recentChanges = [];
    folderPath = parentDir;
    recentWorkspaces = recordRecentWorkspace(recentWorkspaces, parentDir);
    standaloneFilePath = '';
    folderFiles = [];
    sidebarTab = 'files';
    showSidebar = true;

    // Update tabs & active reading history atomically before awaiting directory scan.
    const saved = restoreTabs(tabsByWorkspace[parentDir]);
    const existingTab = saved ? findTabShowing(saved.tabs, targetFile) : undefined;
    if (saved && existingTab) {
      tabs = saved.tabs.map(tab =>
        tab.id === existingTab.id
          ? { ...tab, history: tab.history.map((v, i) => i === tab.index ? { ...v, position: preservedScroll } : v) }
          : tab
      );
      activeTabId = existingTab.id;
      readingHistory = existingTab.history.map((v, i) => i === existingTab.index ? { ...v, position: preservedScroll } : { ...v });
      readingHistoryIndex = existingTab.index;
    } else if (saved) {
      const newTab: ReaderTab = {
        id: nextTabId(),
        history: [{ path: '', position: 0, fromEcho: false }, { path: targetFile, position: preservedScroll, fromEcho: false }],
        index: 1
      };
      tabs = insertAfter(saved.tabs, saved.activeId, newTab);
      activeTabId = newTab.id;
      readingHistory = newTab.history.map(v => ({ ...v }));
      readingHistoryIndex = 1;
    } else {
      const newTab: ReaderTab = {
        id: nextTabId(),
        history: [{ path: '', position: 0, fromEcho: false }, { path: targetFile, position: preservedScroll, fromEcho: false }],
        index: 1
      };
      tabs = [newTab];
      activeTabId = newTab.id;
      readingHistory = newTab.history.map(v => ({ ...v }));
      readingHistoryIndex = 1;
    }

    const scanId = ++workspaceScanRequest;
    const scanned = await scanWorkspaceSources(scanId);
    if (scanId !== workspaceScanRequest || folderPath !== parentDir) return;
    folderFiles = scanned;

    await tick();
    requestAnimationFrame(() => {
      if (filePath === targetFile) {
        window.scrollTo({ top: preservedScroll, behavior: 'instant' });
      }
    });
    void loadKnowledgeEchoes(targetFile);
    void syncStore();
    showToast(t('workspace.opened_parent_toast'));
  }

  async function removeLinkedFile(path: string) {
    if (!folderPath) return;
    linkedFilesByWorkspace = {
      ...linkedFilesByWorkspace,
      [folderPath]: (linkedFilesByWorkspace[folderPath] || []).filter(item => normalizedPath(item) !== normalizedPath(path))
    };
    if (filePath === path) standaloneFilePath = path;
    await refreshFolder();
    await syncStore();
    showToast(t('workspace.file_removed'));
  }

  function cleanIncomingPath(raw: string): string {
    let clean = raw.trim();
    if (clean.startsWith('file://')) {
      try {
        clean = decodeURIComponent(clean.slice(7));
      } catch {
        clean = clean.slice(7);
      }
    }
    return clean;
  }

  async function openIncomingMarkdownPaths(paths: string[]) {
    const markdownPaths = paths
      .map(cleanIncomingPath)
      .filter(path => Boolean(path) && isMarkdownPath(path));
    for (const path of markdownPaths) {
      const standalone = !isWorkspaceFile(path);
      if (filePath) {
        await openInNewTab(path, { standalone });
      } else {
        await openSpecificFile(path, { standalone });
      }
    }
  }

  async function handleDroppedPaths(paths: string[]) {
    const markdownPaths = paths.map(cleanIncomingPath).filter(isMarkdownPath);
    if (markdownPaths.length > 0) {
      await openIncomingMarkdownPaths(markdownPaths);
      return;
    }
    const folder = paths[0];
    if (!folder) return;
    try {
      await readDir(folder);
      if (folderPath) await linkFolder(folder);
      else await activateWorkspaceFolder(folder);
    } catch {
      showToast(t('workspace.drop_unsupported'));
    }
  }

  function drawDiagrams() {
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article) return Promise.resolve();
    return renderMermaidDiagrams(article, {
      dark: ['dark', 'terminal', 'glass'].includes(currentTheme),
      errorLabel: t('diagram.error')
    }).catch(error => console.warn('Unable to render Mermaid diagrams:', error));
  }

  // Diagrams are drawn in the theme's colours, so redraw them when the theme changes.
  $effect(() => {
    void currentTheme;
    untrack(() => {
      const targetPath = filePath;
      if (targetPath) {
        void drawDiagrams().then(() => {
          if (filePath === targetPath) applyAnnotatedBlockMarkers();
        });
      }
    });
  });

  async function copyArticleAsRichText() {
    exportMenuOpen = false;
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article || !filePath) return;
    try {
      const html = await articleHtmlForClipboard(article);
      // Plain-text targets (terminals, chat boxes, code editors) get the Markdown itself.
      await writeHtml(html, await readTextFile(filePath));
      showToast(t('export.copied_rich'));
    } catch (error) {
      console.error('Copy as rich text failed:', error);
      showToast(t('export.copy_failed'));
    }
  }

  async function copyMarkdownSource() {
    exportMenuOpen = false;
    if (!filePath) return;
    try {
      await writeClipboardText(await readTextFile(filePath));
      showToast(t('export.copied_markdown'));
    } catch (error) {
      console.error('Copy Markdown failed:', error);
      showToast(t('export.copy_failed'));
    }
  }

  async function exportPdf() {
    exportMenuOpen = false;
    if (!filePath) return;
    try {
      // Opens the system print dialog; "Save as PDF" lives there on every platform.
      // Goes through Rust so macOS gets page margins that match the print stylesheet.
      await invoke('print_document');
    } catch (error) {
      console.error('Print failed:', error);
      showToast(t('export.print_failed'));
    }
  }

  function revealLabel() {
    if (isMac) return t('external.reveal_mac');
    if (isWindows) return t('external.reveal_win');
    return t('external.reveal_linux');
  }

  async function openCurrentExternally() {
    externalMenuOpen = false;
    if (!filePath) return;
    try {
      await invoke('open_file_externally', {
        path: filePath,
        editor: externalEditor.trim() || null
      });
    } catch (error) {
      console.error('Open externally failed:', error);
      showToast(t('external.open_failed'));
    }
  }

  async function revealCurrentInManager() {
    externalMenuOpen = false;
    if (!filePath) return;
    try {
      await invoke('reveal_file_in_manager', { path: filePath });
    } catch (error) {
      console.error('Reveal in file manager failed:', error);
      showToast(t('external.reveal_failed'));
    }
  }

  function updateTypography(patch: Partial<ReadingTypography>) {
    readingTypography = normalizeTypography({ ...readingTypography, ...patch });
    void syncStore();
  }

  function resetTypography() {
    readingTypography = { ...DEFAULT_TYPOGRAPHY };
    void syncStore();
  }

  function clearFindState() {
    if (findTimer) {
      clearTimeout(findTimer);
      findTimer = null;
    }
    const article = document.querySelector('.md-reader__markdown-content');
    clearInPageHighlights(article);
    findMarks = [];
    findMatchCount = 0;
    findActiveIndex = -1;
  }

  function runInPageFind(query: string, preserveIndex = false) {
    const article = document.querySelector('.md-reader__markdown-content');
    const previousIndex = findActiveIndex;
    findMarks = applyInPageHighlights(article, query);
    findMatchCount = findMarks.length;
    if (findMatchCount === 0) {
      findActiveIndex = -1;
      return;
    }
    const next = preserveIndex && previousIndex >= 0
      ? Math.min(previousIndex, findMatchCount - 1)
      : 0;
    findActiveIndex = next;
    setActiveHighlight(findMarks, next, reducedMotion);
  }

  function handleFindQueryChange(nextQuery: string) {
    findQuery = nextQuery;
    if (findTimer) clearTimeout(findTimer);
    if (nextQuery.trim() === '') {
      clearFindState();
      return;
    }
    findTimer = setTimeout(() => {
      findTimer = null;
      runInPageFind(nextQuery, false);
    }, 80);
  }

  function stepFindMatch(delta: 1 | -1) {
    if (findMatchCount === 0) return;
    const next = nextMatchIndex(findActiveIndex, findMatchCount, delta);
    findActiveIndex = next;
    setActiveHighlight(findMarks, next, reducedMotion);
  }

  async function openFindBar() {
    if (!filePath) return;
    if (diffViewOpen) {
      diffViewOpen = false;
      await tick();
    }
    if (!findBarOpen) {
      findReturnFocus = document.activeElement as HTMLElement | null;
      const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() || '' : '';
      const seed = sanitizeFindSeed(selection);
      if (seed) findQuery = seed;
      findBarOpen = true;
      if (findQuery.trim()) {
        void tick().then(() => runInPageFind(findQuery, false));
      }
    }
    void tick().then(() => findBarRef?.focusInput(true));
  }

  function closeFindBar(restoreFocus = true) {
    if (!findBarOpen && findMarks.length === 0) return;
    findBarOpen = false;
    clearFindState();
    const target = findReturnFocus;
    findReturnFocus = null;
    if (restoreFocus && target?.isConnected) {
      void tick().then(() => target.focus({ preventScroll: true }));
    }
  }

  function openLightbox(item: LightboxItem, trigger: HTMLElement | null) {
    lightboxReturnFocus = trigger;
    lightboxItem = item;
  }

  function closeLightbox() {
    lightboxItem = null;
    const target = lightboxReturnFocus;
    lightboxReturnFocus = null;
    if (target?.isConnected) {
      void tick().then(() => target.focus({ preventScroll: true }));
    }
  }

  function nextTabId() {
    return `tab-${Date.now().toString(36)}-${++tabSequence}`;
  }

  function ensureTabs() {
    if (tabs.some(tab => tab.id === activeTabId)) return;
    const id = nextTabId();
    tabs = [{ id, history: $state.snapshot(readingHistory) as ReaderTab['history'], index: readingHistoryIndex }];
    activeTabId = id;
  }

  function startFreshTabs() {
    const tab = createTab(nextTabId());
    tabs = [tab];
    activeTabId = tab.id;
  }

  /** Copy the live history, with the current scroll position, into the active tab. */
  function snapshotActiveTab() {
    ensureTabs();
    rememberCurrentVisit();
    const history = $state.snapshot(readingHistory) as ReaderTab['history'];
    tabs = tabs.map(tab => tab.id === activeTabId ? { ...tab, history, index: readingHistoryIndex } : tab);
  }

  async function showTab(tab: ReaderTab, options: OpenFileOptions = {}) {
    activeTabId = tab.id;
    readingHistory = tab.history.map(visit => ({ ...visit }));
    readingHistoryIndex = tab.index;
    const visit = tab.history[tab.index];
    if (visit?.path) {
      const jumps = Boolean(options.search) || options.anchor !== undefined;
      await openSpecificFile(visit.path, { ...options, history: true, position: jumps ? undefined : visit.position });
    } else {
      openWorkspaceHome(true);
      await tick();
      window.scrollTo({ top: visit?.position || 0, behavior: 'instant' });
    }
    void syncStore();
  }

  async function activateTab(id: string, options: OpenFileOptions = {}) {
    if (navigating || !tabs.some(tab => tab.id === id)) return;
    if (id === activeTabId) {
      if (filePath && (options.search || options.anchor !== undefined)) await openSpecificFile(filePath, { ...options, history: true });
      return;
    }
    snapshotActiveTab();
    await showTab(tabs.find(tab => tab.id === id)!, options);
  }

  async function openInNewTab(path: string, options: OpenFileOptions = {}) {
    if (!path || navigating) return;
    ensureTabs();
    const existing = findTabShowing(displayTabs, path);
    if (existing) return activateTab(existing.id, options);
    snapshotActiveTab();
    const tab = createTab(nextTabId(), path, readingProgress[path]?.position ?? 0);
    tabs = insertAfter(tabs, activeTabId, tab);
    await showTab(tab, options);
  }

  async function openHomeTab() {
    if (navigating) return;
    snapshotActiveTab();
    const tab = createTab(nextTabId());
    tabs = insertAfter(tabs, activeTabId, tab);
    await showTab(tab);
  }

  function captureLiveTabSet(): TabSet {
    ensureTabs();
    const liveTabs = displayTabs.map(tab => {
      const copy = $state.snapshot(tab) as ReaderTab;
      if (tab.id === activeTabId && !navigating) {
        copy.history[copy.index] = { ...copy.history[copy.index], position: Math.round(window.scrollY) };
      }
      return copy;
    });
    return cloneTabSet({ tabs: liveTabs, activeId: activeTabId });
  }

  function closeTabMenu() {
    tabMenu = null;
  }

  function openTabContextMenu(event: MouseEvent, targetId: string) {
    event.preventDefault();
    event.stopPropagation();
    exportMenuOpen = false;
    externalMenuOpen = false;
    workspaceSwitcherOpen = false;
    tabMenu = { targetId, x: event.clientX, y: event.clientY, showCloseSingle: true };
  }

  function openTabOverflowMenu(event: MouseEvent) {
    event.stopPropagation();
    if (tabMenu && !tabMenu.showCloseSingle) {
      tabMenu = null;
      return;
    }
    exportMenuOpen = false;
    externalMenuOpen = false;
    workspaceSwitcherOpen = false;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    tabMenu = { targetId: activeTabId, x: rect.right - 236, y: rect.bottom + 6, showCloseSingle: false };
  }

  function batchCloseToastMessage(kind: 'other' | 'left' | 'right' | 'all', closedCount: number) {
    if (kind === 'all') {
      return `${t('tabs.closed_all_prefix')}${closedCount}${t('tabs.closed_all_suffix')}`;
    }
    if (i18nState.locale === 'en' && closedCount === 1) {
      return t('tabs.closed_one');
    }
    return `${t('tabs.closed_prefix')}${closedCount}${t('tabs.closed_suffix')}`;
  }

  async function applyBatchClose(kind: 'other' | 'left' | 'right' | 'all', targetId = activeTabId) {
    tabMenu = null;
    if (navigating) return;
    const before = captureLiveTabSet();
    const result = kind === 'other'
      ? closeOtherTabs(before, targetId)
      : kind === 'right'
        ? closeTabsToRight(before, targetId)
        : kind === 'left'
          ? closeTabsToLeft(before, targetId)
          : closeAllTabs(before, nextTabId());
    if (result.closedCount === 0) return;

    const activeBefore = before.tabs.find(tab => tab.id === before.activeId);
    const activeAfter = result.next.tabs.find(tab => tab.id === result.next.activeId);
    const stayOnSameTab = Boolean(
      activeBefore
      && activeAfter
      && before.activeId === result.next.activeId
      && tabPath(activeBefore) === tabPath(activeAfter)
    );

    tabUndoStack = pushTabUndo(tabUndoStack, before, result.closedCount);
    if (!stayOnSameTab) saveReadingProgress();
    tabs = result.next.tabs;
    if (stayOnSameTab) {
      void syncStore();
    } else if (activeAfter) {
      await showTab(activeAfter);
    }

    showToast(batchCloseToastMessage(kind, result.closedCount), {
      durationMs: 5000,
      action: {
        label: t('tabs.undo'),
        onClick: () => void reopenClosedTabs(),
      },
    });
  }

  async function reopenClosedTabs() {
    tabMenu = null;
    if (navigating || tabUndoStack.length === 0) return;
    const popped = popTabUndo(tabUndoStack);
    if (!popped.entry) return;
    tabUndoStack = popped.stack;
    clearToast();
    const restored = cloneTabSet(popped.entry.snapshot);
    tabs = restored.tabs;
    const active = restored.tabs.find(tab => tab.id === restored.activeId) || restored.tabs[0];
    if (active) await showTab(active);
  }

  async function closeTabById(id = activeTabId) {
    tabMenu = null;
    if (navigating) return;
    ensureTabs();
    if (tabs.length <= 1) {
      // The last tab stays and goes back to the knowledge home.
      if (filePath) {
        tabUndoStack = pushTabUndo(tabUndoStack, captureLiveTabSet(), 1);
        openWorkspaceHome();
      }
      return;
    }
    const before = captureLiveTabSet();
    tabUndoStack = pushTabUndo(tabUndoStack, before, 1);
    if (id !== activeTabId) {
      tabs = closeTab({ tabs, activeId: activeTabId }, id).tabs;
      void syncStore();
      return;
    }
    saveReadingProgress();
    const next = closeTab({ tabs, activeId: activeTabId }, id);
    tabs = next.tabs;
    await showTab(next.tabs.find(tab => tab.id === next.activeId)!);
  }

  async function restoreWorkspaceTabs() {
    const saved = restoreTabs(tabsByWorkspace[folderPath || '']);
    if (!saved) { startFreshTabs(); return; }
    tabs = saved.tabs;
    await showTab(saved.tabs.find(tab => tab.id === saved.activeId)!);
  }

  /** Tabs of every knowledge base, with the current one refreshed, ready for the settings file. */
  function tabsForStore() {
    if (tabs.length === 0) return $state.snapshot(tabsByWorkspace);
    const current = displayTabs.map(tab => {
      const copy = $state.snapshot(tab) as ReaderTab;
      if (tab.id === activeTabId && filePath && !navigating) {
        copy.history[copy.index] = { ...copy.history[copy.index], position: Math.round(window.scrollY) };
      }
      return trimHistory(copy);
    });
    tabsByWorkspace = { ...tabsByWorkspace, [folderPath || '']: { tabs: current, activeId: activeTabId } };
    return $state.snapshot(tabsByWorkspace);
  }

  function opensInNewTab(event: MouseEvent | KeyboardEvent) {
    return event.metaKey || event.ctrlKey || ('button' in event && event.button === 1);
  }

  /** Click opens in the current tab; ⌘/Ctrl-click or middle-click opens a new tab. */
  function openFromClick(event: MouseEvent, path: string, options: OpenFileOptions = {}) {
    if (event.type === 'auxclick' && event.button !== 1) return;
    if (opensInNewTab(event)) {
      event.preventDefault();
      tabsDiscovered = true;
      void openInNewTab(path, options);
    } else void openSpecificFile(path, options);
  }

  function tabTitle(tab: ReaderTab) {
    const path = tabPath(tab);
    if (!path) return folderPath ? workspaceName : t('misc.reader_title');
    return (path.split(/[/\\]/).pop() || path).replace(/\.(md|markdown|mdx)$/i, '');
  }

  function clearToast() {
    toastMessage = '';
    toastAction = null;
    activeToastTag = null;
    pendingReviewUndo = null;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  }

  function clearReviewToastState() {
    pendingReviewUndo = null;
    if (activeToastTag !== null) clearToast();
  }

  function showToast(
    message: string,
    options: {
      durationMs?: number;
      action?: { label: string; onClick: () => void };
      tag?: 'review-copy' | 'review-undo' | null;
    } = {}
  ) {
    toastMessage = message;
    toastAction = options.action ?? null;
    activeToastTag = options.tag ?? null;
    if (activeToastTag !== 'review-undo') pendingReviewUndo = null;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage = '';
      toastAction = null;
      activeToastTag = null;
      pendingReviewUndo = null;
      toastTimer = null;
    }, options.durationMs ?? 2300);
  }

  // ===== v0.13.0 AI Document Review Workbench (Annotations & Reading Diff) =====
  async function loadReviewStoreIfExists() {
    if (!('__TAURI_INTERNALS__' in window)) return;
    try {
      const hasFile = await exists('review-annotations.dat', { baseDir: BaseDirectory.AppData });
      if (!hasFile) return;
      reviewStore = await load('review-annotations.dat', { autoSave: false, defaults: {} });
      const schemaVersion = await reviewStore.get('schemaVersion');
      const files = await reviewStore.get('files');
      reviewStoreData = parseReviewStoreData({ schemaVersion, files });
    } catch (error) {
      console.warn('[ReviewStore] Unable to read review-annotations.dat:', error);
    }
  }

  function persistReviewStoreNow(): Promise<void> {
    if (reviewSaveTimer) {
      clearTimeout(reviewSaveTimer);
      reviewSaveTimer = null;
    }
    if (!('__TAURI_INTERNALS__' in window)) return Promise.resolve();
    const snapshot = $state.snapshot(reviewStoreData);
    reviewSaveChain = reviewSaveChain.then(async () => {
      try {
        if (!reviewStore) {
          reviewStore = await load('review-annotations.dat', { autoSave: false, defaults: {} });
        }
        await reviewStore.set('schemaVersion', REVIEW_STORE_SCHEMA_VERSION);
        await reviewStore.set('files', snapshot.files);
        await reviewStore.save();
      } catch (error) {
        console.error('[ReviewStore] Persist failed:', error);
      }
    });
    return reviewSaveChain;
  }

  function scheduleReviewSave() {
    if (reviewSaveTimer) clearTimeout(reviewSaveTimer);
    reviewSaveTimer = setTimeout(() => {
      reviewSaveTimer = null;
      void persistReviewStoreNow();
    }, 250);
  }

  function flushReviewSave(): Promise<void> {
    if (!reviewSaveTimer) return reviewSaveChain;
    return persistReviewStoreNow();
  }

  function clearExternalRefreshTimer() {
    if (externalRefreshTimer) {
      clearTimeout(externalRefreshTimer);
      externalRefreshTimer = null;
    }
  }

  function dismissSelectionBar() {
    selectionBarMode = 'hidden';
  }

  function clampComposerPosition() {
    if (typeof window === 'undefined') return;
    const width = Math.min(340, window.innerWidth - 32);
    const estHeight = 230;
    const minTop = displayTabs.length > 1 ? 104 : 68;
    const maxTop = Math.max(minTop, window.innerHeight - estHeight - 16);
    selectionBarPos = {
      left: Math.max(16, Math.min(window.innerWidth - width - 16, selectionBarPos.left)),
      top: Math.max(minTop, Math.min(maxTop, selectionBarPos.top)),
    };
  }

  function applyAnnotatedBlockMarkers() {
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article) return;
    for (const el of Array.from(article.querySelectorAll<HTMLElement>('.review-annotated-block'))) {
      el.classList.remove('review-annotated-block', 'review-annotated-block--pulse');
      delete el.dataset.reviewCount;
      delete el.dataset.reviewBlockLine;
    }
    if (!reviewModeEnabled || !filePath) return;
    const active = currentAnnotations.filter(a => !a.stale);
    if (active.length === 0) return;

    const blocks = collectLeafSourceBlocks(article);
    if (blocks.length === 0) return;

    const counts = new Map<HTMLElement, { count: number; firstLine: number }>();
    for (const annotation of active) {
      const covering = blocks
        .filter(b => b.lineStart <= annotation.lineStart && annotation.lineStart <= b.lineEnd)
        .sort((a, b) => (a.lineEnd - a.lineStart) - (b.lineEnd - b.lineStart));
      let target = covering[0];
      if (!target) {
        target = [...blocks].sort(
          (a, b) => Math.abs(a.lineStart - annotation.lineStart) - Math.abs(b.lineStart - annotation.lineStart)
        )[0];
      }
      if (!target) continue;
      const prev = counts.get(target.element);
      if (prev) {
        prev.count += 1;
        prev.firstLine = Math.min(prev.firstLine, annotation.lineStart);
      } else {
        counts.set(target.element, { count: 1, firstLine: annotation.lineStart });
      }
    }

    for (const [el, info] of counts.entries()) {
      el.classList.add('review-annotated-block');
      el.dataset.reviewCount = String(info.count);
      el.dataset.reviewBlockLine = String(info.firstLine);
    }
  }

  function reanchorCurrentDocumentAnnotations(immediateSave = false) {
    if (!filePath || !currentCanonicalKey || !reviewModeEnabled) return;
    const existing = reviewStoreData.files[currentCanonicalKey]?.annotations;
    if (!existing || existing.length === 0) return;
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article) return;

    const blocks = collectLeafSourceBlocks(article).map(({ lineStart, lineEnd, text }) => ({ lineStart, lineEnd, text }));
    const { annotations: next, changed } = reanchorAnnotations(existing, blocks);
    if (changed) {
      reviewStoreData = upsertFileAnnotations(reviewStoreData, currentCanonicalKey, filePath, next);
      if (immediateSave) void persistReviewStoreNow();
      else scheduleReviewSave();
    }
    applyAnnotatedBlockMarkers();
  }

  function handleReviewModeToggle() {
    void syncStore();
    if (!reviewModeEnabled) {
      dismissSelectionBar();
      clearReviewToastState();
      reviewPanelOpen = false;
      activeReviewAnnotationId = null;
      if (diffViewOpen) void exitDiffView({ restoreScroll: true });
      currentDiff = null;
      if (filePath && currentCanonicalKey && lastRenderedRaw !== '') {
        diffSnapshots.advanceBaseline(currentCanonicalKey, lastRenderedRaw);
      }
      applyAnnotatedBlockMarkers();
    } else if (filePath) {
      reanchorCurrentDocumentAnnotations(false);
    }
  }

  function openReviewPanel() {
    if (!reviewModeEnabled || currentAnnotations.length === 0) return;
    reviewPanelOpen = true;
    knowledgeEchoExpanded = false;
    drawerOpen = false;
  }

  function toggleReviewPanel() {
    if (reviewPanelOpen) reviewPanelOpen = false;
    else openReviewPanel();
  }

  function openEchoDesktop() {
    reviewPanelOpen = false;
    knowledgeEchoExpanded = true;
  }

  function handleArticlePointerDown(event: PointerEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('.review-floating-bar, .review-popover')) return;
    if (selectionBarMode === 'pill') {
      dismissSelectionBar();
    } else if (selectionBarMode === 'composer' && !selectionBarRef?.hasDraftText()) {
      dismissSelectionBar();
    }

    if (event.button !== 0 || !target?.closest('.md-reader__markdown-content')) {
      articlePointerDown.active = false;
      return;
    }
    articlePointerDown = {
      active: true,
      x: event.clientX,
      y: event.clientY,
      prevSel: window.getSelection()?.toString() ?? '',
    };
  }

  function handleArticlePointerUp(event: PointerEvent) {
    if (!articlePointerDown.active || event.button !== 0) return;
    const dx = event.clientX - articlePointerDown.x;
    const dy = event.clientY - articlePointerDown.y;
    const moved = Math.hypot(dx, dy) >= 5;
    const prevSel = articlePointerDown.prevSel;
    articlePointerDown.active = false;

    const selNow = window.getSelection();
    const curSel = selNow && !selNow.isCollapsed ? selNow.toString() : '';
    if (curSel && (moved || curSel !== prevSel)) {
      suppressNextArticleClickUntil = performance.now() + 260;
    }

    if (reviewModeEnabled && !showDiffBody && filePath) {
      requestAnimationFrame(() => evaluateArticleSelection());
    }
  }

  function handleDocumentSelectionChange() {
    if (selectionBarMode !== 'pill') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) dismissSelectionBar();
  }

  function computeSelectionSourceLines(article: Element, range: Range): { lineStart: number; lineEnd: number } {
    const leafBlocks = collectLeafSourceBlocks(article);
    const hitRanges: Array<{ lineStart: number; lineEnd: number }> = [];

    for (const block of leafBlocks) {
      try {
        if (!range.intersectsNode(block.element)) continue;
        // Verify the intersection actually selects non-empty text (guards triple-click endOffset === 0 on next <p>).
        const sub = document.createRange();
        sub.selectNodeContents(block.element);
        if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) {
          sub.setStart(range.startContainer, range.startOffset);
        }
        if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) {
          sub.setEnd(range.endContainer, range.endOffset);
        }
        if (!sub.collapsed && extractCleanTextFromFragment(sub.cloneContents()).length > 0) {
          hitRanges.push({ lineStart: block.lineStart, lineEnd: block.lineEnd });
        }
      } catch {
        // Ignore detached/range errors.
      }
    }

    if (hitRanges.length > 0) {
      return {
        lineStart: Math.min(...hitRanges.map(r => r.lineStart)),
        lineEnd: Math.max(...hitRanges.map(r => r.lineEnd)),
      };
    }

    const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
    const endEl = range.endContainer.nodeType === Node.ELEMENT_NODE
      ? (range.endContainer as Element)
      : range.endContainer.parentElement;
    const startBlock = startEl?.closest<HTMLElement>('[data-source-start]');
    const endBlock = (range.endOffset === 0 && endEl !== startEl)
      ? startBlock
      : (endEl?.closest<HTMLElement>('[data-source-start]') ?? startBlock);

    const s = Number(startBlock?.dataset.sourceStart);
    const e = Number(endBlock?.dataset.sourceEnd || endBlock?.dataset.sourceStart || s);
    if (Number.isFinite(s) && s >= 1) {
      return { lineStart: s, lineEnd: Number.isFinite(e) && e >= s ? e : s };
    }
    return { lineStart: 1, lineEnd: 1 };
  }

  function evaluateArticleSelection() {
    if (!reviewModeEnabled || showDiffBody || !filePath || selectionBarMode === 'composer') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      if (selectionBarMode === 'pill') dismissSelectionBar();
      return;
    }
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article) return;

    const range = sel.getRangeAt(0);
    const ancestorEl = range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
    if (!ancestorEl || !article.contains(ancestorEl)) {
      if (selectionBarMode === 'pill') dismissSelectionBar();
      return;
    }

    // Do not trigger fine selection inside a single Mermaid diagram SVG.
    const startEl = range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
    const endEl = range.endContainer.nodeType === Node.ELEMENT_NODE
      ? (range.endContainer as Element)
      : range.endContainer.parentElement;
    const startMermaid = startEl?.closest('.mermaid-diagram');
    if (startMermaid && startMermaid === endEl?.closest('.mermaid-diagram')) {
      dismissSelectionBar();
      return;
    }

    const cleaned = extractCleanTextFromFragment(range.cloneContents());
    const { quote, truncated } = normalizeQuoteText(cleaned);
    if (!quote) {
      dismissSelectionBar();
      return;
    }

    const { lineStart, lineEnd } = computeSelectionSourceLines(article, range);
    let rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      const rects = range.getClientRects();
      if (rects.length > 0) rect = rects[0];
    }
    if (rect.width === 0 && rect.height === 0) return;

    const pillWidth = 112;
    const pillHeight = 34;
    const centerX = rect.left + rect.width / 2;
    const minTop = displayTabs.length > 1 ? 104 : 68;
    const left = Math.max(16, Math.min(window.innerWidth - pillWidth - 16, centerX - pillWidth / 2));
    const top = rect.top - pillHeight - 8 >= minTop
      ? rect.top - pillHeight - 8
      : Math.min(window.innerHeight - pillHeight - 16, rect.bottom + 8);

    pendingSelection = { lineStart, lineEnd, quote, quoteTruncated: truncated };
    selectionBarPos = { left, top };
    selectionBarMode = 'pill';
  }

  function openSelectionComposer() {
    const width = Math.min(340, window.innerWidth - 32);
    const estHeight = 236;
    const minTop = displayTabs.length > 1 ? 104 : 68;
    const left = Math.max(16, Math.min(window.innerWidth - width - 16, selectionBarPos.left - (width - 112) / 2));
    const preferredTop = selectionBarPos.top + 38;
    const top = preferredTop + estHeight <= window.innerHeight - 16
      ? Math.max(minTop, preferredTop)
      : Math.max(minTop, window.innerHeight - estHeight - 16);
    selectionBarPos = { left, top };
    selectionBarMode = 'composer';
  }

  function saveNewAnnotation(comment: string) {
    if (!filePath || !currentCanonicalKey) return;
    clearReviewToastState();
    const id = `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nextItem: ReviewAnnotation = {
      id,
      filePath,
      lineStart: pendingSelection.lineStart,
      lineEnd: pendingSelection.lineEnd,
      quote: pendingSelection.quote,
      ...(pendingSelection.quoteTruncated ? { quoteTruncated: true } : {}),
      comment,
      createdAt: Date.now(),
    };
    const nextList = [...currentAnnotations, nextItem];
    reviewStoreData = upsertFileAnnotations(reviewStoreData, currentCanonicalKey, filePath, nextList);
    dismissSelectionBar();
    window.getSelection()?.removeAllRanges();
    activeReviewAnnotationId = id;
    openReviewPanel();
    applyAnnotatedBlockMarkers();
    void persistReviewStoreNow();
  }

  function updateAnnotationComment(id: string, comment: string) {
    if (!filePath || !currentCanonicalKey) return;
    const nextList = currentAnnotations.map(a => a.id === id ? { ...a, comment } : a);
    reviewStoreData = upsertFileAnnotations(reviewStoreData, currentCanonicalKey, filePath, nextList);
    void persistReviewStoreNow();
  }

  function deleteAnnotation(id: string) {
    if (!filePath || !currentCanonicalKey) return;
    const nextList = currentAnnotations.filter(a => a.id !== id);
    reviewStoreData = upsertFileAnnotations(reviewStoreData, currentCanonicalKey, filePath, nextList);
    if (nextList.length === 0) {
      reviewPanelOpen = false;
      activeReviewAnnotationId = null;
    }
    applyAnnotatedBlockMarkers();
    void persistReviewStoreNow();
  }

  function clearAnnotationsForCurrentDoc(expectedCanonicalKey = currentCanonicalKey) {
    if (!filePath || !currentCanonicalKey || currentCanonicalKey !== expectedCanonicalKey) return;
    const prev = [...currentAnnotations];
    if (prev.length === 0) return;

    const targetKey = currentCanonicalKey;
    const targetPath = filePath;
    reviewStoreData = upsertFileAnnotations(reviewStoreData, targetKey, targetPath, []);
    reviewPanelOpen = false;
    activeReviewAnnotationId = null;
    applyAnnotatedBlockMarkers();
    void persistReviewStoreNow();

    if (prev.length >= 2) {
      pendingReviewUndo = { canonicalKey: targetKey, filePath: targetPath, annotations: prev };
      showToast(`${t('review.cleared_toast_prefix')}${prev.length}${t('review.cleared_toast_suffix')}`, {
        durationMs: 5000,
        tag: 'review-undo',
        action: {
          label: t('review.undo'),
          onClick: () => undoClearAnnotations(targetKey),
        },
      });
    } else {
      clearReviewToastState();
    }
  }

  function undoClearAnnotations(expectedCanonicalKey: string) {
    if (!pendingReviewUndo || pendingReviewUndo.canonicalKey !== expectedCanonicalKey) return;
    if (currentCanonicalKey !== expectedCanonicalKey) return;
    const snapshot = pendingReviewUndo;
    clearToast();
    reviewStoreData = upsertFileAnnotations(
      reviewStoreData,
      snapshot.canonicalKey,
      snapshot.filePath,
      snapshot.annotations,
    );
    void persistReviewStoreNow();
    reanchorCurrentDocumentAnnotations(false);
    applyAnnotatedBlockMarkers();
  }

  async function copyReviewPrompt() {
    if (!filePath || !currentCanonicalKey || currentAnnotations.length === 0) return;
    const displayPath = resolveReviewDisplayPath(filePath, folderPath, currentPlatform);
    const prompt = formatReviewPrompt(currentAnnotations, displayPath);
    if (!prompt) return;
    const targetKey = currentCanonicalKey;
    const count = currentAnnotations.length;
    try {
      if ('__TAURI_INTERNALS__' in window) {
        await writeClipboardText(prompt);
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(prompt);
      }
      showToast(`${t('review.copied_toast_prefix')}${count}${t('review.copied_toast_suffix')}`, {
        durationMs: 5000,
        tag: 'review-copy',
        action: {
          label: t('review.clear_round_action'),
          onClick: () => clearAnnotationsForCurrentDoc(targetKey),
        },
      });
    } catch (error) {
      console.error('Copy review prompt failed:', error);
      showToast(t('review.copy_failed'));
    }
  }

  async function jumpToAnnotation(annotation: ReviewAnnotation) {
    activeReviewAnnotationId = annotation.id;
    if (annotation.stale) return;
    if (compactEchoMode) reviewPanelOpen = false;
    if (diffViewOpen) {
      diffViewOpen = false;
      await tick();
    }
    const article = document.querySelector('.md-reader__markdown-content');
    if (!article) return;
    const blocks = collectLeafSourceBlocks(article);
    const covering = blocks
      .filter(b => b.lineStart <= annotation.lineStart && annotation.lineStart <= b.lineEnd)
      .sort((a, b) => (a.lineEnd - a.lineStart) - (b.lineEnd - b.lineStart));
    const target = covering[0]
      ?? [...blocks].sort((a, b) => Math.abs(a.lineStart - annotation.lineStart) - Math.abs(b.lineStart - annotation.lineStart))[0];
    if (!target) return;
    target.element.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'center' });
    target.element.classList.remove('review-annotated-block--pulse');
    void target.element.offsetWidth;
    target.element.classList.add('review-annotated-block--pulse');
  }

  function enterDiffView() {
    if (!currentDiff || currentDiff.tooLarge || !reviewModeEnabled) return;
    closeFindBar(false);
    dismissSelectionBar();
    window.getSelection()?.removeAllRanges();
    preDiffScrollY = Math.round(window.scrollY);
    diffViewOpen = true;
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  async function exitDiffView(options: { restoreScroll?: boolean } = {}) {
    if (!diffViewOpen) return;
    diffViewOpen = false;
    if (options.restoreScroll) {
      const targetY = preDiffScrollY;
      await tick();
      window.scrollTo({ top: targetY, behavior: 'instant' });
    }
  }

  function toggleDiffView() {
    if (diffViewOpen) void exitDiffView({ restoreScroll: true });
    else enterDiffView();
  }

  function markDiffAsRead() {
    if (!filePath || !currentCanonicalKey) return;
    diffSnapshots.advanceBaseline(currentCanonicalKey, lastRenderedRaw);
    currentDiff = null;
    if (diffViewOpen) void exitDiffView({ restoreScroll: true });
  }

  function scheduleExternalRefresh(targetPath: string) {
    clearExternalRefreshTimer();
    externalRefreshTimer = setTimeout(() => {
      externalRefreshTimer = null;
      void checkExternalDiskChange(targetPath);
    }, 150);
  }

  async function checkExternalDiskChange(targetPath: string) {
    if (!targetPath || filePath !== targetPath || navigating) return;
    if (refreshInFlight) {
      refreshPending = true;
      return;
    }
    refreshInFlight = true;
    const navReq = navigationRequest;
    try {
      let diskRaw: string;
      try {
        diskRaw = await readTextFile(targetPath);
      } catch (error) {
        if (filePath === targetPath && navigationRequest === navReq) {
          diffViewOpen = false;
          readingError = { path: targetPath, options: {} };
        }
        console.warn('External file read failed:', error);
        return;
      }
      if (filePath !== targetPath || navigationRequest !== navReq) return;

      // Transient 0-byte write guard (non-atomic truncate + write).
      if (diskRaw === '' && lastRenderedRaw !== '') {
        await new Promise(resolve => setTimeout(resolve, 150));
        if (filePath !== targetPath || navigationRequest !== navReq) return;
        try {
          diskRaw = await readTextFile(targetPath);
        } catch {
          return;
        }
        if (filePath !== targetPath || navigationRequest !== navReq) return;
      }

      if (diskRaw === lastRenderedRaw) return;

      const key = canonicalAnnotationPath(targetPath, currentPlatform);
      const baseline = diffSnapshots.ensureBaseline(key, lastRenderedRaw);
      const savedScrollY = window.scrollY;
      markSeen(targetPath);
      await loadContent(renderReadingDocument(diskRaw), diffViewOpen ? {} : { position: savedScrollY });
      if (filePath !== targetPath || navigationRequest !== navReq) return;
      void syncStore();

      if (reviewModeEnabled) {
        const diff = computeReadingDiff(baseline, diskRaw);
        if (!diff.hasChanges) {
          currentDiff = null;
          diffViewOpen = false;
        } else {
          currentDiff = diff;
          if (diff.tooLarge) diffViewOpen = false;
        }
        reanchorCurrentDocumentAnnotations(false);
      } else {
        diffSnapshots.advanceBaseline(key, diskRaw);
        currentDiff = null;
        diffViewOpen = false;
      }
    } finally {
      refreshInFlight = false;
      if (refreshPending) {
        refreshPending = false;
        if (filePath === targetPath && navigationRequest === navReq) {
          void checkExternalDiskChange(targetPath);
        }
      }
    }
  }

  function rememberCurrentVisit() {
    if (navigating) return;
    saveReadingProgress();
    readingHistory = readingHistory.map((visit, index) => index === readingHistoryIndex
      ? { ...visit, position: window.scrollY } : visit);
  }

  function resetReadingHistory() {
    navigationRequest += 1;
    navigating = false;
    readingHistory = [{ path: '', position: 0, fromEcho: false }];
    readingHistoryIndex = 0;
  }

  function addReadingVisit(path: string, fromEcho = false) {
    readingHistory = [...readingHistory.slice(0, readingHistoryIndex + 1), { path, position: 0, fromEcho }];
    readingHistoryIndex = readingHistory.length - 1;
  }

  async function navigateReadingHistory(direction: number) {
    if (navigating) return;
    const index = readingHistoryIndex + direction;
    const visit = readingHistory[index];
    if (!visit) return;
    rememberCurrentVisit();
    if (visit.path) {
      const opened = await openSpecificFile(visit.path, { history: true, position: visit.position });
      if (opened) readingHistoryIndex = index;
    }
    else {
      readingHistoryIndex = index;
      openWorkspaceHome(true);
      await tick();
      window.scrollTo({ top: visit.position, behavior: 'instant' });
    }
  }

  function selectSidebarTab(tab: 'files' | 'toc') {
    sidebarTab = tab;
    void syncStore();
  }

  function toggleSidebar() {
    showSidebar = !showSidebar;
    void syncStore();
  }

  async function openSpecificFile(path: string, options: OpenFileOptions = {}) {
    if (!path) return false;
    if (!options.history && tabs.length > 1) {
      // Already open in another tab: go there instead of opening it twice.
      const other = findTabShowing(displayTabs, path, activeTabId);
      if (other) { await activateTab(other.id, options); return true; }
    }
    const standalone = options.standalone ?? !isWorkspaceFile(path);
    if (!options.history) rememberCurrentVisit();
    const request = ++navigationRequest;
    navigating = true;
    clearExternalRefreshTimer();
    dismissSelectionBar();
    clearReviewToastState();
    try {
      let rendered: PreparedDocument;
      try {
        // Commit navigation only after the new file can actually be read and rendered.
        rendered = renderReadingDocument(await readTextFile(path));
      } catch (error) {
        if (request !== navigationRequest) return false;
        readingError = { path, options: { ...options, history: false } };
        console.error('Unable to open Markdown file:', error);
        return false;
      }
      if (request !== navigationRequest) return false;
      if (!options.history && path !== filePath) addReadingVisit(path, options.fromEcho);
      readingError = null;
      if (unwatch) { unwatch(); unwatch = null; }
      if (compactEchoMode) knowledgeEchoExpanded = false;
      reviewPanelOpen = false;
      activeReviewAnnotationId = null;
      diffViewOpen = false;
      standaloneFilePath = standalone ? path : '';
      filePath = path;
      const key = canonicalAnnotationPath(path, currentPlatform);
      const baseline = diffSnapshots.ensureBaseline(key, rendered.raw);
      if (reviewModeEnabled && baseline !== rendered.raw) {
        const diff = computeReadingDiff(baseline, rendered.raw);
        currentDiff = diff.hasChanges ? diff : null;
      } else {
        currentDiff = null;
      }
      if ('__TAURI_INTERNALS__' in window) void getCurrentWindow().setTitle(filePath.split(/[/\\]/).pop() || t('misc.reader_title'));
      recentFiles = [path, ...recentFiles.filter(item => item !== path)].slice(0, 8);
      markSeen(path);
      await loadContent(rendered, { ...options, position: options.position ?? readingProgress[path]?.position ?? 0 });
      if (request !== navigationRequest) return false;
      if (reviewModeEnabled) {
        reanchorCurrentDocumentAnnotations(false);
      }
      await nextFrame();
      if (request !== navigationRequest) return false;
    } finally {
      if (request === navigationRequest) navigating = false;
    }
    const todaySelection = standalone ? undefined : dailyEchoSelections[folderPath];
    if (todaySelection?.day === currentDayKey && todaySelection.document?.path === path) {
      dailyEchoSelections = { ...dailyEchoSelections, [folderPath]: { ...todaySelection, read: true } };
    }
    void loadKnowledgeEchoes(path);
    
    syncStore();

    try {
      const targetKey = canonicalAnnotationPath(path, currentPlatform);
      const targetBase = canonicalBasename(path, currentPlatform);
      const parentDir = parentDirectory(path);
      const onWatchEvent = (event: any) => {
        if (filePath !== path) return;
        const type = event?.type;
        if (type && typeof type === 'object' && 'access' in type) return;
        const paths: string[] = Array.isArray(event?.paths) ? event.paths : [];
        if (paths.length > 0) {
          const matched = paths.some(p =>
            canonicalAnnotationPath(p, currentPlatform) === targetKey ||
            canonicalBasename(p, currentPlatform) === targetBase
          );
          if (!matched) return;
        }
        scheduleExternalRefresh(path);
      };
      let stopWatching: (() => void) | null = null;
      if (parentDir) {
        try {
          stopWatching = await watch(parentDir, onWatchEvent, { recursive: false, delayMs: 150 });
        } catch {
          stopWatching = await watch(path, onWatchEvent, { delayMs: 150 });
        }
      } else {
        stopWatching = await watch(path, onWatchEvent, { delayMs: 150 });
      }
      if (request === navigationRequest) unwatch = stopWatching;
      else stopWatching();
    } catch (e) {
      console.warn("Watch file failed:", e);
    }
    return request === navigationRequest;
  }

  async function retryReading() {
    if (!readingError || retryingReading) return;
    const { path, options } = readingError;
    retryingReading = true;
    try { await openSpecificFile(path, options); }
    finally { retryingReading = false; }
  }

  function echoPreferenceKey(sourcePath: string, targetPath: string) {
    return `${sourcePath}::${targetPath}`;
  }

  async function loadKnowledgeEchoes(sourcePath: string) {
    const requestId = ++echoRequestId;
    knowledgeEchoes = [];
    knowledgeEchoIndex = 0;
    if (!knowledgeEchoEnabled || isStandaloneFile || sourcePaths.length === 0 || !isWorkspaceFile(sourcePath)) {
      knowledgeEchoLoading = false;
      return;
    }
    knowledgeEchoLoading = true;
    try {
      const results = await invoke('find_knowledge_echoes', {
        rootPaths: sourcePaths,
        currentFile: sourcePath,
        limit: 8
      }) as KnowledgeEcho[];
      if (requestId !== echoRequestId || filePath !== sourcePath) return;
      const now = Date.now();
      knowledgeEchoes = results.filter(echo => {
        const preference = echoPreferences[echoPreferenceKey(sourcePath, echo.file_path)];
        return !preference?.dismissed && (!preference?.snoozedUntil || preference.snoozedUntil <= now);
      }).sort((a, b) => echoDisplayScore(sourcePath, b) - echoDisplayScore(sourcePath, a)).slice(0, 5);
    } catch (error) {
      if (requestId === echoRequestId) knowledgeEchoes = [];
      console.error('Failed to find knowledge echoes:', error);
    } finally {
      if (requestId === echoRequestId) knowledgeEchoLoading = false;
    }
  }

  function currentKnowledgeEcho() {
    return knowledgeEchoes[knowledgeEchoIndex];
  }

  function compactEchoLabel() {
    if (knowledgeEchoLoading) return t('echo.finding');
    return `${t('echo.found_prefix')}${knowledgeEchoes.length}${t('echo.found_suffix')}`;
  }

  function echoDisplayScore(sourcePath: string, echo: KnowledgeEcho) {
    const preference = echoPreferences[echoPreferenceKey(sourcePath, echo.file_path)];
    const lastRead = readingProgress[echo.file_path]?.updatedAt;
    const forgottenBonus = lastRead ? Math.min((Date.now() - lastRead) / 86400000 / 365, 1) * 0.06 : 0;
    return echo.score
      + (pinnedFiles.includes(echo.file_path) ? 0.09 : 0)
      + forgottenBonus
      + Math.min(preference?.helpfulCount || 0, 3) * 0.05
      + Math.min(preference?.openedCount || 0, 3) * 0.01;
  }

  async function updateEchoPreference(targetPath: string, update: Partial<EchoPreference>) {
    const key = echoPreferenceKey(filePath, targetPath);
    echoPreferences = {
      ...echoPreferences,
      [key]: { ...echoPreferences[key], ...update }
    };
    await syncStore();
  }

  function showNextEcho() {
    if (knowledgeEchoes.length < 2) return;
    knowledgeEchoIndex = (knowledgeEchoIndex + 1) % knowledgeEchoes.length;
  }

  function removeCurrentEcho() {
    knowledgeEchoes = knowledgeEchoes.filter((_, index) => index !== knowledgeEchoIndex);
    knowledgeEchoIndex = Math.min(knowledgeEchoIndex, Math.max(knowledgeEchoes.length - 1, 0));
    if (!knowledgeEchoes.length && compactEchoMode) closeEchoPeek();
  }

  function openEchoPeek() {
    echoReturnFocus = document.activeElement as HTMLElement;
    echoPeekScroll = window.scrollY;
    reviewPanelOpen = false;
    knowledgeEchoExpanded = true;
  }

  function closeEchoPeek() {
    knowledgeEchoExpanded = false;
    const position = echoPeekScroll;
    void tick().then(() => {
      window.scrollTo({ top: position, behavior: 'instant' });
      (echoTrigger?.isConnected ? echoTrigger : echoReturnFocus?.isConnected ? echoReturnFocus : null)?.focus({ preventScroll: true });
    });
  }

  function collapseEchoSidebar() {
    knowledgeEchoExpanded = false;
    void tick().then(() => echoTrigger?.focus({ preventScroll: true }));
  }

  function showEchoDialog(node: HTMLDialogElement) {
    node.showModal();
    node.querySelector<HTMLButtonElement>('.echo-peek__close')?.focus({ preventScroll: true });
    return { destroy() { if (node.open) node.close(); } };
  }

  function handleEchoBackdrop(event: MouseEvent) {
    const dialog = event.currentTarget as HTMLDialogElement;
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeEchoPeek();
  }

  async function openKnowledgeEcho(echo: KnowledgeEcho, newTab = false) {
    // Dismiss the temporary layer before navigating, without restoring its old scroll.
    if (compactEchoMode) knowledgeEchoExpanded = false;
    await updateEchoPreference(echo.file_path, {
      openedCount: (echoPreferences[echoPreferenceKey(filePath, echo.file_path)]?.openedCount || 0) + 1,
      lastOpenedAt: Date.now()
    });
    if (newTab) { tabsDiscovered = true; await openInNewTab(echo.file_path, { fromEcho: true }); }
    else await openSpecificFile(echo.file_path, { fromEcho: true });
  }

  function markEchoHelpful(echo: KnowledgeEcho) {
    const preference = echoPreferences[echoPreferenceKey(filePath, echo.file_path)];
    void updateEchoPreference(echo.file_path, { helpfulCount: (preference?.helpfulCount || 0) + 1 });
    showToast(t('echo.helpful_toast'));
  }

  function snoozeKnowledgeEcho(echo: KnowledgeEcho) {
    void updateEchoPreference(echo.file_path, { snoozedUntil: Date.now() + 7 * 86400000 });
    removeCurrentEcho();
    showToast(t('echo.snoozed_toast'));
  }

  function dismissKnowledgeEcho(echo: KnowledgeEcho) {
    void updateEchoPreference(echo.file_path, { dismissed: true });
    removeCurrentEcho();
    showToast(t('echo.dismissed_toast'));
  }

  function resetKnowledgeEchoes() {
    echoPreferences = {};
    showToast(t('echo.reset_toast'));
    syncStore();
    if (filePath) void loadKnowledgeEchoes(filePath);
  }

  function handleKnowledgeEchoToggle() {
    echoRequestId += 1;
    knowledgeEchoes = [];
    knowledgeEchoLoading = false;
    syncStore();
    if (knowledgeEchoEnabled && filePath) void loadKnowledgeEchoes(filePath);
  }

  function echoContext(echo: KnowledgeEcho) {
    const context: string[] = [];
    if (pinnedFiles.includes(echo.file_path)) context.push(t('echo.context_pinned'));
    const lastRead = readingProgress[echo.file_path]?.updatedAt;
    if (lastRead) {
      const days = Math.max(1, Math.floor((Date.now() - lastRead) / 86400000));
      if (days >= 7) context.push(`${days}${t('echo.context_days')}`);
    }
    if (context.length === 0) context.push(t('echo.context_related'));
    return context.join(' · ');
  }

  function togglePin(path: string) {
    const wasPinned = pinnedFiles.includes(path);
    pinnedFiles = wasPinned
      ? pinnedFiles.filter(item => item !== path)
      : [path, ...pinnedFiles];
    showToast(wasPinned ? t('workspace.unpinned_toast') : t('workspace.pinned_toast'));
    syncStore();
  }

  function saveReadingProgress() {
    if (!filePath || navigating || diffViewOpen) return;
    updateActiveHeader();
    readingProgress = {
      ...readingProgress,
      [filePath]: { position: Math.round(window.scrollY), total: Math.max(document.documentElement.scrollHeight - window.innerHeight, 1), updatedAt: Date.now() }
    };
    if (progressSaveTimer) clearTimeout(progressSaveTimer);
    progressSaveTimer = setTimeout(() => syncStore(), 700);
  }

  function openSearchResult(result: SearchResult, term = searchQuery, newTab = false) {
    const options = { search: { term: term.trim(), line: result.line_number } };
    if (newTab) { tabsDiscovered = true; void openInNewTab(result.file_path, options); }
    else void openSpecificFile(result.file_path, options);
  }

  function openGlobalSearch() {
    if (globalSearchOpen || newWorkspaceOpen) return;
    if (!folderPath || isStandaloneFile) {
      reviewPanelOpen = false;
      drawerOpen = true;
      return;
    }
    searchReturnFocus = compactEchoMode && knowledgeEchoExpanded ? (echoTrigger || null) : document.activeElement as HTMLElement;
    if (compactEchoMode) {
      knowledgeEchoExpanded = false;
      reviewPanelOpen = false;
    }
    drawerOpen = false;
    globalSearchOpen = true;
    tick().then(() => globalSearchInput?.focus());
  }

  function closeGlobalSearch() {
    globalSearchOpen = false;
    const returnFocus = searchReturnFocus;
    void tick().then(() => { if (returnFocus?.isConnected) returnFocus.focus(); });
  }

  function showSearchDialog(node: HTMLDialogElement) {
    node.showModal();
    return { destroy() { if (node.open) node.close(); } };
  }

  function handleSearchDialogKeys(event: KeyboardEvent) {
    if (event.key !== 'Tab' || event.isComposing) return;
    const dialog = event.currentTarget as HTMLDialogElement;
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>('input, button:not(:disabled)'))
      .filter(control => control.tabIndex >= 0);
    if (!controls.length) return;
    event.preventDefault();
    const index = controls.indexOf(document.activeElement as HTMLElement);
    const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    controls[next].focus();
  }

  function handleSearchBackdrop(event: MouseEvent) {
    const dialog = event.currentTarget as HTMLDialogElement;
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeGlobalSearch();
  }

  function handleSidebarKeys(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const control = target.closest<HTMLButtonElement>('[data-sidebar-control]');
    if (!control || event.altKey || event.ctrlKey || event.metaKey) return;
    const controls = Array.from(control.closest('.sidebar-content')?.querySelectorAll<HTMLButtonElement>('[data-sidebar-control]') || []);
    const index = controls.indexOf(control);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
        : Math.max(0, Math.min(controls.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      controls[next]?.focus();
    } else if (control.dataset.folderPath && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const path = control.dataset.folderPath;
      if (collapsedFolders.has(path) === (event.key === 'ArrowRight')) toggleFolder(path);
    }
  }

  function handleSearchKeys(event: KeyboardEvent) {
    if (event.isComposing || isGlobalSearching || globalSearchError) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const count = globalSearchResults.length;
      if (!count) return;
      selectedSearchIndex = (selectedSearchIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      void tick().then(() => document.getElementById(`search-result-${selectedSearchIndex}`)?.scrollIntoView({ block: 'nearest' }));
    } else if (event.key === 'Enter' && globalSearchResults[selectedSearchIndex]) {
      event.preventDefault();
      // ⌘/Ctrl+Enter opens the result in a new tab.
      openSearchResult(globalSearchResults[selectedSearchIndex], globalSearchQuery, event.metaKey || event.ctrlKey);
      closeGlobalSearch();
    }
  }

  function updateActiveHeader() {
    if (!filePath || headers.length === 0) return;
    const headingElements = headers
      .map(header => document.getElementById(header.id))
      .filter((heading): heading is HTMLElement => Boolean(heading));
    if (headingElements.length === 0) return;

    let activeHeading = headingElements[0];
    for (const heading of headingElements) {
      if (heading.getBoundingClientRect().top <= 150) activeHeading = heading;
      else break;
    }
    activeHeaderId = activeHeading.id;
  }

  async function scrollToSearchMatch(term: string, line = 0) {
    if (diffViewOpen) {
      diffViewOpen = false;
      await tick();
    }
    const article = document.querySelector('.md-reader__markdown-content');
    const terms = splitSearchTerms(term);
    if (!article || terms.length === 0) return;
    const mapped = Array.from(article.querySelectorAll<HTMLElement>('[data-source-start]'))
      .filter(element => Number(element.dataset.sourceStart) <= line && Number(element.dataset.sourceEnd) >= line)
      .sort((a, b) => (Number(a.dataset.sourceEnd) - Number(a.dataset.sourceStart)) - (Number(b.dataset.sourceEnd) - Number(b.dataset.sourceStart)));
    let target: Element | undefined = mapped[0];
    if (!target) {
      const loweredTerms = terms.map(t => t.toLocaleLowerCase());
      let bestScore = 0;
      for (const element of article.querySelectorAll('p, li, blockquote, pre, td, h1, h2, h3, h4, h5, h6')) {
        const text = element.textContent?.toLocaleLowerCase() || '';
        const score = loweredTerms.filter(t => text.includes(t)).length;
        if (score > bestScore) {
          bestScore = score;
          target = element;
          if (score === loweredTerms.length) break;
        }
      }
    }
    if (!target) return;
    highlightSearchMatch(target, term);
    target.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'center' });
  }

  function highlightSearchMatch(container: Element, term: string) {
    document.querySelectorAll('mark.search-highlight').forEach(mark => {
      if (mark.isConnected) mark.replaceWith(document.createTextNode(mark.textContent || ''));
    });
    const terms = splitSearchTerms(term);
    if (terms.length === 0) return;
    const pattern = new RegExp(terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu');
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current: Text | null;
    while ((current = walker.nextNode() as Text | null)) {
      if (current.textContent) textNodes.push(current);
    }
    const createdMarks: HTMLElement[] = [];
    for (const node of textNodes) {
      const source = node.textContent || '';
      const matches = Array.from(source.matchAll(pattern));
      if (matches.length === 0) continue;
      const fragment = document.createDocumentFragment();
      let end = 0;
      for (const match of matches) {
        const index = match.index!;
        if (index > end) fragment.append(source.slice(end, index));
        const mark = document.createElement('mark');
        mark.className = 'search-highlight';
        mark.textContent = match[0];
        fragment.append(mark);
        createdMarks.push(mark);
        end = index + match[0].length;
      }
      if (end < source.length) fragment.append(source.slice(end));
      node.replaceWith(fragment);
    }
    if (createdMarks.length > 0) {
      window.setTimeout(() => {
        for (const mark of createdMarks) {
          if (mark.isConnected) mark.classList.add('search-highlight--soft');
        }
      }, 2400);
      window.setTimeout(() => {
        for (const mark of createdMarks) {
          if (mark.isConnected) mark.replaceWith(document.createTextNode(mark.textContent || ''));
        }
      }, 4200);
    }
  }

  function progressPercent(path: string) {
    return readingPercent(readingProgress[path]);
  }

  function buildDailyEcho(): RediscoveryDocument | null {
    const selection = dailyEchoSelections[folderPath];
    if (selection?.day !== currentDayKey || selection.finished) return null;
    const doc = selection.document;
    return doc && markdownFiles.some(file => file.path === doc.path) ? doc : null;
  }

  function selectDailyEcho(): RediscoveryDocument | null {
    const now = Date.now();
    const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
    const recentSet = new Set(recentFiles.slice(0, 3));
    const candidates = markdownFiles.filter(file => {
      const preference = rediscoveryPreferences[file.path];
      return !preference?.dismissed && (!preference?.snoozedUntil || preference.snoozedUntil <= now);
    });
    const oldestFirst = (a: typeof candidates[number], b: typeof candidates[number]) =>
      (readingProgress[a.path]?.updatedAt || 0) - (readingProgress[b.path]?.updatedAt || 0);
    const dailyRank = (path: string) => stableHash(`${currentDayKey}:${path}`);
    const pickForToday = (items: typeof candidates, kind: RediscoveryKind) => {
      const item = [...items].sort((a, b) => dailyRank(a.path) - dailyRank(b.path))[0];
      return item ? { ...item, kind } : null;
    };

    const sleeping = candidates
      .filter(file => readingProgress[file.path]?.updatedAt && readingProgress[file.path].updatedAt <= sevenDaysAgo && !recentSet.has(file.path))
      .sort(oldestFirst)
      .slice(0, 12);
    const pinned = candidates
      .filter(file => pinnedFiles.includes(file.path) && !recentSet.has(file.path))
      .sort(oldestFirst)
      .slice(0, 12);
    const unread = candidates.filter(file => !readingProgress[file.path] && !recentSet.has(file.path));

    return pickForToday(sleeping, 'sleeping')
      || pickForToday(pinned, 'pinned')
      || pickForToday(unread, 'unread')
      || pickForToday(candidates.filter(file => !recentSet.has(file.path)), 'sleeping')
      || null;
  }

  function localDayKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function stableHash(value: string) {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
    return Math.abs(hash);
  }

  function rediscoveryReason(document: RediscoveryDocument) {
    if (document.kind === 'unread') return t('rediscovery.reason_unread');
    if (document.kind === 'pinned') return t('rediscovery.reason_pinned');
    const updatedAt = readingProgress[document.path]?.updatedAt;
    if (!updatedAt) return t('rediscovery.reason_sleeping');
    const days = Math.max(1, Math.floor((Date.now() - updatedAt) / 86400000));
    return `${days}${t('rediscovery.reason_days')}`;
  }

  async function loadDailyEchoPreview(path: string) {
    const requestId = ++dailyEchoPreviewRequestId;
    dailyEchoPreview = '';
    if (!path) {
      dailyEchoPreviewLoading = false;
      return;
    }
    dailyEchoPreviewLoading = true;
    try {
      const source = await readTextFile(path);
      if (requestId === dailyEchoPreviewRequestId) dailyEchoPreview = extractDailyEchoPreview(source);
    } catch (error) {
      console.warn('Failed to load daily echo preview:', error);
    } finally {
      if (requestId === dailyEchoPreviewRequestId) dailyEchoPreviewLoading = false;
    }
  }

  function extractDailyEchoPreview(source: string) {
    const withoutFrontmatter = source.replace(/^---\s*[\s\S]*?\n---\s*/m, '');
    const paragraphs = withoutFrontmatter
      .replace(/```[\s\S]*?```/g, ' ')
      .split(/\n\s*\n/)
      .map(block => block
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/^\s*>\s?/gm, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim())
      .filter(block => block.length >= 28 && !block.startsWith('|'));
    const preview = paragraphs[0] || '';
    return preview.length > 220 ? `${preview.slice(0, 217).trimEnd()}…` : preview;
  }

  function openDailyEchoReflection(document: RediscoveryDocument) {
    dailyEchoReflectionDraft = rediscoveryPreferences[document.path]?.reflection || '';
    dailyEchoReflectionOpen = true;
  }

  function markDailyEchoHelpful(document: RediscoveryDocument) {
    const preference = rediscoveryPreferences[document.path] || {};
    const today = currentDayKey;
    rediscoveryPreferences = {
      ...rediscoveryPreferences,
      [document.path]: {
        ...preference,
        helpfulCount: (preference.helpfulCount || 0) + (preference.lastHelpfulDay === today ? 0 : 1),
        lastHelpfulAt: Date.now(),
        lastHelpfulDay: today
      }
    };
    showToast(t('daily_echo.helpful_toast'));
    syncStore();
  }

  function saveDailyEchoReflection(document: RediscoveryDocument) {
    const preference = rediscoveryPreferences[document.path] || {};
    rediscoveryPreferences = {
      ...rediscoveryPreferences,
      [document.path]: {
        ...preference,
        reflection: dailyEchoReflectionDraft.trim() || undefined
      }
    };
    dailyEchoReflectionOpen = false;
    showToast(t('daily_echo.context_saved_toast'));
    syncStore();
  }

  function snoozeRediscovery(path: string, days: number) {
    rediscoveryPreferences = {
      ...rediscoveryPreferences,
      [path]: { ...rediscoveryPreferences[path], snoozedUntil: Date.now() + days * 86400000 }
    };
    dailyEchoFinishedDay = currentDayKey;
    finishDailyEcho();
    showToast(days === 1 ? t('rediscovery.skipped_toast') : t('rediscovery.snoozed_toast'));
    syncStore();
  }

  function dismissRediscovery(path: string) {
    rediscoveryPreferences = {
      ...rediscoveryPreferences,
      [path]: { ...rediscoveryPreferences[path], dismissed: true }
    };
    dailyEchoFinishedDay = currentDayKey;
    finishDailyEcho();
    showToast(t('rediscovery.dismissed_toast'));
    syncStore();
  }

  function finishDailyEcho() {
    const selection = dailyEchoSelections[folderPath];
    if (selection) dailyEchoSelections = { ...dailyEchoSelections, [folderPath]: { ...selection, finished: true } };
  }

  function resetRediscovery() {
    const selection = dailyEchoSelections[folderPath];
    if (selection) dailyEchoSelections = { ...dailyEchoSelections, [folderPath]: { ...selection, finished: false } };
    rediscoveryPreferences = Object.fromEntries(
      Object.entries(rediscoveryPreferences).flatMap(([path, preference]) => {
        const history: RediscoveryPreference = {
          helpfulCount: preference.helpfulCount,
          lastHelpfulAt: preference.lastHelpfulAt,
          lastHelpfulDay: preference.lastHelpfulDay,
          reflection: preference.reflection
        };
        return Object.values(history).some(value => value !== undefined) ? [[path, history]] : [];
      })
    );
    dailyEchoFinishedDay = '';
    showToast(t('rediscovery.reset_toast'));
    syncStore();
  }

  function seenAt(path: string): number | undefined {
    return Math.max(lastSeenAt[path] || 0, readingProgress[path]?.updatedAt || 0) || undefined;
  }

  function markSeen(path: string, at = Date.now()) {
    const entries = Object.entries({ ...lastSeenAt, [path]: at });
    // Keep the store small: only the most recently seen notes matter for change badges.
    lastSeenAt = Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, LAST_SEEN_LIMIT));
  }

  function markRecentChangesSeen() {
    const now = Date.now();
    const entries = Object.entries(lastSeenAt);
    for (const change of recentChanges) entries.push([change.file_path, now]);
    lastSeenAt = Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, LAST_SEEN_LIMIT));
    syncStore();
  }

  function formatLastRead(path: string) {
    return formatRelativeTime(readingProgress[path]?.updatedAt);
  }

  function formatRelativeTime(timestamp?: number) {
    if (!timestamp) return '';
    const elapsedMinutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    if (elapsedMinutes < 1) return t('workspace.just_now');
    if (elapsedMinutes < 60) return `${elapsedMinutes}${t('workspace.minutes_ago')}`;
    if (elapsedMinutes < 1440) return `${Math.floor(elapsedMinutes / 60)}${t('workspace.hours_ago')}`;
    const days = Math.floor(elapsedMinutes / 1440);
    return `${days}${t(days === 1 ? 'workspace.day_ago' : 'workspace.days_ago')}`;
  }

  function openWorkspaceHome(fromHistory = false) {
    if (!folderPath && !standaloneFilePath && !fromHistory) return;
    if (!fromHistory) {
      rememberCurrentVisit();
      if (filePath) addReadingVisit('');
    }
    navigationRequest += 1;
    void flushReviewSave();
    clearExternalRefreshTimer();
    closeFindBar(false);
    dismissSelectionBar();
    clearReviewToastState();
    reviewPanelOpen = false;
    activeReviewAnnotationId = null;
    diffViewOpen = false;
    currentDiff = null;
    lastRenderedRaw = '';
    lightboxItem = null;
    externalMenuOpen = false;
    readingError = null;
    navigating = false;
    if (unwatch) { unwatch(); unwatch = null; }
    echoRequestId += 1;
    knowledgeEchoes = [];
    knowledgeEchoLoading = false;
    standaloneFilePath = '';
    filePath = '';
    markdownHtml = '';
    currentFrontmatter = null;
    headers = [];
    activeHeaderId = '';
    getCurrentWindow().setTitle(workspaceName);
    if (!fromHistory) window.scrollTo({ top: 0, behavior: 'instant' });
    syncStore();
  }

  function closeWorkspace() {
    tabsForStore();
    saveReadingProgress();
    resetReadingHistory();
    startFreshTabs();
    tabUndoStack = [];
    tabMenu = null;
    void flushReviewSave();
    clearExternalRefreshTimer();
    closeFindBar(false);
    dismissSelectionBar();
    clearReviewToastState();
    reviewPanelOpen = false;
    activeReviewAnnotationId = null;
    diffViewOpen = false;
    currentDiff = null;
    lastRenderedRaw = '';
    lightboxItem = null;
    externalMenuOpen = false;
    workspaceSwitcherOpen = false;
    readingError = null;
    if (unwatch) {
      unwatch();
      unwatch = null;
    }
    folderPath = '';
    standaloneFilePath = '';
    recentChanges = [];
    echoRequestId += 1;
    knowledgeEchoes = [];
    knowledgeEchoLoading = false;
    filePath = '';
    folderFiles = [];
    headers = [];
    activeHeaderId = '';
    markdownHtml = '';
    currentFrontmatter = null;
    drawerOpen = false;
    getCurrentWindow().setTitle(t('misc.reader_title'));
    window.scrollTo({ top: 0, behavior: 'auto' });
    syncStore();
  }

  function dismissSingleReadingGuide() {
    singleReadingGuideDismissed = true;
    void syncStore();
  }

  function dismissFeedbackNudge() {
    feedbackNudgeDismissed = true;
    void syncStore();
  }

  async function sendFeedback(context = '') {
    const title = encodeURIComponent(context ? `[Feedback] ${context}` : '[Feedback] ');
    const productName = t('misc.reader_title');
    const intro = i18nState.locale === 'zh'
      ? `我已经读过几篇内容，想分享一个真实使用场景。\n\n`
      : `I've spent some time reading with ${productName} and want to share one real moment.\n\n`;
    const body = encodeURIComponent(`${intro}## ${i18nState.locale === 'zh' ? '它在哪个场景帮到了我？' : 'Where did it help?'}\n\n\n## ${i18nState.locale === 'zh' ? '还缺少什么？' : 'What is still missing?'}\n\n\n## Context (optional)\n- OS:\n- ${productName} version:`);
    try {
      if (context === 'after-reading') dismissFeedbackNudge();
      await openUrl(`https://github.com/Insight4Core/markdown_reader/issues/new?title=${title}&body=${body}`);
    } catch (error) {
      console.error('Failed to open feedback page:', error);
    }
  }

  async function scrollTo(id: string) {
    if (diffViewOpen) {
      diffViewOpen = false;
      await tick();
    }
    activeHeaderId = id;
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth' });
  }

  async function scrollToFragment(fragment: string) {
    if (diffViewOpen) {
      diffViewOpen = false;
      await tick();
    }
    if (!fragment) {
      window.scrollTo({ top: 0, behavior: reducedMotion ? 'instant' : 'smooth' });
      return true;
    }
    const article = document.querySelector('.md-reader__markdown-content');
    const candidates = fragmentCandidates(fragment);
    const target = Array.from(article?.querySelectorAll<HTMLElement>('[id], a[name]') || [])
      .find(element => candidates.includes(element.id) || candidates.includes(element.getAttribute('name') || ''));
    if (!target) return false;
    if (/^H[1-6]$/.test(target.tagName)) activeHeaderId = target.id;
    target.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'start' });
    return true;
  }

  async function handleMarkdownClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (!target.closest('.md-reader__markdown-content')) return;
    // auxclick only matters for the middle button (open a note link in a new tab).
    if (e.type === 'auxclick' && (e.button !== 1 || !target.closest('a'))) return;
    
    // 1. Handle Code Copy (never blocked by drag-selection guard)
    const copyBtn = target.closest('.md-reader__btn--copy');
    if (copyBtn) {
      const codeBlock = copyBtn.previousElementSibling;
      if (codeBlock && codeBlock.tagName.toLowerCase() === 'code') {
        const textToCopy = codeBlock.textContent || '';
        try {
          await navigator.clipboard.writeText(textToCopy);
          copyBtn.classList.add('copied');
          setTimeout(() => {
            copyBtn.classList.remove('copied');
          }, 2000);
        } catch (err) {
          console.error('Failed to copy text: ', err);
        }
      }
      return;
    }

    // 2. Suppress accidental click immediately following a real drag-selection gesture.
    if (e.type === 'click' && performance.now() <= suppressNextArticleClickUntil) {
      suppressNextArticleClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // 3. Clicking the left gutter indicator/badge of an annotated leaf block opens the review panel.
    if (e.type === 'click' && reviewModeEnabled && !target.closest('a, button')) {
      const annotatedBlock = target.closest<HTMLElement>('.review-annotated-block');
      if (annotatedBlock) {
        const relX = e.clientX - annotatedBlock.getBoundingClientRect().left;
        if (relX >= -28 && relX <= 4) {
          const blockLine = Number(annotatedBlock.dataset.reviewBlockLine);
          const match = currentAnnotations.find(a => !a.stale && a.lineStart === blockLine) ?? currentAnnotations[0];
          if (match) {
            e.preventDefault();
            e.stopPropagation();
            activeReviewAnnotationId = match.id;
            openReviewPanel();
            return;
          }
        }
      }
    }

    // Classify schemes before filesystem resolution; fragments are not filenames.
    const aTag = target.closest('a');
    if (aTag) {
      const wikiRaw = aTag.getAttribute('data-wikilink');
      if (wikiRaw) {
        e.preventDefault();
        const parsed = parseWikiLinkTarget(wikiRaw);
        if (!parsed) return;
        let candidateFiles = markdownFiles.map(file => file.path);
        let resolved = resolveWikiLink(parsed, {
          currentFilePath: filePath,
          workspaceFiles: candidateFiles,
          sourceRoots: sourcePaths
        });
        if (resolved.kind === 'missing' && filePath) {
          // Fallback for standalone notes or unindexed siblings in the same folder.
          const siblingDir = parentDirectory(filePath);
          if (siblingDir) {
            try {
              const entries = await readDir(siblingDir);
              const sep = siblingDir.endsWith('/') || siblingDir.endsWith('\\') ? '' : (siblingDir.includes('\\') && !siblingDir.includes('/') ? '\\' : '/');
              const siblingPaths = entries
                .filter(entry => entry.isFile && entry.name && isMarkdownPath(entry.name))
                .map(entry => `${siblingDir}${sep}${entry.name}`);
              if (siblingPaths.length > 0) {
                resolved = resolveWikiLink(parsed, {
                  currentFilePath: filePath,
                  workspaceFiles: [...new Set([...candidateFiles, ...siblingPaths])],
                  sourceRoots: [...sourcePaths, siblingDir]
                });
              }
            } catch {
              // Ignore fallback read errors and show standard missing-note toast.
            }
          }
        }
        try {
          if (resolved.kind === 'anchor') {
            if (!await scrollToFragment(resolved.fragment)) showToast(t('reading.anchor_missing'));
          } else if (resolved.kind === 'file') {
            if (normalizedPath(resolved.path) === normalizedPath(filePath) && resolved.fragment !== undefined) {
              if (!await scrollToFragment(resolved.fragment)) showToast(t('reading.anchor_missing'));
            } else if (opensInNewTab(e)) {
              tabsDiscovered = true;
              await openInNewTab(resolved.path, { anchor: resolved.fragment });
            } else {
              await openSpecificFile(resolved.path, { anchor: resolved.fragment });
            }
          } else {
            showToast(t('wikilink.not_found').replace('{name}', resolved.query));
          }
        } catch (error) {
          console.error('Unable to open wikilink:', error);
          showToast(t('reading.link_failed'));
        }
        return;
      }

      const href = aTag.getAttribute('href');
      if (!href) return;
      e.preventDefault();
      const link = parseReadingLink(href);
      try {
        if (link.kind === 'external') await openUrl(link.url);
        else if (link.kind === 'anchor') {
          if (!await scrollToFragment(link.fragment)) showToast(t('reading.anchor_missing'));
        } else if (link.kind === 'markdown') {
          const resolved = await resolve(await dirname(filePath), link.path);
          if (normalizedPath(resolved) === normalizedPath(filePath) && link.fragment !== undefined) {
            if (!await scrollToFragment(link.fragment)) showToast(t('reading.anchor_missing'));
          } else if (opensInNewTab(e)) {
            tabsDiscovered = true;
            await openInNewTab(resolved, { anchor: link.fragment });
          } else await openSpecificFile(resolved, { anchor: link.fragment });
        } else showToast(t('reading.link_unsupported'));
      } catch (error) {
        console.error('Unable to open link:', error);
        showToast(t('reading.link_failed'));
      }
      return;
    }

    // 3. Open images and rendered Mermaid diagrams in the lightbox (ignore linked images and failed diagrams).
    if (e.type !== 'click') return;
    const imgEl = target.closest('img');
    if (imgEl && shouldOpenImageLightbox({ tagName: imgEl.tagName, hasLinkAncestor: Boolean(imgEl.closest('a')) })) {
      const src = imgEl.currentSrc || imgEl.getAttribute('src') || '';
      if (src) {
        e.preventDefault();
        openLightbox({ kind: 'image', src, alt: imgEl.alt || imgEl.title || '' }, imgEl);
      }
      return;
    }

    const mermaidSlot = target.closest<HTMLElement>('.mermaid-diagram:not(.mermaid-diagram--failed):not(.mermaid-diagram--pending)');
    if (mermaidSlot) {
      const svg = mermaidSlot.querySelector<SVGSVGElement>('.mermaid-diagram__screen svg, .mermaid-diagram__both svg');
      if (svg) {
        e.preventDefault();
        const box = svg.getBoundingClientRect();
        openLightbox({
          kind: 'svg',
          markup: scopeSvgIds(svg.outerHTML, 'lb-'),
          width: Math.round(box.width),
          height: Math.round(box.height),
          label: svg.getAttribute('aria-label') || t('lightbox.diagram')
        }, mermaidSlot);
      }
    }
  }

  function toggleFolder(path: string) {
    if (collapsedFolders.has(path)) {
      collapsedFolders.delete(path);
    } else {
      collapsedFolders.add(path);
    }
    // trigger state reactivate gracefully for Sets
    collapsedFolders = new Set(collapsedFolders);
  }

  // Sidebar drag to resize
  let isResizing = false;
  function startResize(e: MouseEvent) {
    isResizing = true;
    document.body.style.cursor = 'col-resize';
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', stopResize);
  }

  function handleMouseMove(e: MouseEvent) {
    if (!isResizing) return;
    let newWidth = e.clientX;
    if (newWidth < 200) newWidth = 200;
    if (newWidth > 800) newWidth = 800;
    sidebarWidth = newWidth;
  }

  function stopResize() {
    if (isResizing) {
      isResizing = false;
      document.body.style.cursor = 'default';
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', stopResize);
      syncStore(); // Persist width
    }
  }
</script>

{#snippet echoPreview()}
  {#if knowledgeEchoLoading}
    <div class="knowledge-echo__loading" aria-live="polite">
      <span></span><span></span><span></span><p>{t('echo.listening')}</p>
    </div>
  {:else if currentKnowledgeEcho()}
    {@const echo = currentKnowledgeEcho()!}
    <div class="knowledge-echo__body">
      <div class="knowledge-echo__meta">
        <span>{t('echo.from_past')}</span>
        {#if knowledgeEchoes.length > 1}
          <button onclick={showNextEcho} aria-label={t('echo.next')}>{knowledgeEchoIndex + 1} / {knowledgeEchoes.length}<i aria-hidden="true">→</i></button>
        {/if}
      </div>
      <button class="knowledge-echo__document" onclick={(event) => openKnowledgeEcho(echo, opensInNewTab(event))}>
        <strong>{echo.file_name.replace(/\.(md|markdown|mdx)$/i, '')}</strong>
        <small>{echoContext(echo)}</small>
        <blockquote>{echo.snippet || t('echo.no_preview')}</blockquote>
      </button>
      {#if echo.matched_terms.length}
        <div class="knowledge-echo__terms" aria-label={t('echo.shared_ideas')}>
          {#each echo.matched_terms.slice(0, 3) as term}<span>{term}</span>{/each}
        </div>
      {/if}
      <button class="knowledge-echo__open" onclick={(event) => openKnowledgeEcho(echo, opensInNewTab(event))}>{t('echo.open')}<span aria-hidden="true">↗</span></button>
      <div class="knowledge-echo__feedback">
        <button onclick={() => markEchoHelpful(echo)}>♡ {t('echo.helpful')}</button>
        <button onclick={() => snoozeKnowledgeEcho(echo)}>{t('echo.later')}</button>
        <button onclick={() => dismissKnowledgeEcho(echo)}>{t('echo.not_related')}</button>
      </div>
      {#if compactEchoMode && toastMessage}<p class="knowledge-echo__notice" role="status">{toastMessage}</p>{/if}
      <p class="knowledge-echo__privacy"><span aria-hidden="true">●</span>{t('echo.local')}</p>
    </div>
  {/if}
{/snippet}

{#snippet searchExcerpt(text: string, query: string)}
  {#each highlightParts(text, query) as part}
    {#if part.matched}<mark class="result-highlight">{part.text}</mark>{:else}{part.text}{/if}
  {/each}
{/snippet}

<div class="md-reader" style="--side-width: {sidebarWidth}px;">
  {#if folderPath || filePath}
  <div class="md-reader__side">
    <WorkspaceSwitcher
      {folderPath}
      {workspaceName}
      {recentWorkspaces}
      bind:open={workspaceSwitcherOpen}
      {reducedMotion}
      onGoHome={() => openWorkspaceHome()}
      onSelectWorkspace={switchWorkspace}
      onRemoveWorkspace={removeRecentWorkspaceEntry}
      onOpenFolder={openFolder}
      onNewWorkspace={showNewWorkspace}
    />
    <div class="sidebar-tabs" class:sidebar-tabs--toc={sidebarTab === 'toc'}>
      <button aria-pressed={sidebarTab === 'files'} class={sidebarTab === 'files' ? 'active' : ''} onclick={() => selectSidebarTab('files')}>{t('sidebar.files')}</button>
      <button aria-pressed={sidebarTab === 'toc'} class={sidebarTab === 'toc' ? 'active' : ''} onclick={() => selectSidebarTab('toc')}>{t('sidebar.toc')}</button>
    </div>
    
    <div class="sidebar-content">
      {#if sidebarTab === 'files'}
        <div class="sidebar-search">
          <input type="search" bind:value={searchQuery} aria-label={t('search.title')} placeholder={t('sidebar.search_placeholder')} class="search-input" />
        </div>
        <p class="visually-hidden" role="status" aria-live="polite">{isSearching ? t('search.loading') : sidebarSearchError ? t('search.failed') : searchQuery.trim() && searchResults.length === 0 ? t('search.empty') : ''}</p>
        <ul style="margin:0; padding:0; list-style: none;">
          {#if searchQuery.trim() !== ''}
             {#if isSearching}
               <li class="sidebar-empty">{t('search.loading')}</li>
             {:else if sidebarSearchError}
               <li class="sidebar-empty"><p>{t('search.failed')}</p><button class="search-retry" onclick={() => sidebarSearchRetry += 1}>{t('reading.retry')}</button></li>
             {:else if searchResults.length === 0}
               <li class="sidebar-empty">{t('search.empty')}</li>
             {:else}
               {#each sidebarSearchGroups as group}
                 <li class="search-group">
                   <div class="search-group__heading"><strong>{group.file_name}</strong><small title={group.file_path}>{documentContext(group.file_path, sourcePaths)}</small></div>
                   {#each group.matches as res}
                     <button class="search-item {filePath === res.file_path ? 'active-file' : ''}" aria-label={`${group.file_name} · L${res.line_number} · ${res.snippet}`} data-sidebar-control onkeydown={handleSidebarKeys} onclick={(event) => openSearchResult(res, searchQuery, opensInNewTab(event))}>
                       <span class="search-item__line">L{res.line_number}</span><span class="search-item__snippet">{@render searchExcerpt(res.snippet, searchQuery)}</span>
                     </button>
                   {/each}
                 </li>
               {/each}
             {/if}
          {:else}
             {#if visibleTreeFiles.length === 0}
                <li class="sidebar-empty">{t('sidebar.no_md_match')}</li>
             {:else}
                {#each visibleTreeFiles as f}
                  {#if f.isDir}
                    <li><button class:folder-item--source={f.isSource} class="folder-item" data-sidebar-control data-folder-path={f.path} aria-expanded={!collapsedFolders.has(f.path)} onkeydown={handleSidebarKeys} style="padding-left: {16 + (f.depth - 1) * 12}px" onclick={() => toggleFolder(f.path)}>
                      <span class="folder-arrow" aria-hidden="true">{collapsedFolders.has(f.path) ? '›' : '⌄'}</span>
                      <span class="file-icon file-icon--folder" aria-hidden="true">{f.isSource ? '↗' : ''}</span>
                      <span class="file-name" title={f.name}>{f.isSource ? t('workspace.linked_source') + ' · ' : ''}{f.name}</span>
                    </button></li>
                  {:else}
                    <li class:file-item--source={f.isSource} class="file-item {filePath === f.path ? 'active-file' : ''}">
                      <button class="file-open" data-sidebar-control aria-current={filePath === f.path ? 'page' : undefined} onkeydown={handleSidebarKeys} style="padding-left: {26 + (f.depth - 1) * 12}px" onclick={(event) => openFromClick(event, f.path)} onauxclick={(event) => openFromClick(event, f.path)}>
                      <span class="file-icon file-icon--document" aria-hidden="true"></span>
                      <span class="file-name" title={f.name}>{f.isSource ? '↗ ' + t('workspace.linked_note') + ' · ' : ''}{f.name}</span>
                      </button>
                      <button class:visible={pinnedFiles.includes(f.path)} class="pin-button" aria-label={`${pinnedFiles.includes(f.path) ? t('workspace.unpin') : t('workspace.pin')} ${f.name}`} onclick={() => togglePin(f.path)}>✦</button>
                    </li>
                  {/if}
                {/each}
             {/if}
          {/if}
        </ul>
      {:else}
        <ul style="margin:0; padding:0;">
          {#if headers.length === 0}
            <li class="sidebar-empty">{t('sidebar.no_toc')}</li>
          {:else}
            {#each headers as h}
              <li class="md-reader__side-h{h.level}" class:toc-active={activeHeaderId === h.id}>
                <a href="#{h.id}" aria-current={activeHeaderId === h.id ? 'location' : undefined} onclick={(e) => { e.preventDefault(); scrollTo(h.id); }}>
                  {h.text}
                </a>
              </li>
            {/each}
          {/if}
        </ul>
      {/if}
    </div>
    
    <!-- Resizer Handle -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sidebar-resizer" onmousedown={startResize}></div>
  </div>
  {/if}

  <div class="md-reader__body" style={!folderPath && !filePath ? 'padding-left: 0' : undefined} style:--reader-chrome-height={displayTabs.length > 1 ? '110px' : '72px'}>
    {#if folderPath || filePath}
    {#if displayTabs.length > 1}
      <div class="tab-strip" role="tablist" aria-label={t('tabs.label')}>
        <div class="tab-strip__list">
          {#each displayTabs as tab (tab.id)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="tab-strip__tab" class:tab-strip__tab--active={tab.id === activeTabId} oncontextmenu={(event) => openTabContextMenu(event, tab.id)}>
              <button role="tab" aria-selected={tab.id === activeTabId} title={tabPath(tab) || tabTitle(tab)} onclick={() => activateTab(tab.id)} onauxclick={(event) => { if (event.button === 1) { event.preventDefault(); void closeTabById(tab.id); } }}>
                <span>{tabTitle(tab)}</span>
              </button>
              <button class="tab-strip__close" aria-label={`${t('tabs.close')} · ${tabTitle(tab)}`} title={t('tabs.close') + (isMac ? ' · ⌘W' : ' · Ctrl W')} onclick={() => closeTabById(tab.id)}>×</button>
            </div>
          {/each}
          <button class="tab-strip__new" aria-label={t('tabs.new')} title={t('tabs.new') + (isMac ? ' · ⌘T' : ' · Ctrl T')} onclick={openHomeTab}>＋</button>
        </div>
        <button class="tab-strip__more" class:tab-strip__more--open={Boolean(tabMenu && !tabMenu.showCloseSingle)} aria-haspopup="menu" aria-expanded={Boolean(tabMenu && !tabMenu.showCloseSingle)} aria-label={t('tabs.more_actions')} title={t('tabs.more_actions')} onclick={openTabOverflowMenu}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
        </button>
      </div>
    {/if}
    <nav class="reading-toolbar" class:reading-toolbar--under-tabs={displayTabs.length > 1} aria-label={t('navigation.label')}>
      <button class="reading-toolbar__sidebar" aria-label={showSidebar ? t('navigation.hide_sidebar') : t('navigation.show_sidebar')} title={showSidebar ? t('navigation.hide_sidebar') : t('navigation.show_sidebar')} aria-pressed={showSidebar} onclick={toggleSidebar}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16M5.5 8h1M5.5 11h1"/></svg>
      </button>
      <span class="reading-toolbar__divider" aria-hidden="true"></span>
      <button disabled={navigating || readingHistoryIndex === 0} aria-label={t('navigation.back')} title={t('navigation.back') + ' · Alt + ←'} onclick={() => navigateReadingHistory(-1)}>←</button>
      <button disabled={navigating || readingHistoryIndex >= readingHistory.length - 1} aria-label={t('navigation.forward')} title={t('navigation.forward') + ' · Alt + →'} onclick={() => navigateReadingHistory(1)}>→</button>
      {#if filePath && (compactEchoMode || activeRightRail !== 'echo') && knowledgeEchoes.length > 0}
        <button bind:this={echoTrigger} class="reading-toolbar__echo" onclick={() => compactEchoMode ? openEchoPeek() : openEchoDesktop()} aria-label={compactEchoLabel()} aria-haspopup={compactEchoMode ? 'dialog' : undefined} aria-controls={compactEchoMode ? 'echo-peek' : 'echo-sidebar-content'} aria-expanded={activeRightRail === 'echo'}><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M7 5a9 9 0 0 0 0 14M17 5a9 9 0 0 1 0 14"/></svg><span>{t('echo.title')}</span><small>{knowledgeEchoes.length}</small></button>
      {/if}
      {#if filePath && !readingError && reviewModeEnabled && currentAnnotations.length > 0}
        <button
          class="reading-toolbar__review"
          class:reading-toolbar__review--active={reviewPanelOpen}
          onclick={toggleReviewPanel}
          aria-pressed={reviewPanelOpen}
          title={t('review.panel_title')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <span class="reading-toolbar__review-label">{t('review.toolbar_btn')}</span>
          <small>{currentAnnotations.length}</small>
        </button>
        <button
          class="reading-toolbar__copy-review"
          onclick={copyReviewPrompt}
          title={`${t('review.copy_btn')} (${isMac ? '⌥⌘C' : 'Ctrl+Alt+C'})`}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          <span class="reading-toolbar__review-label">{t('review.copy_btn')}</span>
          <small>({currentAnnotations.length})</small>
        </button>
      {/if}
      <button class="reading-toolbar__search" onclick={openGlobalSearch} disabled={!folderPath || isStandaloneFile} title={t('search.title')}>{t('search.title')} <kbd>⌘ / Ctrl K</kbd></button>
      {#if filePath && !readingError}
        <div class="external-menu">
          <button class="external-menu__trigger" aria-haspopup="menu" aria-expanded={externalMenuOpen} aria-controls="external-menu-list" title={t('external.open_editor')} onclick={() => { externalMenuOpen = !externalMenuOpen; if (externalMenuOpen) exportMenuOpen = false; }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14 5h5v5m0-5L10 14"/><path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/></svg>
            <span>{t('external.menu')}</span>
          </button>
          {#if externalMenuOpen}
            <div class="export-menu__list" id="external-menu-list" role="menu" transition:fly={{ y: -4, duration: reducedMotion ? 0 : 140 }}>
              <button role="menuitem" onclick={openCurrentExternally}>
                <strong>{t('external.open_editor')}</strong>
                <small>{externalEditor.trim() ? `${t('external.open_custom_hint')}${externalEditor.trim()}` : t('external.open_default_hint')}</small>
              </button>
              <button role="menuitem" onclick={revealCurrentInManager}>
                <strong>{revealLabel()}</strong>
                <small>{t('external.reveal_hint')}</small>
              </button>
            </div>
          {/if}
        </div>
        <div class="export-menu">
          <button class="export-menu__trigger" aria-haspopup="menu" aria-expanded={exportMenuOpen} aria-controls="export-menu-list" title={t('export.menu')} onclick={() => { exportMenuOpen = !exportMenuOpen; if (exportMenuOpen) externalMenuOpen = false; }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 15V4m0 0-4 4m4-4 4 4"/><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg>
            <span>{t('export.menu')}</span>
          </button>
          {#if exportMenuOpen}
            <div class="export-menu__list" id="export-menu-list" role="menu" transition:fly={{ y: -4, duration: reducedMotion ? 0 : 140 }}>
              <button role="menuitem" onclick={copyArticleAsRichText}><strong>{t('export.copy_rich')}</strong><small>{t('export.copy_rich_hint')}</small></button>
              <button role="menuitem" onclick={copyMarkdownSource}><strong>{t('export.copy_markdown')}</strong><small>{t('export.copy_markdown_hint')}</small></button>
              <span class="export-menu__divider" aria-hidden="true"></span>
              <button role="menuitem" onclick={exportPdf}><strong>{t('export.pdf')}</strong><small>{t('export.pdf_hint')}</small><kbd>⌘ / Ctrl P</kbd></button>
            </div>
          {/if}
        </div>
      {/if}
      {#if readingHistory[readingHistoryIndex]?.fromEcho && readingHistoryIndex > 0}
        <button class="reading-toolbar__return" disabled={navigating} onclick={() => navigateReadingHistory(-1)}>{t('navigation.return_reading')}</button>
      {/if}
    </nav>
    {/if}
    {#if readingError}
      <aside class="reading-error" role="alert" aria-label={t('reading.failed_title')}>
        <div><strong>{t('reading.failed_title')}</strong><span class="reading-error__path">{sourceName(readingError.path)}</span><p>{t('reading.failed_hint')}</p></div>
        <div class="reading-error__actions"><button onclick={retryReading} disabled={retryingReading}>{retryingReading ? t('reading.retrying') : t('reading.retry')}</button><button onclick={() => readingError = null}>{filePath ? t('reading.dismiss') : t('reading.dismiss_empty')}</button></div>
      </aside>
    {/if}
    {#if !filePath}
      <div class:workspace-home={Boolean(folderPath)} class="welcome">
        <div class="welcome__orb welcome__orb--one"></div>
        <div class="welcome__orb welcome__orb--two"></div>
        <div class="welcome__mark"><span>✦</span></div>
        {#if folderPath}
          <p class="welcome__eyebrow">{t('workspace.eyebrow')}</p>
          <h2>{workspaceName}</h2>
          <p class="welcome__subtitle" title={folderPath}>{markdownFiles.length} {t('workspace.documents')} · {folderPath}</p>
          {#if resumeDocument}
            <button class="workspace-resume" onclick={(event) => openFromClick(event, resumeDocument.path)} onauxclick={(event) => openFromClick(event, resumeDocument.path)}>
              <span class="workspace-resume__body"><span class="workspace-resume__action">{t('workspace.resume')}</span><strong>{resumeDocument.name.replace(/\.(md|markdown|mdx)$/i, '')}</strong><small>{t('workspace.last_read')}{formatLastRead(resumeDocument.path)} · {progressPercent(resumeDocument.path)}%</small></span>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
            </button>
          {/if}
          <div class="workspace-sources" aria-label={t('workspace.sources')}>
            <span>{t('workspace.primary_source')}: {sourceName(folderPath)}</span>
            {#each linkedSourcePaths as source}
              <span class="workspace-source-chip" title={source}>↗ {sourceName(source)}<button aria-label={t('workspace.remove_source')} onclick={() => removeLinkedFolder(source)}>×</button></span>
            {/each}
            {#each linkedFilePaths as source}
              <span class="workspace-source-chip" title={source}>↗ {sourceName(source)}<button aria-label={t('workspace.remove_file')} onclick={() => removeLinkedFile(source)}>×</button></span>
            {/each}
            <button class="workspace-sources__add" onclick={addLinkedFolder}>＋ {t('workspace.add_source')}</button>
          </div>
          <div class="workspace-grid">
            {#if recentChangeItems.length}
            <section class="workspace-card workspace-card--changes" aria-labelledby="recent-changes-title">
              <div class="changes__heading">
                <div class="workspace-card__heading"><span>↻</span><h3 id="recent-changes-title">{t('changes.title')}</h3></div>
                <span class="changes__summary">
                  {#if recentNewCount || recentUpdatedCount}
                    {[recentNewCount ? `${recentNewCount} ${t('changes.new_count')}` : '', recentUpdatedCount ? `${recentUpdatedCount} ${t('changes.updated_count')}` : ''].filter(Boolean).join(' · ')}
                  {:else}
                    {t('changes.all_read')}
                  {/if}
                  · {t('changes.window')}
                </span>
                {#if recentNewCount || recentUpdatedCount}
                  <button class="changes__mark-read" onclick={markRecentChangesSeen}>{t('changes.mark_read')}</button>
                {/if}
              </div>
              <div class="document-list changes-list">
                {#each recentChangeItems as change (change.file_path)}
                  <button class="changes-list__item changes-list__item--{change.status}" onclick={(event) => openFromClick(event, change.file_path)} onauxclick={(event) => openFromClick(event, change.file_path)}>
                    <span class="changes-list__status">{t(`changes.${change.status}`)}</span>
                    <span class="changes-list__name">{change.file_name.replace(/\.(md|markdown|mdx)$/i, '')}</span>
                    <small>{documentLocation(change.file_path, sourcePaths)} · {formatRelativeTime(change.modified_at)}</small>
                  </button>
                {/each}
              </div>
            </section>
            {/if}
            <section class="workspace-card workspace-card--daily-echo">
              <div class="daily-echo__heading">
                <div>
                  <span class="daily-echo__date">{t('daily_echo.eyebrow')}</span>
                  <h3>{t('daily_echo.title')}</h3>
                </div>
                <span class="daily-echo__local"><i>●</i>{t('rediscovery.local')}</span>
              </div>
              {#if dailyEcho}
                <article class="daily-echo">
                  <div class="daily-echo__content">
                    <p class="daily-echo__reason">{#if dailyEchoSelections[folderPath]?.read}✓ {t('daily_echo.read')}{:else}{rediscoveryReason(dailyEcho)}{/if}</p>
                    <button class="daily-echo__document" onclick={(event) => openFromClick(event, dailyEcho.path)} onauxclick={(event) => openFromClick(event, dailyEcho.path)}>
                      <strong>{dailyEcho.name.replace(/\.(md|markdown|mdx)$/i, '')}</strong>
                      {#if dailyEchoPreviewLoading}
                        <span class="daily-echo__preview daily-echo__preview--loading"></span>
                      {:else if dailyEchoPreview}
                        <blockquote>“{dailyEchoPreview}”</blockquote>
                      {:else}
                        <blockquote>{t('daily_echo.no_preview')}</blockquote>
                      {/if}
                    </button>
                    <p class="daily-echo__path">{dailyEcho.path.replace(folderPath, '').replace(/^[/\\]/, '')}</p>
                  </div>
                  <div class="daily-echo__actions">
                    <button class="daily-echo__open" onclick={(event) => openFromClick(event, dailyEcho.path)} onauxclick={(event) => openFromClick(event, dailyEcho.path)}>{t('daily_echo.open')}<span>→</span></button>
                    <button class:daily-echo__helpful--saved={rediscoveryPreferences[dailyEcho.path]?.lastHelpfulDay === currentDayKey} class="daily-echo__helpful" onclick={() => markDailyEchoHelpful(dailyEcho)}>
                      {rediscoveryPreferences[dailyEcho.path]?.lastHelpfulDay === currentDayKey ? '✓ ' + t('daily_echo.helpful_saved') : '♡ ' + t('daily_echo.helpful')}
                    </button>
                    {#if rediscoveryPreferences[dailyEcho.path]?.lastHelpfulDay === currentDayKey}
                      <button class="daily-echo__add-context" onclick={() => openDailyEchoReflection(dailyEcho)}>{t('daily_echo.add_context')}</button>
                    {/if}
                    <details class="daily-echo__menu">
                      <summary aria-label={t('rediscovery.more')}>•••</summary>
                      <div>
                        <button onclick={() => snoozeRediscovery(dailyEcho.path, 1)}>{t('daily_echo.tomorrow')}</button>
                        <button onclick={() => snoozeRediscovery(dailyEcho.path, 30)}>{t('rediscovery.in_30_days')}</button>
                        <button onclick={() => dismissRediscovery(dailyEcho.path)}>{t('rediscovery.dismiss')}</button>
                      </div>
                    </details>
                  </div>
                  {#if dailyEchoReflectionOpen}
                    <div class="daily-echo__reflection" transition:slide={{ duration: reducedMotion ? 0 : 220, easing: cubicOut }}>
                      <label for="daily-echo-reflection">{t('daily_echo.reflection_label')}</label>
                      <textarea id="daily-echo-reflection" bind:value={dailyEchoReflectionDraft} maxlength="240" placeholder={t('daily_echo.reflection_placeholder')}></textarea>
                      <div>
                        <button onclick={() => dailyEchoReflectionOpen = false}>{t('workspace.cancel')}</button>
                        <button class="daily-echo__reflection-save" onclick={() => saveDailyEchoReflection(dailyEcho)}>{t('daily_echo.save')}</button>
                      </div>
                    </div>
                  {/if}
                </article>
              {:else}
                <p class="workspace-card__empty daily-echo__empty">{dailyEchoSelections[folderPath]?.day === currentDayKey && dailyEchoSelections[folderPath]?.finished ? t('daily_echo.done') : t('daily_echo.empty')}</p>
              {/if}
              {#if hiddenRediscoveryCount > 0}
                <button class="rediscovery-reset" onclick={resetRediscovery}>{t('rediscovery.restore')} ({hiddenRediscoveryCount})</button>
              {/if}
            </section>
            {#if moreContinueDocuments.length}
            <section class="workspace-card workspace-card--continue">
              <div class="workspace-card__heading"><span>↳</span><h3>{t('workspace.continue')}</h3></div>
                <div class="document-list">
                  {#each moreContinueDocuments as doc}
                    <button onclick={(event) => openFromClick(event, doc.path)} onauxclick={(event) => openFromClick(event, doc.path)}><span>{doc.name}</span><small>{t('workspace.last_read')}{formatLastRead(doc.path)} · {progressPercent(doc.path)}%</small><i class="document-list__progress"><i style="width: {progressPercent(doc.path)}%"></i></i></button>
                  {/each}
                </div>
            </section>
            {/if}
            <section class="workspace-card workspace-card--pinned">
              <div class="workspace-card__heading"><span>✦</span><h3>{t('workspace.pinned')}</h3></div>
              {#if pinnedDocuments.length}
                <div class="document-list">
                  {#each pinnedDocuments as doc}
                    <button onclick={(event) => openFromClick(event, doc.path)} onauxclick={(event) => openFromClick(event, doc.path)}><span>{doc.name}</span><small>{doc.path.replace(folderPath, '').replace(/^\//, '')}</small></button>
                  {/each}
                </div>
              {:else}<p class="workspace-card__empty">{t('workspace.empty_pinned')}</p>{/if}
            </section>
            <section class="workspace-card workspace-card--recent">
              <div class="workspace-card__heading"><span>↗</span><h3>{t('workspace.recent')}</h3></div>
              {#if recentDocuments.length}
                <div class="document-list">
                  {#each recentDocuments as doc}
                    <button onclick={(event) => openFromClick(event, doc.path)} onauxclick={(event) => openFromClick(event, doc.path)}><span>{doc.name}</span><small>{doc.path.replace(folderPath, '').replace(/^\//, '')}</small></button>
                  {/each}
                </div>
              {:else}<p class="workspace-card__empty">{t('workspace.empty_recent')}</p>{/if}
            </section>
          </div>
          {#if showFeedbackNudge}
            <aside class="feedback-nudge" aria-label={t('feedback.nudge_title')}>
              <span class="feedback-nudge__mark">◌</span>
              <div><small>{t('feedback.nudge_eyebrow')}</small><strong>{t('feedback.nudge_title')}</strong><p>{t('feedback.nudge_text')}</p></div>
              <div class="feedback-nudge__actions"><button onclick={() => sendFeedback('after-reading')}>{t('feedback.nudge_share')}</button><button onclick={dismissFeedbackNudge}>{t('feedback.nudge_later')}</button></div>
            </aside>
          {/if}
          {#if !tabsDiscovered && markdownFiles.length > 1}
            <p class="tabs-tip">{isMac ? t('tabs.tip_mac') : t('tabs.tip')}</p>
          {/if}
          <button class="workspace-change" onclick={openFolder}>{t('workspace.change_folder')}</button>
        {:else}
          <p class="welcome__eyebrow">{t('misc.reader_title')} / READING SPACE</p>
          <h2>{t('welcome.title')}</h2>
          <p class="welcome__subtitle">{t('welcome.subtitle')}</p>
          <div class="welcome__actions">
            <button class="welcome__primary" onclick={openFile}>{t('workspace.open_file')}<span>→</span></button>
            <button class="welcome__secondary" onclick={openFolder}>{t('workspace.open_folder')}</button>
          </div>
          <p class="welcome__drag-hint">{t('welcome.drag_hint')}</p>
          <button class="welcome__new" onclick={showNewWorkspace}>{t('welcome.new_prompt')} <strong>{t('workspace.new')} →</strong></button>
          <section class="onboarding" aria-label={t('onboarding.label')}>
            <p class="onboarding__label">{t('onboarding.label')}</p>
            <div class="onboarding__steps">
              <article class="onboarding__step"><span>01</span><div><h3>{t('onboarding.step_one_title')}</h3><p>{t('onboarding.step_one_text')}</p></div></article>
              <article class="onboarding__step"><span>02</span><div><h3>{t('onboarding.step_two_title')}</h3><p>{t('onboarding.step_two_text')}</p></div></article>
              <article class="onboarding__step"><span>03</span><div><h3>{t('onboarding.step_three_title')}</h3><p>{t('onboarding.step_three_text')}</p></div></article>
            </div>
          </section>
        {/if}
      </div>
    {:else}
      {#if isStandaloneFile}
        <div class:reading-context--with-echo={showDesktopRightRail} class="reading-context reading-context--standalone" style:--reader-max-width={typographyVars['--reader-max-width']} style:--reader-shell-width={typographyVars['--reader-shell-width']}>
          <span>⌁ {t('workspace.standalone')}</span>
          <span>{sourceName(filePath)}</span>
          <div class="reading-context__actions">
            <button onclick={openContainingFolder}>⌖ {t('workspace.open_parent_folder')}</button>
            {#if folderPath}<button onclick={addCurrentFileToWorkspace}>＋ {t('workspace.add_current_file')}</button>{/if}
          </div>
        </div>
      {:else if folderPath}
        <div class:reading-context--with-echo={showDesktopRightRail} class="reading-context" style:--reader-max-width={typographyVars['--reader-max-width']} style:--reader-shell-width={typographyVars['--reader-shell-width']}><button class="reading-context__home" onclick={() => openWorkspaceHome()}>⌂ {workspaceName}</button><span>/</span><span>{filePath.replace(folderPath, '').replace(/^\//, '')}</span><button onclick={() => togglePin(filePath)} class:active={pinnedFiles.includes(filePath)}>{pinnedFiles.includes(filePath) ? '✦ ' + t('workspace.unpin') : '✧ ' + t('workspace.pin')}</button></div>
      {/if}
      <div
        class:reading-shell--with-echo={showDesktopRightRail}
        class="reading-shell"
        style:--reader-font-size={typographyVars['--reader-font-size']}
        style:--reader-max-width={typographyVars['--reader-max-width']}
        style:--reader-shell-width={typographyVars['--reader-shell-width']}
        style:--reader-line-height={typographyVars['--reader-line-height']}
      >
        <div class="reading-article-column">
          {#key filePath}
            {#if showSingleReadingGuide && !showDiffBody}
              <aside class="single-reading-guide" aria-label={t('first_reading.title')}>
                <span class="single-reading-guide__mark">✓</span>
                <div><small>{t('first_reading.eyebrow')}</small><strong>{t('first_reading.title')}</strong><p>{t('first_reading.text')}</p></div>
                <div class="single-reading-guide__actions">
                  {#if !folderPath}
                    <button onclick={openContainingFolder}>{t('first_reading.open_parent')}</button>
                  {/if}
                  <button onclick={addCurrentFileToWorkspace}>{folderPath ? t('first_reading.add') : t('first_reading.choose_and_add')}</button>
                  <button onclick={dismissSingleReadingGuide}>{t('first_reading.continue')}</button>
                </div>
              </aside>
            {/if}
            {#if reviewModeEnabled && currentDiff}
              <ReadingDiffView
                diff={currentDiff}
                fileName={sourceName(filePath)}
                diffOpen={showDiffBody}
                onToggleDiff={toggleDiffView}
                onMarkRead={markDiffAsRead}
              />
            {/if}
            {#if showFrontmatter && currentFrontmatter && !showDiffBody}
              <DocumentMetaBar meta={currentFrontmatter} />
            {/if}
            <div class="md-reader__markdown-content centered" class:reading-article--diff-hidden={showDiffBody}>
              {@html markdownHtml}
            </div>
          {/key}
        </div>
        {#if !compactEchoMode && activeRightRail === 'review'}
          <ReviewPanel
            bind:this={reviewPanelRef}
            annotations={currentAnnotations}
            compact={false}
            activeAnnotationId={activeReviewAnnotationId}
            {isMac}
            {reducedMotion}
            onSelect={jumpToAnnotation}
            onUpdate={updateAnnotationComment}
            onDelete={deleteAnnotation}
            onClearAll={() => clearAnnotationsForCurrentDoc()}
            onCopyPrompt={copyReviewPrompt}
            onClose={() => reviewPanelOpen = false}
            onEditingChange={(editing) => reviewPanelEditing = editing}
          />
        {:else if !compactEchoMode && activeRightRail === 'echo'}
          <aside class="knowledge-echo" aria-label={t('echo.title')}>
            <button bind:this={echoTrigger} class="knowledge-echo__toggle" onclick={collapseEchoSidebar} aria-controls="echo-sidebar-content" aria-expanded="true">
              <span class="knowledge-echo__symbol" aria-hidden="true">◌</span>
              <strong>{compactEchoMode ? compactEchoLabel() : t('echo.title')}</strong>
              <i aria-hidden="true">{!compactEchoMode && knowledgeEchoExpanded ? '−' : '+'}</i>
            </button>
            {#if !compactEchoMode && knowledgeEchoExpanded}
              <div id="echo-sidebar-content">{@render echoPreview()}</div>
            {/if}
          </aside>
        {/if}
      </div>
    {/if}
  </div>
</div>

{#if filePath && compactEchoMode && reviewModeEnabled && reviewPanelOpen && currentAnnotations.length > 0}
  <ReviewPanel
    bind:this={reviewPanelRef}
    annotations={currentAnnotations}
    compact={true}
    activeAnnotationId={activeReviewAnnotationId}
    {isMac}
    {reducedMotion}
    onSelect={jumpToAnnotation}
    onUpdate={updateAnnotationComment}
    onDelete={deleteAnnotation}
    onClearAll={() => clearAnnotationsForCurrentDoc()}
    onCopyPrompt={copyReviewPrompt}
    onClose={() => reviewPanelOpen = false}
    onEditingChange={(editing) => reviewPanelEditing = editing}
  />
{/if}

<ReviewSelectionBar
  bind:this={selectionBarRef}
  mode={reviewModeEnabled && filePath && !showDiffBody ? selectionBarMode : 'hidden'}
  left={selectionBarPos.left}
  top={selectionBarPos.top}
  lineStart={pendingSelection.lineStart}
  lineEnd={pendingSelection.lineEnd}
  quote={pendingSelection.quote}
  quoteTruncated={pendingSelection.quoteTruncated}
  {isMac}
  {reducedMotion}
  onOpenComposer={openSelectionComposer}
  onSave={saveNewAnnotation}
  onCancel={dismissSelectionBar}
/>

{#if filePath && compactEchoMode && knowledgeEchoExpanded && (knowledgeEchoLoading || knowledgeEchoes.length)}
  <dialog id="echo-peek" class="echo-peek" use:showEchoDialog onkeydown={handleSearchDialogKeys} oncancel={(event) => { event.preventDefault(); closeEchoPeek(); }} onclick={handleEchoBackdrop} aria-labelledby="echo-peek-title" aria-describedby="echo-peek-hint">
    <header class="echo-peek__heading"><div><h2 id="echo-peek-title">{t('echo.title')}</h2><p id="echo-peek-hint">{t('echo.peek_hint')}</p></div><button class="echo-peek__close" aria-label={t('echo.close')} onclick={closeEchoPeek}><svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button></header>
    {@render echoPreview()}
    <footer class="echo-peek__footer"><button onclick={closeEchoPeek}>{t('echo.close')}<kbd>Esc</kbd></button></footer>
  </dialog>
{/if}

{#if isFileDragOver}
  <div class="file-drop-overlay" aria-live="polite">
    <div><span>↓</span><strong>{t('workspace.drop_title')}</strong><p>{folderPath ? t('workspace.drop_in_workspace') : t('workspace.drop_subtitle')}</p></div>
  </div>
{/if}

{#if filePath}
  <div class="reading-progress" style="--progress: {progressPercent(filePath)}%" aria-hidden="true"></div>
{/if}

<FindBar
  bind:this={findBarRef}
  open={findBarOpen && Boolean(filePath)}
  bind:query={findQuery}
  currentIndex={findActiveIndex}
  matchCount={findMatchCount}
  {reducedMotion}
  hasTabs={displayTabs.length > 1}
  onQueryChange={handleFindQueryChange}
  onNext={() => stepFindMatch(1)}
  onPrev={() => stepFindMatch(-1)}
  onClose={() => closeFindBar(true)}
/>

<MediaLightbox item={lightboxItem} onClose={closeLightbox} />

<TabContextMenu
  open={Boolean(tabMenu)}
  x={tabMenu?.x ?? 0}
  y={tabMenu?.y ?? 0}
  showCloseSingle={tabMenu?.showCloseSingle ?? true}
  canCloseOther={tabMenuAvailability.canCloseOther}
  canCloseLeft={tabMenuAvailability.canCloseLeft}
  canCloseRight={tabMenuAvailability.canCloseRight}
  canCloseAll={tabMenuAvailability.canCloseAll}
  canReopen={tabUndoStack.length > 0}
  {isMac}
  {reducedMotion}
  onCloseSingle={() => { const id = tabMenu?.targetId; closeTabMenu(); if (id) void closeTabById(id); }}
  onCloseOther={() => void applyBatchClose('other', tabMenu?.targetId ?? activeTabId)}
  onCloseRight={() => void applyBatchClose('right', tabMenu?.targetId ?? activeTabId)}
  onCloseLeft={() => void applyBatchClose('left', tabMenu?.targetId ?? activeTabId)}
  onReopen={() => void reopenClosedTabs()}
  onCloseAll={() => void applyBatchClose('all', tabMenu?.targetId ?? activeTabId)}
/>

{#if toastMessage}
  <div class="app-toast" role="status">
    <span>✦</span>
    <span>{toastMessage}</span>
    {#if toastAction}
      <button type="button" class="app-toast__action" onclick={toastAction.onClick}>{toastAction.label}</button>
    {/if}
  </div>
{/if}

{#if newWorkspaceOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="workspace-modal-overlay" onclick={() => !isCreatingWorkspace && (newWorkspaceOpen = false)}></div>
  <dialog class="workspace-modal" open aria-labelledby="workspace-modal-title">
    <div class="workspace-modal__mark">✦</div>
    <p>{t('misc.reader_title')} / NEW SPACE</p>
    <h2 id="workspace-modal-title">{t('workspace.new_title')}</h2>
    <label for="workspace-name">{t('workspace.new_name')}</label>
    <input id="workspace-name" bind:value={newWorkspaceName} onkeydown={(event) => event.key === 'Enter' && createWorkspace()} placeholder={t('workspace.new_placeholder')} />
    {#if newWorkspaceError}<span class="workspace-modal__error">{newWorkspaceError}</span>{/if}
    <div class="workspace-modal__actions"><button class="btn-secondary" onclick={() => newWorkspaceOpen = false} disabled={isCreatingWorkspace}>{t('workspace.cancel')}</button><button class="btn-primary" onclick={createWorkspace} disabled={isCreatingWorkspace}>{isCreatingWorkspace ? '…' : t('workspace.new_choose')}</button></div>
  </dialog>
{/if}

<button class="md-reader__btn floating-gear" class:floating-gear--hidden={drawerOpen || (compactEchoMode && reviewModeEnabled && reviewPanelOpen && currentAnnotations.length > 0)} tabindex={drawerOpen || (compactEchoMode && reviewModeEnabled && reviewPanelOpen && currentAnnotations.length > 0) ? -1 : 0} aria-hidden={drawerOpen || (compactEchoMode && reviewModeEnabled && reviewPanelOpen && currentAnnotations.length > 0)} onclick={() => { drawerOpen = !drawerOpen; if (drawerOpen && compactEchoMode) reviewPanelOpen = false; }} aria-label={t('settings.title')}>
  <span>⚙</span>
</button>

{#if globalSearchOpen}
  <dialog class="command-palette" use:showSearchDialog onkeydown={handleSearchDialogKeys} oncancel={(event) => { event.preventDefault(); closeGlobalSearch(); }} onclick={handleSearchBackdrop} aria-label={t('search.title')}>
    <div class="command-palette__input"><span aria-hidden="true">⌕</span><input bind:this={globalSearchInput} bind:value={globalSearchQuery} onkeydown={handleSearchKeys} role="combobox" aria-label={t('search.title')} aria-autocomplete="list" aria-expanded="true" aria-controls="search-results" aria-activedescendant={!isGlobalSearching && !globalSearchError && globalSearchResults.length ? `search-result-${selectedSearchIndex}` : undefined} placeholder={t('search.hint')} /><button class="command-palette__close" onclick={closeGlobalSearch} aria-label={t('search.close')}><kbd>ESC</kbd></button></div>
    <p class="visually-hidden" role="status" aria-live="polite">{isGlobalSearching ? t('search.loading') : !globalSearchError && globalSearchQuery.trim() && globalSearchResults.length === 0 ? t('search.empty') : ''}</p>
    {#if globalSearchError}
      <div class="command-palette__empty" role="alert"><p>{t('search.failed')}</p><button class="search-retry" onclick={() => { globalSearchRetry += 1; globalSearchInput?.focus(); }}>{t('reading.retry')}</button></div>
    {/if}
    <div class="command-palette__results" id="search-results" role="listbox" aria-label={t('search.title')}>
      {#if globalSearchQuery.trim() === ''}
        <p class="command-palette__empty">{t('search.open_hint')}</p>
      {:else if isGlobalSearching}
        <p class="command-palette__empty">{t('search.loading')}</p>
      {:else if !globalSearchError && globalSearchResults.length === 0}
        <p class="command-palette__empty">{t('search.empty')}</p>
      {:else}
        {#each globalSearchGroups as group, groupIndex}
          <div class="command-group" role="group" aria-labelledby={`search-group-${groupIndex}`}>
            <div class="command-group__heading" id={`search-group-${groupIndex}`}><strong>{group.file_name}</strong><small title={group.file_path}>{documentContext(group.file_path, sourcePaths)}</small></div>
            {#each group.matches as result}
              {@const index = globalSearchResults.findIndex(hit => hit.file_path === result.file_path && hit.line_number === result.line_number)}
              <button id={`search-result-${index}`} role="option" aria-selected={index === selectedSearchIndex} aria-describedby={`search-group-${groupIndex}`} tabindex="-1" class:command-result--selected={index === selectedSearchIndex} class="command-result" onclick={(event) => { openSearchResult(result, globalSearchQuery, opensInNewTab(event)); closeGlobalSearch(); }}>
                <span class="command-result__line">L{result.line_number}</span><span class="command-result__body"><span class="command-result__snippet">{@render searchExcerpt(result.snippet, globalSearchQuery)}</span></span>
              </button>
            {/each}
          </div>
        {/each}
      {/if}
    </div>
  </dialog>
{/if}

{#if drawerOpen}
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="drawer-overlay" transition:fade={{ duration: reducedMotion ? 0 : 180 }} onclick={() => drawerOpen = false}></div>
<div class="drawer" transition:fly={{ x: 36, duration: reducedMotion ? 0 : 280, easing: cubicOut }}>
  <div class="drawer__top">
    <div class="drawer__heading"><p>{t('misc.reader_title')} / PERSONAL SPACE</p><h3>{t('settings.title')}</h3></div>
    <button class="drawer__close" onclick={() => drawerOpen = false} aria-label={t('settings.close')}>×</button>
  </div>
  <div class="drawer__actions">
    <button onclick={showNewWorkspace} class="btn-primary">{t('workspace.new')}</button>
    <button onclick={openFile} class="btn-secondary">{t('settings.open_file')}</button>
    <button onclick={openFolder} class="btn-secondary">{t('settings.open_folder')}</button>
  </div>

  <div class="settings-section">
    <p class="settings-section__title">{t('settings.interface')}</p>
    <div class="setting-row">
       <label for="settings-language">{t('settings.sys_language')}</label>
       <select id="settings-language" bind:value={i18nState.locale} onchange={() => { localeChosen = true; syncStore(); }}>
         <option value="zh">中文</option>
         <option value="en">English</option>
       </select>
    </div>
    <div class="appearance-picker" role="group" aria-label={t('settings.appearance')}>
      <p>{t('settings.appearance')}</p>
      <div class="appearance-picker__options">
        {#each appearanceThemes as theme}
          <button class="theme-choice" class:theme-choice--selected={currentTheme === theme} aria-pressed={currentTheme === theme} onclick={() => { currentTheme = theme; syncStore(); }}>
            <span class="theme-choice__preview" data-theme={theme} aria-hidden="true"><i></i><span><b>Aa</b><em></em><em></em></span><strong>{currentTheme === theme ? '✓' : ''}</strong></span>
            <span>{t(`theme.${theme}`)}</span>
          </button>
        {/each}
      </div>
    </div>
  </div>

  <div class="settings-section">
    <p class="settings-section__title">{t('settings.reading')}</p>
    <div class="setting-row">
       <label for="settings-font">{t('settings.typography')}</label>
       <select id="settings-font" bind:value={appFont} onchange={syncStore}>
         <option value="auto">{t('font.auto')}</option>
         <option value="'LXGW WenKai Lite', sans-serif">{t('font.lxgw')}</option>
         <option value="-apple-system, sans-serif">{t('font.system')}</option>
         <option value="Georgia, serif">{t('font.serif')}</option>
         <option value="'Fira Code', monospace">{t('font.mono')}</option>
         <option value="custom">{t('font.custom')}</option>
       </select>
    </div>
    {#if appFont === 'custom'}
    <div class="setting-input">
       <input type="text" bind:value={customFontInput} onchange={syncStore} placeholder={t('font.custom_placeholder')} />
    </div>
    {/if}
    <div class="typography-controls">
      <div class="setting-row setting-row--top">
        <label for="settings-font-size">{t('typography.font_size')}<small>{readingTypography.fontSize}px</small></label>
        {#if !typographyIsDefault}
          <button class="text-button" onclick={resetTypography}>{t('typography.reset')}</button>
        {/if}
      </div>
      <input
        id="settings-font-size"
        class="setting-range"
        type="range"
        min={FONT_SIZE_MIN}
        max={FONT_SIZE_MAX}
        step="1"
        value={readingTypography.fontSize}
        oninput={(event) => updateTypography({ fontSize: Number((event.currentTarget as HTMLInputElement).value) })}
      />
      <div class="setting-segmented">
        <span>{t('typography.width')}</span>
        <div role="group" aria-label={t('typography.width')}>
          {#each WIDTH_PRESETS as preset}
            <button
              type="button"
              aria-pressed={readingTypography.width === preset}
              class:active={readingTypography.width === preset}
              onclick={() => updateTypography({ width: preset })}
            >{t(`typography.width_${preset}`)}</button>
          {/each}
        </div>
      </div>
      <div class="setting-segmented">
        <span>{t('typography.line_height')}</span>
        <div role="group" aria-label={t('typography.line_height')}>
          {#each LINE_HEIGHT_PRESETS as preset}
            <button
              type="button"
              aria-pressed={readingTypography.lineHeight === preset}
              class:active={readingTypography.lineHeight === preset}
              onclick={() => updateTypography({ lineHeight: preset })}
            >{t(`typography.line_${preset}`)}</button>
          {/each}
        </div>
      </div>
    </div>
    <div class="setting-editor">
      <label for="settings-external-editor">{t('external.editor_label')}</label>
      <input
        id="settings-external-editor"
        type="text"
        bind:value={externalEditor}
        onchange={syncStore}
        placeholder={t('external.editor_placeholder')}
      />
      <span class="setting-hint">{t('external.editor_hint')}</span>
    </div>
    <label class="setting-switch"><span>{t('settings.toggle_sidebar')}</span><input type="checkbox" bind:checked={showSidebar} onchange={syncStore} /><i></i></label>
    <label class="setting-switch"><span>{t('settings.show_frontmatter')}</span><input type="checkbox" bind:checked={showFrontmatter} onchange={syncStore} /><i></i></label>
    <label class="setting-switch"><span>{t('settings.review_mode')}</span><input type="checkbox" bind:checked={reviewModeEnabled} onchange={handleReviewModeToggle} /><i></i></label>
    <label class="setting-switch"><span>{t('echo.setting')}</span><input type="checkbox" bind:checked={knowledgeEchoEnabled} onchange={handleKnowledgeEchoToggle} /><i></i></label>
    {#if hiddenEchoCount > 0}
      <button class="workspace-close-button echo-reset-button" onclick={resetKnowledgeEchoes}>{t('echo.restore_hidden')}<span>{hiddenEchoCount}</span></button>
    {/if}
  </div>

  <div class="settings-section">
    <p class="settings-section__title">{t('settings.workspace')}</p>
    {#if folderPath}
      <button class="workspace-close-button" onclick={closeWorkspace}>{t('settings.close_workspace')}<span>×</span></button>
    {/if}
    <div class="setting-row setting-row--top">
       <label for="settings-depth">{t('settings.scan_depth')}<small>{maxDepth} {t('settings.layers')}</small></label>
       {#if folderPath}
         <button class="text-button" onclick={refreshFolder}>{t('settings.refresh')}</button>
       {/if}
    </div>
    <input id="settings-depth" class="setting-range" type="range" bind:value={maxDepth} min="1" max="5" onchange={refreshFolder} />
    <span class="setting-hint">{t('settings.depth_hint')}</span>
  </div>

  <div class="settings-footer">
    <span>{t('settings.software')}</span>
    <div><button onclick={sendFeedback} class="text-button">{t('settings.feedback')}</button><button onclick={() => checkUpdate(true)} class="text-button" disabled={isCheckingUpdate}>{isCheckingUpdate ? t('update.checking') : t('update.check_btn')}</button></div>
  </div>
</div>
{/if}

<style>
  .reading-toolbar { position: sticky; top: 0; z-index: 30; display: flex; align-items: center; gap: 4px; min-height: 52px; padding: 8px 22px; border-bottom: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent); background: color-mix(in srgb, var(--color-bg) 94%, transparent); backdrop-filter: blur(16px); }
  .reading-toolbar button { display: inline-flex; align-items: center; justify-content: center; min-width: 34px; min-height: 34px; padding: 5px 8px; border: 0; border-radius: 9px; color: var(--color-text-secondary); background: transparent; font: 18px var(--font-family-body); cursor: pointer; transition: background .18s ease, color .18s ease; }
  .reading-toolbar button:hover:not(:disabled) { background: var(--color-primary-alpha-10); color: var(--color-primary); }
  .reading-toolbar button:disabled { opacity: .3; cursor: default; }
  .reading-toolbar__divider { width: 1px; height: 16px; margin: 0 5px; background: var(--color-border); }
  .reading-toolbar .reading-toolbar__return { margin-left: 8px; min-width: 0; font-size: 12px; color: var(--color-primary); }
  .reading-toolbar .reading-toolbar__search { margin-left: auto; gap: 10px; font-size: 12px; }
  .reading-toolbar__search kbd { color: var(--color-text-gray); font-size: 10px; }
  .export-menu, .external-menu { position: relative; margin-left: 4px; }
  .reading-toolbar .export-menu__trigger, .reading-toolbar .external-menu__trigger { gap: 6px; font-size: 12px; }
  .export-menu__list { position: absolute; top: calc(100% + 6px); right: 0; z-index: 40; display: grid; width: 268px; padding: 6px; border: 1px solid var(--color-border); border-radius: 12px; background: var(--color-bg); box-shadow: 0 14px 36px color-mix(in srgb, var(--color-text-primary) 14%, transparent); }
  .reading-toolbar .export-menu__list button { display: grid; grid-template-columns: 1fr auto; justify-content: stretch; justify-items: start; gap: 2px 10px; padding: 9px 10px; border-radius: 8px; color: var(--color-text-primary); text-align: left; }
  .export-menu__list strong { font-size: 13px; font-weight: 600; }
  .export-menu__list small { grid-column: 1; color: var(--color-text-gray); font-size: 11px; line-height: 1.4; }
  .export-menu__list kbd { grid-column: 2; grid-row: 1; color: var(--color-text-gray); font-size: 10px; }
  .export-menu__divider { height: 1px; margin: 4px 6px; background: var(--color-border); }
  @media (max-width: 700px) { .reading-toolbar .export-menu__trigger span, .reading-toolbar .external-menu__trigger span { display: none; } }
  .reading-toolbar .reading-toolbar__echo { gap: 7px; margin-left: 8px; color: var(--color-primary); font-size: 12px; }
  .reading-toolbar__echo small { display: grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 6px; background: var(--color-primary-alpha-10); font-size: 11px; font-variant-numeric: tabular-nums; }
  .command-result--selected { background: var(--color-primary-alpha-10) !important; box-shadow: inset 2px 0 var(--color-primary); }
  @media (max-width: 700px) { .reading-toolbar__search kbd { display: none; } .reading-toolbar { flex-wrap: wrap; } }
  .reading-toolbar + .welcome { min-height: calc(100vh - 52px); }
  .tab-strip { position: sticky; top: 0; z-index: 31; display: flex; align-items: stretch; gap: 4px; height: 38px; padding: 0 8px 0 12px; border-bottom: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent); background: color-mix(in srgb, var(--color-side-bg) 70%, var(--color-bg)); }
  .tab-strip__list { display: flex; flex: 1; min-width: 0; align-items: flex-end; gap: 2px; padding-top: 6px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
  .tab-strip__list::-webkit-scrollbar { display: none; }
  .tab-strip__tab { position: relative; display: flex; flex: 0 1 200px; align-items: center; min-width: 104px; height: 32px; margin-bottom: -1px; border: 1px solid transparent; border-bottom: 0; border-radius: 9px 9px 0 0; color: var(--color-text-gray); transition: background .15s ease, color .15s ease; }
  .tab-strip__tab:hover { color: var(--color-text-secondary); background: color-mix(in srgb, var(--color-bg) 55%, transparent); }
  .tab-strip__tab--active, .tab-strip__tab--active:hover { color: var(--color-text-primary); border-color: color-mix(in srgb, var(--color-border) 75%, transparent); background: var(--color-bg); }
  .tab-strip__tab > button[role='tab'] { flex: 1; min-width: 0; height: 100%; padding: 0 4px 0 12px; border: 0; color: inherit; background: transparent; font: 500 12px var(--font-family-body); text-align: left; cursor: pointer; }
  .tab-strip__tab--active > button[role='tab'] { font-weight: 650; }
  .tab-strip__tab > button[role='tab'] span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tab-strip__close { flex: none; width: 22px; height: 22px; margin-right: 6px; padding: 0; border: 0; border-radius: 6px; color: inherit; background: transparent; font-size: 15px; line-height: 1; cursor: pointer; opacity: 0; }
  .tab-strip__tab:hover .tab-strip__close, .tab-strip__tab--active .tab-strip__close, .tab-strip__close:focus-visible { opacity: .7; }
  .tab-strip__close:hover { background: var(--color-primary-alpha-10); opacity: 1; }
  .tab-strip__new, .tab-strip__more { display: grid; place-items: center; flex: none; align-self: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 8px; color: var(--color-text-gray); background: transparent; cursor: pointer; transition: background .15s ease, color .15s ease; }
  .tab-strip__new { margin-left: 4px; }
  .tab-strip__new:hover, .tab-strip__more:hover, .tab-strip__more--open { color: var(--color-primary); background: var(--color-primary-alpha-10); }
  .tab-strip__more { margin-left: 2px; border-left: 1px solid color-mix(in srgb, var(--color-border) 55%, transparent); border-radius: 8px; }
  .reading-toolbar.reading-toolbar--under-tabs { top: 38px; }
  .tabs-tip { margin: 22px 0 0; color: var(--color-text-gray); font-size: 12px; }
  :global(.md-reader__markdown-content :is(h1, h2, h3, h4, h5, h6)) { scroll-margin-top: var(--reader-chrome-height, 72px); }
  /* Shared rhythm for controls, panels and feedback. */
  :global(:root) { --motion-ease: cubic-bezier(.2, .8, .2, 1); }
  :global(button:focus-visible), :global(summary:focus-visible), :global(select:focus-visible) { outline: 2px solid var(--color-primary); outline-offset: 3px; }
  :global(button) { -webkit-tap-highlight-color: transparent; }
  .appearance-picker { padding-top: 12px; }
  .appearance-picker > p { margin: 0 0 10px; color: var(--color-text-secondary); font-size: 12px; }
  .appearance-picker__options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 9px; }
  .theme-choice { display: grid; gap: 7px; padding: 0; border: 0; color: var(--color-text-gray); background: transparent; font: 11px var(--font-family-body); cursor: pointer; text-align: left; }
  .theme-choice--selected { color: var(--color-primary); font-weight: 650; }
  .theme-choice__preview { position: relative; display: flex; width: 100%; height: 57px; overflow: hidden; border: 1px solid #dfe3e9; border-radius: 9px; color: #445063; background: #fff; transition: box-shadow .2s var(--motion-ease), transform .2s var(--motion-ease); }
  .theme-choice__preview > i { width: 22%; flex: none; border-right: 1px solid currentColor; opacity: .18; background: currentColor; }
  .theme-choice__preview > span { display: grid; align-content: center; gap: 4px; width: 62%; padding: 8px; }
  .theme-choice__preview b { font: 600 16px Georgia, serif; }
  .theme-choice__preview em { height: 2px; border-radius: 2px; background: currentColor; opacity: .3; }
  .theme-choice__preview em:last-child { width: 65%; }
  .theme-choice__preview strong { position: absolute; right: 5px; bottom: 4px; font-size: 11px; }
  .theme-choice__preview[data-theme='light'] { color: #326657; border-color: #dedfd7; background: #faf9f6; }
  .theme-choice__preview[data-theme='dark'] { color: #a3c8b5; border-color: #343d35; background: #1c231f; }
  .theme-choice__preview[data-theme='newsprint'] { color: #776048; border-color: #d7cdbb; background: #f2eddf; }
  .theme-choice__preview[data-theme='terminal'] { color: #88c0d0; border-color: #434c5e; background: #2e3440; }
  .theme-choice__preview[data-theme='glass'] { color: #10b981; border-color: #374151; background: linear-gradient(135deg, #0f172a, #23342f); }
  .theme-choice--selected .theme-choice__preview { box-shadow: 0 0 0 2px var(--color-bg), 0 0 0 4px var(--color-primary); }
  .theme-choice:hover .theme-choice__preview { transform: translateY(-2px); }
  .drawer {
    position: fixed;
    top: 0;
    right: 0;
    width: min(360px, 100vw);
    height: 100vh;
    box-shadow: -18px 0 50px color-mix(in srgb, var(--color-text-primary) 14%, transparent);
    z-index: 90;
    padding: 30px 24px 22px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    overflow-y: auto;
    background: color-mix(in srgb, var(--color-side-bg) 92%, transparent);
    border-left: 1px solid var(--color-side-border);
    backdrop-filter: blur(28px) saturate(140%);
    -webkit-backdrop-filter: blur(28px) saturate(140%);
  }
  .drawer__heading p, .welcome__eyebrow {
    margin: 0 0 8px;
    color: var(--color-primary);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: .16em;
  }
  .drawer__heading h3 { margin: 0; color: var(--color-text-primary); font-size: 25px; letter-spacing: -.04em; }
  .drawer__top { display: flex; align-items: flex-start; justify-content: space-between; }
  .drawer__close { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 1px solid var(--color-border); border-radius: 10px; color: var(--color-text-secondary); background: color-mix(in srgb, var(--color-bg) 72%, transparent); cursor: pointer; font-size: 24px; line-height: 1; transition: color .18s ease, background .18s ease; }
  .drawer__close:hover { color: var(--color-primary); background: var(--color-primary-alpha-10); }
  .drawer__actions { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
  .drawer__actions .btn-primary:first-child { grid-column: span 2; }
  .settings-section { display: grid; gap: 2px; padding: 14px; border: 1px solid var(--color-side-border); border-radius: 14px; background: color-mix(in srgb, var(--color-bg) 48%, transparent); }
  .settings-section__title { margin: 0 0 6px; color: var(--color-text-gray); font-size: 10px; font-weight: 750; letter-spacing: .12em; text-transform: uppercase; }
  .setting-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; min-height: 39px; }
  .setting-row label { display: flex; flex-direction: column; gap: 2px; color: var(--color-text-secondary); font-size: 12px; }
  .setting-row label small { color: var(--color-primary); font-size: 10px; font-weight: 700; }
  .setting-row--top { align-items: flex-start; }
  .drawer select, .drawer input[type='text'] {
    max-width: 165px;
    min-height: 30px;
    padding: 4px 26px 4px 9px !important;
    border: 1px solid var(--color-border) !important;
    border-radius: 8px !important;
    color: var(--color-text-primary);
    background: var(--color-bg) !important;
  }
  .setting-input { margin-top: 6px; }
  .setting-input input { width: 100%; max-width: none !important; }
  .typography-controls { display: grid; gap: 8px; margin: 8px 0 6px; padding-top: 8px; border-top: 1px solid color-mix(in srgb, var(--color-border) 60%, transparent); }
  .setting-segmented { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 32px; }
  .setting-segmented > span { color: var(--color-text-secondary); font-size: 12px; }
  .setting-segmented > div { display: inline-flex; padding: 3px; border: 1px solid var(--color-border); border-radius: 9px; background: var(--color-bg); gap: 2px; }
  .setting-segmented button { padding: 4px 9px; border: 0; border-radius: 6px; color: var(--color-text-gray); background: transparent; font: 500 11px var(--font-family-body); cursor: pointer; transition: background 0.15s ease, color 0.15s ease; }
  .setting-segmented button.active { color: var(--color-primary); background: var(--color-primary-alpha-10); font-weight: 650; }
  .setting-editor { display: grid; gap: 6px; margin: 6px 0 4px; padding-top: 8px; border-top: 1px solid color-mix(in srgb, var(--color-border) 60%, transparent); }
  .setting-editor label { color: var(--color-text-secondary); font-size: 12px; }
  .setting-editor input { width: 100%; max-width: none !important; }
  .setting-range { width: 100%; margin: 7px 0 2px; accent-color: var(--color-primary); cursor: pointer; }
  .setting-hint { color: var(--color-text-gray); font-size: 10px; line-height: 1.5; }
  .workspace-close-button { display: flex; align-items: center; justify-content: space-between; width: 100%; margin: 2px 0 6px; padding: 8px 9px; border: 1px solid transparent; border-radius: 8px; color: var(--color-text-secondary); background: transparent; cursor: pointer; font-size: 11px; text-align: left; transition: color .18s ease, background .18s ease; }
  .workspace-close-button span { font-size: 16px; line-height: .8; }
  .workspace-close-button:hover { color: var(--color-danger); background: var(--color-danger-alpha-10); }
  .setting-switch { display: flex; align-items: center; justify-content: space-between; min-height: 39px; color: var(--color-text-secondary); font-size: 12px; cursor: pointer; }
  .setting-switch input { position: absolute; opacity: 0; pointer-events: none; }
  .setting-switch i { position: relative; width: 34px; height: 20px; border-radius: 999px; background: var(--color-disabled); transition: background .2s ease; }
  .setting-switch i::after { position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--color-white); content: ''; box-shadow: 0 1px 3px color-mix(in srgb, var(--color-text-primary) 18%, transparent); transition: transform .2s ease; }
  .setting-switch input:checked + i { background: var(--color-primary); }
  .setting-switch input:checked + i::after { transform: translateX(14px); }
  .settings-footer { display: flex; align-items: center; justify-content: space-between; margin-top: auto; padding: 8px 3px 0; color: var(--color-text-gray); font-size: 10px; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; }
  .settings-footer > div { display: flex; align-items: center; gap: 11px; }
  .settings-footer .text-button { letter-spacing: normal; text-transform: none; }
  .btn-primary, .btn-secondary {
    min-height: 42px;
    border-radius: 10px;
    cursor: pointer;
    font-weight: 600;
    font-size: 12px;
    transition: transform .18s ease, box-shadow .18s ease, background .18s ease;
  }
  .btn-primary { border: 1px solid var(--color-primary); background: var(--color-primary); color: var(--color-on-primary); }
  .btn-secondary { border: 1px solid var(--color-border); background: var(--color-bg); color: var(--color-text-primary); }
  .btn-primary:hover, .btn-secondary:hover { transform: translateY(-1px); box-shadow: 0 8px 18px color-mix(in srgb, var(--color-primary) 16%, transparent); }
  .text-button { border: 0; background: transparent; color: var(--color-primary); cursor: pointer; font: inherit; font-size: 12px; padding: 0; }
  .drawer-overlay { position: fixed; inset: 0; z-index: 80; background: color-mix(in srgb, var(--color-text-primary) 4%, transparent); backdrop-filter: blur(2px); }
  
  .sidebar-resizer {
    position: absolute;
    top: 0;
    right: 0;
    width: 6px;
    height: 100%;
    cursor: col-resize;
    z-index: 10;
    transition: background 0.2s;
  }
  .sidebar-resizer:hover, .sidebar-resizer:active {
    background: color-mix(in srgb, var(--color-primary) 30%, transparent);
  }
  
  .floating-gear { position: fixed; right: 28px; bottom: 28px; z-index: 100; display: grid; place-items: center; width: 46px; height: 46px; border: 1px solid var(--color-border); border-radius: 14px; background: var(--color-side-bg); color: var(--color-text-primary); box-shadow: 0 12px 28px color-mix(in srgb, var(--color-text-primary) 12%, transparent); }
  .floating-gear span { font-size: 20px; transition: transform .35s ease; }
  .floating-gear:hover span { transform: rotate(55deg); }
  .workspace-modal-overlay { position: fixed; inset: 0; z-index: 130; background: color-mix(in srgb, var(--color-text-primary) 17%, transparent); backdrop-filter: blur(7px); }
  .workspace-modal { position: fixed; top: 50%; left: 50%; z-index: 131; display: flex; flex-direction: column; width: min(410px, calc(100vw - 32px)); padding: 28px; border: 1px solid var(--color-border); border-radius: 20px; color: var(--color-text-primary); background: color-mix(in srgb, var(--color-side-bg) 95%, transparent); box-shadow: 0 24px 70px color-mix(in srgb, var(--color-text-primary) 25%, transparent); transform: translate(-50%, -50%); animation: modalIn .24s cubic-bezier(.2,.8,.2,1); backdrop-filter: blur(30px) saturate(150%); }
  .workspace-modal__mark { display: grid; place-items: center; width: 38px; height: 38px; margin-bottom: 18px; border-radius: 12px; color: var(--color-primary); background: var(--color-primary-alpha-10); font-size: 18px; }
  .workspace-modal > p { margin: 0 0 7px; color: var(--color-primary); font-size: 10px; font-weight: 750; letter-spacing: .14em; }
  .workspace-modal h2 { margin: 0 0 24px; font-size: 25px; letter-spacing: -.04em; }
  .workspace-modal label { margin-bottom: 7px; color: var(--color-text-secondary); font-size: 12px; font-weight: 650; }
  .workspace-modal input { min-height: 42px; padding: 0 11px; border: 1px solid var(--color-border); border-radius: 10px; outline: 0; color: var(--color-text-primary); background: var(--color-bg); font: 13px var(--font-family-body); }
  .workspace-modal input:focus { border-color: var(--color-primary); box-shadow: 0 0 0 3px var(--color-primary-alpha-10); }
  .workspace-modal__error { margin-top: 8px; color: var(--color-danger); font-size: 11px; }
  .workspace-modal__actions { display: grid; grid-template-columns: .75fr 1.25fr; gap: 9px; margin-top: 22px; }
  @keyframes modalIn { from { opacity: 0; transform: translate(-50%, calc(-50% + 9px)) scale(.97); } to { opacity: 1; transform: translate(-50%, -50%) scale(1); } }
  .command-palette { position: fixed; top: min(18vh, 160px); left: 50%; z-index: 121; width: min(620px, calc(100vw - 32px)); max-height: calc(100vh - min(18vh, 160px) - 24px); margin: 0; padding: 0; overflow: hidden; color: var(--color-text-primary); border: 1px solid var(--color-border); border-radius: 18px; background: var(--color-side-bg); box-shadow: 0 24px 70px color-mix(in srgb, var(--color-text-primary) 25%, transparent); transform: translateX(-50%); animation: paletteIn .2s cubic-bezier(.2,.8,.2,1); }
  .command-palette::backdrop { background: color-mix(in srgb, var(--color-text-primary) 16%, transparent); backdrop-filter: blur(7px); }
  .command-palette__input:focus-within { box-shadow: inset 0 -2px var(--color-primary); }
  .command-palette__close { flex: none; padding: 4px; border: 0; border-radius: 6px; background: transparent; cursor: pointer; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
  .search-retry { padding: 7px 12px; border: 1px solid var(--color-border); border-radius: 8px; color: var(--color-primary); background: var(--color-primary-alpha-10); cursor: pointer; font: inherit; }
  .reading-error { position: fixed; top: 68px; right: 24px; z-index: 110; display: flex; align-items: center; gap: 18px; width: min(580px, calc(100vw - 48px)); padding: 18px; border: 1px solid var(--color-border); border-radius: 14px; color: var(--color-text-primary); background: var(--color-side-bg); box-shadow: 0 12px 32px color-mix(in srgb, var(--color-text-primary) 12%, transparent); }
  .reading-error > div:first-child { min-width: 0; flex: 1; }
  .reading-error strong { display: block; font-size: 14px; }
  .reading-error__path { display: block; margin-top: 4px; overflow-wrap: anywhere; font-size: 12px; color: var(--color-text-secondary); }
  .reading-error p { margin: 6px 0 0; font-size: 12px; color: var(--color-text-secondary); line-height: 1.6; }
  .reading-error__actions { display: grid; gap: 8px; }
  .reading-error__actions button { padding: 7px 10px; border: 0; border-radius: 8px; color: var(--color-primary); background: var(--color-primary-alpha-10); white-space: nowrap; cursor: pointer; font: 600 12px var(--font-family-body); }
  .reading-error__actions button:last-child { color: var(--color-text-secondary); background: transparent; }
  .reading-error__actions button:disabled { opacity: .6; cursor: wait; }
  .command-palette__input { display: flex; align-items: center; gap: 12px; padding: 15px 16px; border-bottom: 1px solid var(--color-border); color: var(--color-primary); }
  .command-palette__input > span { font-size: 25px; line-height: 1; }
  .command-palette__input input { width: 100%; min-width: 0; border: 0; outline: 0; color: var(--color-text-primary); background: transparent; font: 500 15px var(--font-family-body); }
  .command-palette__input input::placeholder { color: var(--color-text-gray); }
  .command-palette__input kbd { padding: 3px 6px; border: 1px solid var(--color-border); border-radius: 5px; color: var(--color-text-gray); background: var(--color-bg); font-size: 9px; }
  .command-palette__results { max-height: min(48vh, 420px); overflow-y: auto; padding: 7px; }
  .command-palette__empty { margin: 0; padding: 24px 13px; color: var(--color-text-gray); font-size: 12px; text-align: center; }
  .command-result { display: flex; align-items: flex-start; width: 100%; gap: 10px; padding: 10px; border: 0; border-radius: 10px; color: var(--color-text-primary); background: transparent; cursor: pointer; text-align: left; transition: background .15s ease; }
  .command-result:hover { background: var(--color-primary-alpha-10); }
  .command-result__body { display: grid; min-width: 0; gap: 3px; }
  .command-result__snippet { display: -webkit-box; overflow: hidden; color: var(--color-text-secondary); font-size: 13px; line-height: 1.65; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
  .command-group + .command-group { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--color-border); }
  .command-group__heading { display: grid; gap: 4px; padding: 9px 13px 5px; }
  .command-group__heading strong { color: var(--color-text-primary); font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
  .command-group__heading small { overflow: hidden; color: var(--color-text-gray); text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
  .result-highlight { padding: 0 1px; border-radius: 2px; color: inherit; background: var(--color-mark); font-weight: 650; }
  .command-result__line { flex: none; width: 28px; padding-top: 3px; color: var(--color-text-gray); font-size: 10px; font-variant-numeric: tabular-nums; }
  .command-result__body { flex: 1; }
  @keyframes paletteIn { from { opacity: 0; transform: translate(-50%, -8px) scale(.98); } to { opacity: 1; transform: translate(-50%, 0) scale(1); } }
  
  /* Sidebar Tabs */
  .sidebar-tabs {
    display: flex;
    margin: 0 14px;
    padding: 5px;
    border: 1px solid var(--color-side-border);
    border-radius: 12px;
    background: color-mix(in srgb, var(--color-bg) 60%, transparent);
  }
  .sidebar-tabs button {
    flex: 1;
    background: transparent;
    border: none;
    padding: 8px 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--color-text-gray);
    cursor: pointer;
    border-radius: 8px;
    transition: all .2s;
  }
  .sidebar-tabs button.active {
    color: var(--color-primary);
    background: var(--color-primary-alpha-10);
  }
  .sidebar-tabs button:hover {
    color: var(--color-text-primary);
    background: color-mix(in srgb, var(--color-primary-alpha-10) 45%, transparent);
  }
  
  /* Sidebar Content lists */
  .search-input {
    width: 100%;
    padding: 6px 12px;
    border: 1px solid var(--color-border);
    border-radius: 10px;
    outline: none;
    font-size: 12px;
    color: var(--color-text-primary);
    background: color-mix(in srgb, var(--color-bg) 72%, transparent);
  }
  .search-input:focus { border-color: var(--color-primary); box-shadow: 0 0 0 3px var(--color-primary-alpha-10); }
  .sidebar-search { padding: 18px 16px 12px; }

  .sidebar-content {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
  }
  .file-item {
    margin: 2px 8px;
    padding: 0;
    cursor: pointer;
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 0;
    border-left: 2px solid transparent;
    border-radius: 8px;
    color: var(--color-text-secondary);
    transition: background 0.15s, color 0.15s;
  }
  .file-item:hover {
    background: var(--color-primary-alpha-10);
  }
  .file-item.active-file {
    background: var(--color-primary-alpha-10);
    border-left-color: var(--color-primary);
    color: var(--color-primary);
    font-weight: 500;
  }
  .file-open { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; min-height: 36px; padding: 9px 10px; border: 0; border-radius: 7px; color: inherit; background: transparent; font: inherit; text-align: left; cursor: pointer; }
  .file-icon { font-size: 12px; }
  .file-icon--document { position: relative; width: 13px; height: 15px; flex: none; border: 1px solid currentColor; border-radius: 3px; color: var(--color-text-gray); opacity: .8; }
  .file-icon--document::after { position: absolute; right: 2px; bottom: 3px; left: 2px; height: 1px; background: currentColor; content: ''; box-shadow: 0 -3px 0 currentColor; }
  .file-icon--folder { position: relative; width: 14px; height: 10px; flex: none; margin-top: 1px; border: 1px solid currentColor; border-radius: 2px 3px 3px 3px; color: var(--color-primary); opacity: .8; }
  .file-icon--folder::before { position: absolute; top: -4px; left: 1px; width: 6px; height: 3px; border-radius: 2px 2px 0 0; background: currentColor; content: ''; }
  .file-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }
  .pin-button { display: grid; place-items: center; flex: none; width: 26px; height: 26px; padding: 0; margin-right: 6px; border: 0; border-radius: 6px; color: var(--color-text-gray); background: transparent; cursor: pointer; opacity: 0; }
  .file-item:hover .pin-button, .file-item:focus-within .pin-button, .pin-button.visible { opacity: 1; }
  .pin-button:hover, .pin-button.visible { color: var(--color-primary); background: var(--color-primary-alpha-10); }
  .folder-item { display: flex; align-items: center; width: 100%; gap: 6px; min-height: 36px; padding-top: 10px; padding-bottom: 5px; padding-right: 12px; border: 0; color: var(--color-primary); background: transparent; font: 700 12px var(--font-family-body); text-align: left; cursor: pointer; user-select: none; }
  .folder-item:hover { background: var(--color-primary-alpha-10); }
  .folder-arrow { width: 10px; color: var(--color-text-gray); font-size: 16px; line-height: 1; }
  .sidebar-empty { padding: 18px 22px; color: var(--color-text-gray); font-size: 12px; }
  .search-item { display: block; width: 100%; padding: 12px 16px; border: 0; border-bottom: 1px solid var(--color-side-border); color: inherit; background: transparent; text-align: left; cursor: pointer; transition: background .15s ease; }
  .search-item:hover { background: var(--color-primary-alpha-10); }
  .search-group + .search-group { border-top: 1px solid var(--color-border); }
  .search-group__heading { display: grid; gap: 4px; padding: 12px 16px 4px; }
  .search-group__heading strong { color: var(--color-text-primary); font-size: 12px; overflow-wrap: anywhere; }
  .search-group__heading small { overflow: hidden; color: var(--color-text-gray); text-overflow: ellipsis; white-space: nowrap; font-size: 10px; }
  .search-item__line { color: var(--color-text-gray); font-size: 10px; font-weight: 500; }
  .search-item__snippet { display: block; margin-top: 4px; color: var(--color-text-secondary); font: 12px/1.65 var(--font-family-body); overflow-wrap: anywhere; }
  .welcome { position: relative; isolation: isolate; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 32px; overflow: hidden; text-align: center; color: var(--color-text-primary); }
  .welcome__orb { position: absolute; z-index: -1; border-radius: 999px; filter: blur(4px); opacity: .8; }
  .welcome__orb--one { width: 360px; height: 360px; top: 9%; left: 11%; background: var(--color-primary-alpha-10); }
  .welcome__orb--two { width: 270px; height: 270px; right: 10%; bottom: 12%; background: var(--color-important-alpha-10); }
  .welcome__mark { display: grid; place-items: center; width: 72px; height: 72px; margin-bottom: 25px; border: 1px solid color-mix(in srgb, var(--color-primary) 35%, var(--color-border)); border-radius: 23px; color: var(--color-primary); background: color-mix(in srgb, var(--color-primary-alpha-10) 70%, var(--color-bg)); box-shadow: 0 18px 40px color-mix(in srgb, var(--color-primary) 13%, transparent); transform: rotate(-8deg); }
  .welcome__mark span { font-size: 31px; transform: rotate(8deg); }
  .welcome h2 { max-width: 680px; margin: 0; color: var(--color-text-primary); font-size: clamp(30px, 5vw, 54px); font-weight: 650; letter-spacing: -.06em; line-height: 1.06; text-wrap: balance; }
  .welcome__subtitle { max-width: 450px; margin: 16px 0 27px; color: var(--color-text-secondary); font-size: 14px; }
  .welcome__actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; }
  .welcome__primary, .welcome__secondary { min-height: 43px; padding: 11px 17px; border-radius: 11px; cursor: pointer; font-size: 13px; font-weight: 650; transition: transform .18s ease, box-shadow .18s ease, background .18s ease; }
  .welcome__primary { display: flex; align-items: center; gap: 22px; border: 1px solid var(--color-primary); color: var(--color-white); background: var(--color-primary); box-shadow: 0 10px 20px color-mix(in srgb, var(--color-primary) 22%, transparent); }
  .welcome__primary span { font-size: 16px; font-weight: 400; transition: transform .18s ease; }
  .welcome__primary:hover span { transform: translateX(3px); }
  .welcome__secondary { border: 1px solid var(--color-border); color: var(--color-text-primary); background: color-mix(in srgb, var(--color-bg) 80%, transparent); }
  .welcome__primary:hover, .welcome__secondary:hover { transform: translateY(-2px); }
  .welcome__drag-hint { margin: 13px 0 0; color: var(--color-text-gray); font-size: 10px; }
  .welcome__new { margin-top: 17px; padding: 4px 7px; border: 0; color: var(--color-text-gray); background: transparent; cursor: pointer; font: 11px var(--font-family-body); }
  .welcome__new strong { margin-left: 3px; color: var(--color-primary); font-weight: 680; }
  .welcome__new:hover strong { text-decoration: underline; text-underline-offset: 3px; }
  .onboarding { width: min(820px, 100%); margin-top: 48px; text-align: left; }
  .onboarding__label { margin: 0 0 11px; color: var(--color-text-gray); font-size: 10px; font-weight: 750; letter-spacing: .14em; }
  .onboarding__steps { display: grid; grid-template-columns: repeat(3, 1fr); border: 1px solid var(--color-border); border-radius: 16px; background: color-mix(in srgb, var(--color-bg) 54%, transparent); box-shadow: 0 18px 45px color-mix(in srgb, var(--color-text-primary) 5%, transparent); overflow: hidden; }
  .onboarding__step { display: grid; grid-template-columns: auto 1fr; gap: 10px; min-height: 122px; padding: 18px; }
  .onboarding__step + .onboarding__step { border-left: 1px solid var(--color-border); }
  .onboarding__step > span { color: var(--color-primary); font-size: 10px; font-weight: 750; letter-spacing: .08em; }
  .onboarding__step h3 { margin: 0 0 6px; color: var(--color-text-primary); font-size: 12px; line-height: 1.35; }
  .onboarding__step p { margin: 0; color: var(--color-text-gray); font-size: 11px; line-height: 1.55; }
  .workspace-home { justify-content: flex-start; align-items: flex-start; padding: clamp(56px, 10vh, 112px) clamp(28px, 7vw, 90px); text-align: left; }
  .workspace-home .welcome__mark { width: 56px; height: 56px; margin-bottom: 19px; border-radius: 18px; }
  .workspace-home .welcome__mark span { font-size: 24px; }
  .workspace-home .welcome__subtitle { max-width: 100%; margin: 8px 0 20px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .workspace-resume { display: flex; align-items: center; justify-content: space-between; gap: 24px; width: min(920px, 100%); margin: 0 0 20px; padding: 16px 20px; border: 1px solid color-mix(in srgb, var(--color-primary) 30%, var(--color-border)); border-radius: 12px; color: var(--color-text-primary); background: var(--color-primary-alpha-10); cursor: pointer; text-align: left; font-family: var(--font-family-body); transition: background .18s ease; }
  .workspace-resume:hover { background: color-mix(in srgb, var(--color-primary) 13%, var(--color-bg)); }
  .workspace-resume__body { display: grid; gap: 5px; min-width: 0; }
  .workspace-resume__action { color: var(--color-primary); font-size: 12px; font-weight: 650; }
  .workspace-resume strong { overflow: hidden; color: var(--color-text-primary); text-overflow: ellipsis; white-space: nowrap; font-size: 17px; font-weight: 650; }
  .workspace-resume small { color: var(--color-text-secondary); font-size: 11px; }
  .workspace-resume svg { flex: none; color: var(--color-primary); }
  .workspace-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: min(800px, 100%); gap: 14px; }
  .workspace-card { min-height: 190px; padding: 20px; border: 1px solid var(--color-border); border-radius: 16px; background: color-mix(in srgb, var(--color-bg) 82%, transparent); box-shadow: 0 16px 38px color-mix(in srgb, var(--color-text-primary) 5%, transparent); }
  .workspace-card--pinned { border-color: color-mix(in srgb, var(--color-primary) 35%, var(--color-border)); }
  .rediscovery-reset { margin-top: 12px; padding: 0; border: 0; color: var(--color-text-gray); background: transparent; cursor: pointer; font-size: 9px; }
  .rediscovery-reset:hover { color: var(--color-primary); }
  .workspace-card--daily-echo { position: relative; grid-column: span 2; min-height: 0; padding: clamp(24px, 4vw, 38px); overflow: hidden; border-color: color-mix(in srgb, var(--color-primary) 44%, var(--color-border)); background: linear-gradient(135deg, color-mix(in srgb, var(--color-bg) 92%, transparent), color-mix(in srgb, var(--color-primary-alpha-10) 72%, var(--color-bg))); }
  .workspace-card--daily-echo::before { position: absolute; top: -118px; right: -70px; width: 290px; height: 290px; border: 1px solid color-mix(in srgb, var(--color-primary) 12%, transparent); border-radius: 50%; content: ''; box-shadow: 0 0 0 42px color-mix(in srgb, var(--color-primary) 3%, transparent), 0 0 0 84px color-mix(in srgb, var(--color-important) 2%, transparent); pointer-events: none; }
  .daily-echo__heading { position: relative; z-index: 1; display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
  .daily-echo__heading > div { display: grid; gap: 4px; }
  .daily-echo__heading h3 { margin: 0; color: var(--color-text-primary); font-size: clamp(20px, 2.8vw, 28px); font-weight: 680; letter-spacing: -.035em; }
  .daily-echo__date { color: var(--color-primary); font-size: 8px; font-weight: 800; letter-spacing: .16em; text-transform: uppercase; }
  .daily-echo__local { display: flex; align-items: center; gap: 5px; padding: 5px 8px; border: 1px solid color-mix(in srgb, var(--color-primary) 18%, var(--color-border)); border-radius: 999px; color: var(--color-text-gray); background: color-mix(in srgb, var(--color-bg) 64%, transparent); font-size: 8px; font-weight: 720; letter-spacing: .08em; }
  .daily-echo__local i { color: var(--color-success); font-size: 5px; font-style: normal; box-shadow: 0 0 7px color-mix(in srgb, var(--color-success) 60%, transparent); }
  .daily-echo { position: relative; z-index: 1; display: grid; grid-template-columns: minmax(0, 1fr) 164px; gap: clamp(24px, 5vw, 52px); margin-top: 26px; }
  .daily-echo__content { min-width: 0; }
  .daily-echo__reason { margin: 0 0 10px; color: var(--color-primary); font-size: 9px; font-weight: 760; letter-spacing: .04em; }
  .daily-echo__document { display: grid; width: 100%; gap: 13px; padding: 0; border: 0; color: inherit; background: transparent; cursor: pointer; text-align: left; }
  .daily-echo__document strong { overflow: hidden; color: var(--color-text-primary); font-size: clamp(18px, 2.3vw, 24px); font-weight: 690; letter-spacing: -.035em; line-height: 1.2; text-overflow: ellipsis; white-space: nowrap; }
  .daily-echo__document blockquote { position: relative; display: -webkit-box; max-width: 570px; margin: 0; padding-left: 18px; overflow: hidden; border: 0; color: var(--color-text-secondary); font-size: 13px; line-height: 1.75; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
  .daily-echo__document blockquote::before { position: absolute; top: 3px; bottom: 3px; left: 0; width: 2px; border-radius: 99px; background: linear-gradient(var(--color-primary), color-mix(in srgb, var(--color-important) 70%, var(--color-primary))); content: ''; }
  .daily-echo__path { margin: 12px 0 0; overflow: hidden; color: var(--color-text-gray); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
  .daily-echo__preview { display: block; height: 56px; max-width: 570px; border-radius: 9px; }
  .daily-echo__preview--loading { background: linear-gradient(100deg, var(--color-primary-alpha-10) 20%, color-mix(in srgb, var(--color-bg) 80%, transparent) 40%, var(--color-primary-alpha-10) 60%); background-size: 220% 100%; animation: echoShimmer 1.4s linear infinite; }
  .daily-echo__actions { display: flex; flex-direction: column; align-items: stretch; justify-content: flex-end; gap: 7px; }
  .daily-echo__open { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 11px 13px; border: 1px solid color-mix(in srgb, var(--color-primary) 42%, var(--color-border)); border-radius: 10px; color: var(--color-primary); background: color-mix(in srgb, var(--color-primary-alpha-10) 70%, var(--color-bg)); cursor: pointer; font: 700 10px var(--font-family-body); }
  .daily-echo__open:hover { background: var(--color-primary-alpha-10); box-shadow: 0 9px 20px color-mix(in srgb, var(--color-primary) 10%, transparent); transform: translateY(-1px); }
  .daily-echo__helpful { width: 100%; padding: 8px 10px; border: 0; border-radius: 8px; color: var(--color-text-gray); background: transparent; cursor: pointer; font: 9px var(--font-family-body); text-align: left; }
  .daily-echo__helpful:hover, .daily-echo__helpful--saved { color: var(--color-primary); background: color-mix(in srgb, var(--color-primary-alpha-10) 68%, transparent); }
  .daily-echo__add-context { padding: 2px 10px 5px; border: 0; color: var(--color-text-gray); background: transparent; cursor: pointer; font: 8px var(--font-family-body); text-align: left; }
  .daily-echo__add-context:hover { color: var(--color-primary); }
  .daily-echo__menu { position: relative; }
  .daily-echo__menu summary { width: max-content; padding: 5px 7px; border-radius: 6px; color: var(--color-text-gray); cursor: pointer; font-size: 10px; list-style: none; letter-spacing: .06em; }
  .daily-echo__menu summary::-webkit-details-marker { display: none; }
  .daily-echo__menu summary:hover, .daily-echo__menu[open] summary { color: var(--color-primary); background: var(--color-primary-alpha-10); }
  .daily-echo__menu > div { position: absolute; right: 0; bottom: 28px; z-index: 4; display: grid; width: 164px; padding: 5px; border: 1px solid var(--color-border); border-radius: 10px; background: var(--color-side-bg); box-shadow: 0 15px 35px color-mix(in srgb, var(--color-text-primary) 16%, transparent); }
  .daily-echo__menu button { padding: 8px 9px; border: 0; border-radius: 7px; color: var(--color-text-secondary); background: transparent; cursor: pointer; font: 10px var(--font-family-body); text-align: left; }
  .daily-echo__menu button:hover { color: var(--color-text-primary); background: var(--color-primary-alpha-10); }
  .daily-echo__reflection { grid-column: 1 / -1; display: grid; gap: 8px; padding-top: 18px; border-top: 1px solid color-mix(in srgb, var(--color-border) 72%, transparent); }
  .daily-echo__reflection label { color: var(--color-text-secondary); font-size: 10px; font-weight: 680; }
  .daily-echo__reflection textarea { min-height: 72px; padding: 11px 12px; resize: vertical; border: 1px solid var(--color-border); border-radius: 10px; outline: none; color: var(--color-text-primary); background: color-mix(in srgb, var(--color-bg) 80%, transparent); font: 11px/1.6 var(--font-family-body); }
  .daily-echo__reflection textarea:focus { border-color: var(--color-primary); box-shadow: 0 0 0 3px var(--color-primary-alpha-10); }
  .daily-echo__reflection > div { display: flex; justify-content: flex-end; gap: 7px; }
  .daily-echo__reflection button { padding: 7px 10px; border: 0; border-radius: 7px; color: var(--color-text-gray); background: transparent; cursor: pointer; font: 9px var(--font-family-body); }
  .daily-echo__reflection .daily-echo__reflection-save { color: var(--color-on-primary); background: var(--color-primary); }
  .daily-echo__empty { margin-top: 28px; }
  .workspace-card--continue { grid-column: span 2; border-color: color-mix(in srgb, var(--color-primary) 48%, var(--color-border)); background: color-mix(in srgb, var(--color-primary-alpha-10) 38%, var(--color-bg)); }
  .workspace-card--continue .workspace-card__heading h3 { font-size: 16px; }
  .workspace-card--continue .document-list button { padding: 11px 9px; }
  .workspace-card--continue .document-list button span { font-size: 13px; }
  .workspace-card--recent { background: color-mix(in srgb, var(--color-bg) 34%, transparent); }
  .workspace-card--changes { grid-column: span 2; min-height: 0; }
  .changes__heading { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
  .changes__summary { color: var(--color-text-gray); font-size: 12px; font-variant-numeric: tabular-nums; }
  .changes__mark-read { margin-left: auto; padding: 4px 11px; border: 1px solid var(--color-border); border-radius: 99px; color: var(--color-text-secondary); background: transparent; font-size: 11px; cursor: pointer; transition: color .18s ease, border-color .18s ease; }
  .changes__mark-read:hover { border-color: var(--color-primary); color: var(--color-primary); }
  .document-list.changes-list { grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); column-gap: 8px; }
  .document-list.changes-list button { grid-template-columns: auto minmax(0, 1fr); column-gap: 10px; align-items: center; }
  .document-list.changes-list .changes-list__status { grid-row: span 2; width: 58px; box-sizing: border-box; padding: 3px 6px; border-radius: 99px; color: var(--color-text-gray); background: color-mix(in srgb, var(--color-border) 45%, transparent); font-size: 10px; font-weight: 650; text-align: center; }
  .document-list.changes-list small { grid-column: 2; }
  .changes-list__item--new .changes-list__status { color: var(--color-primary) !important; background: var(--color-primary-alpha-10) !important; }
  .changes-list__item--updated .changes-list__status { color: var(--color-important) !important; background: var(--color-important-alpha-10) !important; }
  .changes-list__item--read .changes-list__name { color: var(--color-text-secondary); font-weight: 500 !important; }
  .workspace-card__heading { display: flex; align-items: center; gap: 8px; color: var(--color-primary); }
  .workspace-card__heading h3 { margin: 0; color: var(--color-text-primary); font-size: 14px; }
  .workspace-card__empty { max-width: 230px; margin: 28px 0 0; color: var(--color-text-gray); font-size: 12px; line-height: 1.6; }
  .document-list { display: grid; gap: 3px; margin-top: 15px; }
  .document-list button { display: grid; gap: 3px; padding: 8px 7px; border: 0; border-radius: 8px; color: var(--color-text-primary); background: transparent; cursor: pointer; text-align: left; }
  .document-list button:hover { background: var(--color-primary-alpha-10); }
  .document-list button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 650; }
  .document-list button small { overflow: hidden; color: var(--color-text-gray); font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
  .document-list__progress { display: block; width: 100%; height: 3px; margin-top: 2px; overflow: hidden; border-radius: 99px; background: color-mix(in srgb, var(--color-primary) 12%, var(--color-border)); }
  .document-list__progress i { display: block; height: 100%; border-radius: inherit; background: var(--color-primary); transition: width .3s ease; }
  .workspace-change { margin-top: 22px; padding: 0; border: 0; color: var(--color-primary); background: transparent; cursor: pointer; font-size: 12px; font-weight: 600; }
  .reading-context { display: flex; align-items: center; gap: 7px; max-width: var(--reader-max-width, clamp(680px, 74cqi, 100cqi)); margin: 22px auto -10px; padding: 7px 10px; color: var(--color-text-gray); border: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent); border-radius: 10px; background: color-mix(in srgb, var(--color-bg) 48%, transparent); box-shadow: 0 6px 18px color-mix(in srgb, var(--color-text-primary) 3%, transparent); font-size: 11px; transition: max-width .15s ease; }
  .reading-context span:nth-child(3) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reading-context button { padding: 5px 8px; border: 1px solid transparent; border-radius: 7px; color: var(--color-text-gray); background: transparent; cursor: pointer; font-size: 11px; white-space: nowrap; }
  .reading-context > button:last-child, .reading-context__actions { margin-left: auto; }
  .reading-context__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
  .reading-context button:hover, .reading-context button.active { border-color: var(--color-border); color: var(--color-primary); background: var(--color-primary-alpha-10); }
  .reading-context__home { margin-left: -8px; color: var(--color-text-secondary) !important; font-weight: 650; }
  .md-reader__body { container-name: reading-area; container-type: inline-size; }
  .reading-shell { width: 100%; }
  .reading-article-column { width: 100%; min-width: 0; }
  .reading-article-column > .md-reader__markdown-content { width: 100%; }
  .knowledge-echo { position: sticky; top: 76px; z-index: 4; isolation: isolate; width: 278px; max-height: calc(100vh - 100px); margin: 0; overflow: hidden; border: 1px solid color-mix(in srgb, var(--color-primary) 28%, var(--color-border)); border-radius: 19px; color: var(--color-text-primary); background: linear-gradient(145deg, color-mix(in srgb, var(--color-side-bg) 94%, transparent), color-mix(in srgb, var(--color-primary-alpha-10) 68%, var(--color-bg))); box-shadow: 0 20px 48px color-mix(in srgb, var(--color-text-primary) 13%, transparent); backdrop-filter: blur(24px) saturate(135%); animation: echoEnter .42s cubic-bezier(.16,1,.3,1); }
  .knowledge-echo::before { position: absolute; top: -92px; right: -72px; z-index: -1; width: 210px; height: 210px; border: 1px solid color-mix(in srgb, var(--color-primary) 13%, transparent); border-radius: 50%; content: ''; box-shadow: 0 0 0 32px color-mix(in srgb, var(--color-primary) 4%, transparent), 0 0 0 66px color-mix(in srgb, var(--color-important) 3%, transparent); pointer-events: none; }
  .knowledge-echo__toggle { display: flex; align-items: center; width: 100%; gap: 10px; padding: 13px 14px; border: 0; color: var(--color-text-primary); background: transparent; cursor: pointer; text-align: left; }
  .knowledge-echo__symbol { display: grid; place-items: center; width: 31px; height: 31px; flex: none; border: 1px solid color-mix(in srgb, var(--color-primary) 26%, var(--color-border)); border-radius: 50%; color: var(--color-primary); background: color-mix(in srgb, var(--color-primary-alpha-10) 75%, var(--color-bg)); font-size: 19px; box-shadow: inset 0 0 0 5px color-mix(in srgb, var(--color-bg) 60%, transparent); }
  .knowledge-echo__toggle strong { font-size: 11px; font-weight: 720; letter-spacing: .01em; }
  .knowledge-echo__toggle > i { margin-left: auto; color: var(--color-text-gray); font: 17px/1 var(--font-family-body); font-style: normal; }
  .knowledge-echo__body { max-height: calc(100vh - 180px); padding: 2px 18px 16px; overflow-y: auto; overscroll-behavior: contain; border-top: 1px solid color-mix(in srgb, var(--color-border) 65%, transparent); }
  .knowledge-echo__meta { display: flex; align-items: center; justify-content: space-between; min-height: 44px; gap: 10px; color: var(--color-primary); font-size: 11px; font-weight: 650; }
  .knowledge-echo__meta button { display: flex; align-items: center; gap: 6px; min-height: 32px; padding: 4px 9px; border: 1px solid var(--color-border); border-radius: 8px; color: var(--color-text-secondary); background: var(--color-bg); cursor: pointer; font: 11px var(--font-family-body); }
  .knowledge-echo__meta button:hover { border-color: var(--color-primary); color: var(--color-primary); }
  .knowledge-echo__meta i { font-style: normal; font-size: 11px; }
  .knowledge-echo__document { display: block; width: 100%; padding: 0; border: 0; color: inherit; background: transparent; cursor: pointer; text-align: left; }
  .knowledge-echo__document strong { display: -webkit-box; overflow: hidden; font-size: 18px; font-weight: 675; letter-spacing: -.035em; line-height: 1.16; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  .knowledge-echo__document small { display: block; margin-top: 6px; color: var(--color-text-gray); font-size: 11px; }
  .knowledge-echo__document blockquote { position: relative; margin: 16px 0; padding: 0 0 0 14px; border: 0; color: var(--color-text-secondary); font-size: 14px; line-height: 1.8; overflow-wrap: anywhere; }
  .knowledge-echo__document blockquote::before { position: absolute; top: 2px; bottom: 2px; left: 0; width: 2px; border-radius: 99px; background: linear-gradient(var(--color-primary), color-mix(in srgb, var(--color-important) 70%, var(--color-primary))); content: ''; }
  .knowledge-echo__terms { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 13px; }
  .knowledge-echo__terms span { max-width: 180px; padding: 4px 8px; overflow: hidden; border: 1px solid var(--color-border); border-radius: 6px; color: var(--color-primary); background: var(--color-bg); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
  .knowledge-echo__open { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 9px 11px; border: 1px solid color-mix(in srgb, var(--color-primary) 42%, var(--color-border)); border-radius: 10px; color: var(--color-primary); background: color-mix(in srgb, var(--color-primary-alpha-10) 74%, var(--color-bg)); cursor: pointer; font: 700 10px var(--font-family-body); transition: transform .18s ease, background .18s ease, box-shadow .18s ease; }
  .knowledge-echo__open:hover { background: var(--color-primary-alpha-10); box-shadow: 0 9px 20px color-mix(in srgb, var(--color-primary) 11%, transparent); transform: translateY(-1px); }
  .knowledge-echo__open span { font-size: 13px; }
  .knowledge-echo__feedback { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-top: 8px; }
  .knowledge-echo__feedback button { min-height: 32px; padding: 6px; border: 0; border-radius: 6px; color: var(--color-text-gray); background: transparent; cursor: pointer; font: 11px var(--font-family-body); }
  .knowledge-echo__feedback button:hover { color: var(--color-primary); background: var(--color-primary-alpha-10); }
  .knowledge-echo__feedback button:last-child { margin-left: auto; }
  .knowledge-echo__notice { margin: 8px 0; color: var(--color-primary); font-size: 12px; line-height: 1.6; }
  .knowledge-echo__privacy { display: flex; align-items: center; gap: 5px; margin: 12px 1px 0; color: var(--color-text-gray); font-size: 10px; }
  .knowledge-echo__privacy span { color: var(--color-success); font-size: 5px; box-shadow: 0 0 7px color-mix(in srgb, var(--color-success) 60%, transparent); }
  .knowledge-echo__loading { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding: 18px; border-top: 1px solid color-mix(in srgb, var(--color-border) 65%, transparent); }
  .knowledge-echo__loading span { height: 42px; border-radius: 9px; background: linear-gradient(100deg, var(--color-primary-alpha-10) 20%, color-mix(in srgb, var(--color-bg) 80%, transparent) 40%, var(--color-primary-alpha-10) 60%); background-size: 220% 100%; animation: echoShimmer 1.4s linear infinite; }
  .knowledge-echo__loading p { grid-column: 1 / -1; margin: 5px 0 0; color: var(--color-text-gray); font-size: 9px; text-align: center; }
  .echo-reset-button span { display: grid; place-items: center; min-width: 20px; height: 20px; border-radius: 99px; color: var(--color-primary); background: var(--color-primary-alpha-10); font-size: 9px; }
  @keyframes echoEnter { from { opacity: 0; transform: translateY(8px) scale(.985); } to { opacity: 1; transform: translateY(0) scale(1); } }
  @keyframes echoShimmer { to { background-position: -220% 0; } }
  @container reading-area (min-width: 1100px) {
    .reading-context--with-echo { max-width: var(--reader-shell-width, clamp(960px, 82cqi, calc(100cqi - 48px))); }
    .reading-shell--with-echo { display: grid; grid-template-columns: minmax(0, 1fr) 278px; align-items: start; width: var(--reader-shell-width, clamp(960px, 82cqi, calc(100cqi - 48px))); gap: 28px; margin: 0 auto; transition: width .15s ease; }
    .reading-shell--with-echo > .reading-article-column { min-width: 0; }
    .reading-shell--with-echo .md-reader__markdown-content { min-width: 0; max-width: none; margin: 0; padding-right: 36px; padding-left: 36px; }
    .reading-shell--with-echo :global(.doc-meta-wrap) { max-width: none; padding: 24px 36px 0; }
    .reading-shell--with-echo :global(.review-diff-wrap) { max-width: none; padding: 20px 36px 0; }
    .reading-shell--with-echo .knowledge-echo { position: sticky; top: 76px; right: auto; bottom: auto; z-index: 4; width: 278px; max-height: calc(100vh - 100px); margin: 24px 0 70px; }
    .reading-shell--with-echo .knowledge-echo__body { max-height: calc(100vh - 164px); overflow-y: auto; }
  }
  .reading-toolbar__review,
  .reading-toolbar__copy-review {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--color-border);
    border-radius: 9px;
    font: 600 12px/1 var(--font-family-body);
    cursor: pointer;
    white-space: nowrap;
    transition: background .15s ease, border-color .15s ease, color .15s ease;
  }
  .reading-toolbar__review {
    color: var(--color-text-primary);
    background: color-mix(in srgb, var(--color-side-bg) 85%, var(--color-bg));
  }
  .reading-toolbar__review:hover,
  .reading-toolbar__review--active {
    border-color: var(--color-primary);
    color: var(--color-primary);
    background: var(--color-primary-alpha-10);
  }
  .reading-toolbar__review small {
    min-width: 17px;
    height: 17px;
    padding: 0 5px;
    border-radius: 999px;
    color: var(--color-on-primary);
    background: var(--color-primary);
    font: 700 10.5px/17px var(--font-family-code);
    text-align: center;
  }
  .reading-toolbar__copy-review {
    border-color: var(--color-primary);
    color: var(--color-on-primary);
    background: var(--color-primary);
  }
  .reading-toolbar__copy-review:hover {
    background: var(--color-primary--hover);
  }
  .reading-toolbar__copy-review small {
    font: 600 11px/1 var(--font-family-code);
    opacity: 0.9;
  }
  @media (max-width: 700px) {
    .reading-toolbar__review-label { display: none; }
    .reading-toolbar__review,
    .reading-toolbar__copy-review { padding: 0 8px; }
  }
  .reading-progress { position: fixed; top: 0; left: var(--side-width, 0); z-index: 110; width: var(--progress); height: 2px; background: var(--color-primary); box-shadow: 0 0 12px color-mix(in srgb, var(--color-primary) 65%, transparent); transition: width .18s linear; }
  .app-toast { position: fixed; bottom: 28px; left: 50%; z-index: 140; display: flex; align-items: center; gap: 8px; padding: 10px 14px; border: 1px solid color-mix(in srgb, var(--color-primary) 28%, var(--color-border)); border-radius: 11px; color: var(--color-text-primary); background: color-mix(in srgb, var(--color-side-bg) 95%, transparent); box-shadow: 0 14px 32px color-mix(in srgb, var(--color-text-primary) 18%, transparent); font-size: 12px; transform: translateX(-50%); animation: toastIn .25s cubic-bezier(.2,.8,.2,1); backdrop-filter: blur(18px); }
  .app-toast > span:first-child { color: var(--color-primary); }
  .app-toast__action { margin-left: 4px; padding: 4px 10px; border: 1px solid color-mix(in srgb, var(--color-primary) 35%, var(--color-border)); border-radius: 7px; color: var(--color-primary); background: var(--color-primary-alpha-10); font: 600 11px var(--font-family-body); cursor: pointer; transition: background .15s ease, color .15s ease; }
  .app-toast__action:hover { color: var(--color-on-primary); background: var(--color-primary); }
  :global(mark.search-highlight) { border-radius: 3px; color: inherit; background: var(--color-mark); box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-mark) 55%, transparent); transition: background .7s ease, box-shadow .7s ease; }
  :global(mark.search-highlight--soft) { background: color-mix(in srgb, var(--color-mark) 28%, transparent); box-shadow: none; }
  @keyframes toastIn { from { opacity: 0; transform: translate(-50%, 8px) scale(.96); } to { opacity: 1; transform: translate(-50%, 0) scale(1); } }
  /* Quiet surfaces, with movement concentrated on interactive elements. */
  .drawer { top: 12px; right: 12px; bottom: 12px; width: min(390px, calc(100vw - 24px)); height: auto; border: 1px solid var(--color-border); border-radius: 24px; padding: 27px 24px 22px; gap: 20px; box-shadow: 0 24px 80px color-mix(in srgb, var(--color-text-primary) 16%, transparent); }
  .drawer-overlay { background: color-mix(in srgb, var(--color-text-primary) 12%, transparent); backdrop-filter: blur(4px); }
  .floating-gear--hidden { opacity: 0; pointer-events: none; }
  .settings-section { padding: 16px; gap: 5px; border-color: color-mix(in srgb, var(--color-border) 60%, transparent); border-radius: 16px; }
  .settings-section__title { font-size: 11px; }
  .setting-row, .setting-switch { min-height: 42px; }
  .setting-switch input:focus-visible + i { outline: 2px solid var(--color-primary); outline-offset: 3px; }
  .setting-switch i::after { transition: transform .24s var(--motion-ease); }
  .setting-hint { font-size: 11px; }
  .sidebar-tabs { position: relative; isolation: isolate; padding: 4px; border-color: transparent; background: color-mix(in srgb, var(--color-text-primary) 4%, transparent); }
  .sidebar-tabs::before { position: absolute; z-index: -1; top: 4px; bottom: 4px; left: 4px; width: calc(50% - 4px); border: 1px solid color-mix(in srgb, var(--color-border) 50%, transparent); border-radius: 8px; background: var(--color-bg); box-shadow: 0 2px 5px color-mix(in srgb, var(--color-text-primary) 5%, transparent); content: ''; transition: transform .26s var(--motion-ease); }
  .sidebar-tabs--toc::before { transform: translateX(100%); }
  .sidebar-tabs button.active, .sidebar-tabs button:hover { background: transparent; }
  .pin-button:focus-visible, .file-item:focus-within .pin-button { opacity: 1; }
  .welcome__orb { filter: blur(80px); opacity: .22; }
  .welcome__mark { border-radius: 24px; transform: rotate(-5deg); }
  .workspace-home { padding-top: 32px; }
  .workspace-grid { width: min(920px, 100%); gap: 18px; }
  .workspace-card { border-color: color-mix(in srgb, var(--color-border) 65%, transparent); box-shadow: 0 4px 18px color-mix(in srgb, var(--color-text-primary) 3%, transparent); border-radius: 20px; animation: surfaceArrive .45s var(--motion-ease) both; }
  .workspace-card:nth-child(2) { animation-delay: 45ms; }
  .workspace-card:nth-child(3) { animation-delay: 90ms; }
  .workspace-card:nth-child(4) { animation-delay: 135ms; }
  .workspace-card--daily-echo { border-color: color-mix(in srgb, var(--color-primary) 27%, var(--color-border)); background: linear-gradient(125deg, var(--color-bg), color-mix(in srgb, var(--color-primary-alpha-10) 60%, var(--color-bg))); }
  .workspace-card--continue { border-color: color-mix(in srgb, var(--color-border) 65%, transparent); background: color-mix(in srgb, var(--color-bg) 92%, transparent); }
  .daily-echo__date { font-size: 10px; letter-spacing: .12em; }
  .daily-echo__reason { font-size: 11px; }
  .daily-echo__document strong { white-space: normal; overflow-wrap: anywhere; line-height: 1.35; }
  .daily-echo__document blockquote { font-size: 14px; }
  .daily-echo__path { font-size: 11px; }
  .daily-echo__open { min-height: 42px; font-size: 12px; }
  .daily-echo__open span { transition: transform .22s var(--motion-ease); }
  .daily-echo__open:hover span { transform: translateX(3px); }
  .daily-echo__helpful { min-height: 36px; font-size: 11px; }
  .daily-echo__add-context { font-size: 10px; }
  .document-list button { padding: 10px; transition: background .18s ease, transform .2s var(--motion-ease); }
  .document-list button:hover { transform: translateX(3px); }
  .document-list button small { font-size: 11px; }
  .reading-context { border-color: transparent; box-shadow: none; background: color-mix(in srgb, var(--color-side-bg) 85%, transparent); border-radius: 12px; }
  .reading-context button { min-height: 32px; }
  .daily-echo__open, .daily-echo__helpful, .reading-context button, .floating-gear { transition: background .2s ease, color .2s ease, box-shadow .2s ease, transform .2s var(--motion-ease); }
  .btn-primary:active, .btn-secondary:active, .daily-echo__open:active, .floating-gear:active { transform: scale(.97); }
  .command-palette { animation: none; border-radius: 22px; }
  .command-palette__input { padding: 19px; }
  .command-result { padding: 13px; }
  .echo-peek { position: fixed; inset: 0; display: flex; flex-direction: column; width: min(500px, calc(100vw - 32px)); max-height: min(720px, calc(100dvh - 48px)); margin: auto; padding: 0; border: 0; border-radius: 16px; color: var(--color-text-primary); background: var(--color-side-bg); box-shadow: 0 24px 70px color-mix(in srgb, var(--color-text-primary) 24%, transparent); overflow: hidden; animation: echoEnter .24s var(--motion-ease); }
  .echo-peek::backdrop { background: color-mix(in srgb, var(--color-text-primary) 22%, transparent); backdrop-filter: blur(5px); }
  .echo-peek__heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 24px 24px 18px; }
  .echo-peek__heading h2 { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -.02em; }
  .echo-peek__heading p { margin: 8px 0 0; color: var(--color-text-secondary); font-size: 12px; line-height: 1.7; }
  .echo-peek__close { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border: 0; border-radius: 8px; color: var(--color-text-secondary); background: var(--color-primary-alpha-10); cursor: pointer; }
  .echo-peek .knowledge-echo__body { min-height: 0; max-height: none; padding: 0 24px 20px; overflow-y: auto; }
  .echo-peek .knowledge-echo__document strong { font-size: 24px; line-height: 1.35; }
  .echo-peek .knowledge-echo__open { min-height: 42px; font-size: 13px; }
  .echo-peek__footer { flex: none; padding: 12px 24px; border-top: 1px solid var(--color-border); }
  .echo-peek__footer button { display: flex; align-items: center; justify-content: space-between; gap: 16px; width: 100%; min-height: 36px; padding: 4px 0; border: 0; color: var(--color-primary); background: transparent; font: 600 13px var(--font-family-body); cursor: pointer; }
  .echo-peek__footer kbd { color: var(--color-text-gray); font: 11px var(--font-family-body); }
  @keyframes surfaceArrive { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
  @container reading-area (max-width: 620px) {
    .workspace-grid { grid-template-columns: minmax(0, 1fr); }
    .workspace-card--continue, .workspace-card--daily-echo, .workspace-card--changes { grid-column: span 1; }
    .daily-echo { grid-template-columns: minmax(0, 1fr); gap: 20px; }
    .daily-echo__actions { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; }
    .daily-echo__open { width: 100%; }
    .daily-echo__helpful { width: auto; }
    .daily-echo__menu { margin-left: auto; }
    .workspace-home { padding: 48px 24px 80px; }
    .onboarding__steps { grid-template-columns: 1fr; }
    .onboarding__step + .onboarding__step { border-left: 0; border-top: 1px solid var(--color-border); }
  }
  @media (prefers-reduced-motion: reduce) {
    :global(*), :global(*::before), :global(*::after) { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; scroll-behavior: auto !important; }
  }
  @media (max-width: 760px) { .workspace-grid { grid-template-columns: 1fr; max-width: 520px; } .workspace-card--continue, .workspace-card--daily-echo { grid-column: span 1; } .daily-echo { grid-template-columns: 1fr; gap: 20px; } .daily-echo__actions { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; } .daily-echo__open { grid-column: 1 / -1; } .daily-echo__helpful { text-align: left; } .daily-echo__add-context { padding: 6px; white-space: nowrap; } .daily-echo__menu > div { right: 0; bottom: auto; top: 28px; } .reading-context { padding: 0 28px; } .knowledge-echo { right: 18px; bottom: 78px; } .knowledge-echo__feedback { flex-wrap: wrap; } .onboarding__steps { grid-template-columns: 1fr; } .onboarding__step + .onboarding__step { border-top: 1px solid var(--color-border); border-left: 0; } }
  @media (max-width: 560px) { .welcome__actions { flex-direction: column; width: 100%; max-width: 300px; } .workspace-home { padding: 32px 24px; } .workspace-home .welcome__subtitle { max-width: 100%; } .floating-gear { right: 18px; bottom: 18px; } .echo-peek__heading { padding: 20px 20px 16px; } .echo-peek .knowledge-echo__body { padding-right: 20px; padding-left: 20px; } }
</style>
