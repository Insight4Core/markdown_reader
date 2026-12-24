/**
 * Pure domain helpers for v0.13.0 AI Document Review Workbench annotations:
 * path canonicalization, unified text cleaning, leaf-block extraction,
 * post-reload re-anchoring, 200-file LRU store governance, and Agent Prompt formatting.
 */

export const REVIEW_STORE_SCHEMA_VERSION = 1;
export const MAX_ANNOTATED_FILES = 200;
export const MAX_QUOTE_LENGTH = 300;

export type PlatformKind = 'mac' | 'win' | 'linux';

export const NOISE_SELECTORS = [
  '.katex-mathml',
  '.mermaid-diagram',
  'pre.mermaid',
  '.mermaid-diagram__paper',
  '.md-reader__btn',
  '.md-reader__head-anchor',
  '.header-anchor',
  '.sr-only',
  'button',
  'script',
  'style',
  'noscript',
].join(', ');

export interface ReviewAnnotation {
  id: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  quote: string;
  quoteTruncated?: boolean;
  comment: string;
  createdAt: number;
  stale?: boolean;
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
  text: string;
}

export interface LeafSourceBlock extends RenderedTextBlock {
  element: HTMLElement;
}

export function detectRuntimePlatform(): PlatformKind {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.platform || navigator.userAgent || '';
    if (/Mac/i.test(ua)) return 'mac';
    if (/Win/i.test(ua)) return 'win';
  }
  return 'linux';
}

function normalizePathSlashes(path: string): string {
  if (!path) return '';
  let normalized = path.replace(/^\\\\\?\\/, '').replace(/^\/\/\?\//, '');
  normalized = normalized.replace(/\\/g, '/');
  // Trim trailing slashes except filesystem root ('/' or 'C:/').
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return normalized.normalize('NFC');
}

/**
 * Canonical storage key for a file path across platforms.
 * Case-folded on macOS and Windows; case-preserving on Linux.
 */
export function canonicalAnnotationPath(path: string, platform: PlatformKind = detectRuntimePlatform()): string {
  const normalized = normalizePathSlashes(path);
  if (!normalized) return '';
  return platform === 'linux' ? normalized : normalized.toLowerCase();
}

/** Canonicalized final path segment (used for parent-dir watch filtering). */
export function canonicalBasename(path: string, platform: PlatformKind = detectRuntimePlatform()): string {
  const canonical = canonicalAnnotationPath(path, platform);
  if (!canonical) return '';
  const idx = canonical.lastIndexOf('/');
  return idx >= 0 ? canonical.slice(idx + 1) : canonical;
}

/** Collapse horizontal whitespace per line and compress 3+ consecutive newlines. */
export function collapseWhitespace(raw: string): string {
  if (!raw) return '';
  const unified = raw.replace(/\r\n?/g, '\n');
  const lines = unified
    .split('\n')
    .map(line => line.replace(/[ \t\u00a0]+/g, ' ').trim());
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Normalize selection text into a bounded quote (<= 300 UTF-16 code units,
 * never splitting a surrogate pair). Never appends an artificial ellipsis.
 */
export function normalizeQuoteText(raw: string, maxLength = MAX_QUOTE_LENGTH): { quote: string; truncated: boolean } {
  const cleaned = collapseWhitespace(raw);
  if (cleaned.length <= maxLength) {
    return { quote: cleaned, truncated: false };
  }
  let end = maxLength;
  const lastCode = cleaned.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return { quote: cleaned.slice(0, end).trimEnd(), truncated: true };
}

/** Unified DOM cleaner shared by drag-selection capture and block text extraction. */
export function extractCleanTextFromFragment(root: DocumentFragment | Element): string {
  const clone = root.cloneNode(true) as DocumentFragment | Element;
  if ('querySelectorAll' in clone) {
    for (const noise of Array.from(clone.querySelectorAll(NOISE_SELECTORS))) {
      noise.remove();
    }
  }
  return collapseWhitespace(clone.textContent ?? '');
}

function parseSourceRange(el: HTMLElement): { lineStart: number; lineEnd: number } | null {
  const start = Number(el.dataset.sourceStart);
  if (!Number.isFinite(start) || start < 1) return null;
  const endRaw = Number(el.dataset.sourceEnd);
  const end = Number.isFinite(endRaw) && endRaw >= start ? endRaw : start;
  return { lineStart: start, lineEnd: end };
}

/**
 * Collect innermost semantic source-mapped leaf blocks in document order.
 * - Treats <tr> as a terminal leaf block (skips <td>/<th> descendants).
 * - Preserves tight nested <li> items that have direct text before a nested list.
 */
export function collectLeafSourceBlocks(article: Element): LeafSourceBlock[] {
  const candidates = Array.from(article.querySelectorAll<HTMLElement>('[data-source-start]'));
  const acceptedRows = new Set<HTMLElement>();
  const blocks: LeafSourceBlock[] = [];

  for (const el of candidates) {
    const range = parseSourceRange(el);
    if (!range) continue;

    // Skip cells inside an already-accepted <tr> leaf.
    const parentTr = el.parentElement?.closest('tr');
    if (parentTr && acceptedRows.has(parentTr)) continue;

    const tag = el.tagName.toLowerCase();
    if (tag === 'tr') {
      acceptedRows.add(el);
      blocks.push({
        element: el,
        lineStart: range.lineStart,
        lineEnd: range.lineEnd,
        text: extractCleanTextFromFragment(el),
      });
      continue;
    }

    const nestedMapped = el.querySelector<HTMLElement>('[data-source-start]');
    if (nestedMapped) {
      if (tag === 'li') {
        const clone = el.cloneNode(true) as HTMLElement;
        for (const child of Array.from(clone.querySelectorAll('[data-source-start]'))) {
          child.remove();
        }
        for (const noise of Array.from(clone.querySelectorAll(NOISE_SELECTORS))) {
          noise.remove();
        }
        const directText = collapseWhitespace(clone.textContent ?? '');
        if (directText) {
          const firstChildStart = Number(nestedMapped.dataset.sourceStart);
          const lineEnd = Number.isFinite(firstChildStart) && firstChildStart > range.lineStart
            ? firstChildStart - 1
            : range.lineStart;
          blocks.push({
            element: el,
            lineStart: range.lineStart,
            lineEnd,
            text: directText,
          });
        }
      }
      continue;
    }

    blocks.push({
      element: el,
      lineStart: range.lineStart,
      lineEnd: range.lineEnd,
      text: extractCleanTextFromFragment(el),
    });
  }

  return blocks;
}

function normForMatch(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
}

interface MatchWindow {
  lineStart: number;
  lineEnd: number;
  spanBlocks: number;
  normText: string;
}

function buildMatchWindows(blocks: RenderedTextBlock[]): MatchWindow[] {
  const nonEmpty = blocks
    .map(b => ({ ...b, normText: normForMatch(b.text) }))
    .filter(b => b.normText.length > 0);
  const windows: MatchWindow[] = [];

  for (let i = 0; i < nonEmpty.length; i += 1) {
    let combined = nonEmpty[i].normText;
    let lineStart = nonEmpty[i].lineStart;
    let lineEnd = nonEmpty[i].lineEnd;
    windows.push({ lineStart, lineEnd, spanBlocks: 1, normText: combined });

    for (let extra = 1; extra <= 2 && i + extra < nonEmpty.length; extra += 1) {
      const next = nonEmpty[i + extra];
      combined = `${combined} ${next.normText}`;
      lineStart = Math.min(lineStart, next.lineStart);
      lineEnd = Math.max(lineEnd, next.lineEnd);
      windows.push({ lineStart, lineEnd, spanBlocks: extra + 1, normText: combined });
    }
  }

  return windows;
}

/**
 * Re-anchor existing annotations against freshly rendered leaf blocks after external reload.
 * Marks unmatched annotations as stale = true without dropping them.
 */
export function reanchorAnnotations(
  annotations: ReviewAnnotation[],
  blocks: RenderedTextBlock[],
): { annotations: ReviewAnnotation[]; changed: boolean } {
  if (annotations.length === 0) return { annotations: [], changed: false };
  const windows = buildMatchWindows(blocks);
  let changed = false;

  const updated = annotations.map(annotation => {
    const probe = normForMatch(annotation.quote);
    if (!probe) return annotation;

    const matching = windows.filter(w => w.normText.includes(probe));
    if (matching.length === 0) {
      if (!annotation.stale) {
        changed = true;
        return { ...annotation, stale: true };
      }
      return annotation;
    }

    // Always prefer the tightest block span (e.g., 1-block match over a bloated 2-block bridge).
    const minSpan = Math.min(...matching.map(w => w.spanBlocks));
    const tightest = matching.filter(w => w.spanBlocks === minSpan);

    // Step 1: prefer tightest windows overlapping original [lineStart - 2, lineEnd + 2].
    const nearby = tightest.filter(
      w => w.lineStart <= annotation.lineEnd + 2 && w.lineEnd >= annotation.lineStart - 2,
    );
    const pool = nearby.length > 0 ? nearby : tightest;
    pool.sort((a, b) => Math.abs(a.lineStart - annotation.lineStart) - Math.abs(b.lineStart - annotation.lineStart));

    const best = pool[0];
    const nextStale = false;
    if (
      best.lineStart !== annotation.lineStart ||
      best.lineEnd !== annotation.lineEnd ||
      Boolean(annotation.stale) !== nextStale
    ) {
      changed = true;
      return {
        ...annotation,
        lineStart: best.lineStart,
        lineEnd: best.lineEnd,
        stale: false,
      };
    }
    return annotation;
  });

  return { annotations: updated, changed };
}

export function createEmptyReviewStoreData(): ReviewAnnotationsStoreData {
  return { schemaVersion: REVIEW_STORE_SCHEMA_VERSION, files: {} };
}

function sanitizeAnnotation(item: unknown): ReviewAnnotation | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Record<string, unknown>;
  if (
    typeof raw.id !== 'string' ||
    typeof raw.filePath !== 'string' ||
    typeof raw.quote !== 'string' ||
    typeof raw.comment !== 'string'
  ) {
    return null;
  }
  const lineStart = Number(raw.lineStart);
  const lineEnd = Number(raw.lineEnd);
  const createdAt = Number(raw.createdAt);
  if (!Number.isFinite(lineStart) || lineStart < 1) return null;
  const safeEnd = Number.isFinite(lineEnd) && lineEnd >= lineStart ? lineEnd : lineStart;
  const result: ReviewAnnotation = {
    id: raw.id,
    filePath: raw.filePath,
    lineStart: Math.floor(lineStart),
    lineEnd: Math.floor(safeEnd),
    quote: raw.quote,
    comment: raw.comment,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
  };
  if (raw.quoteTruncated === true) result.quoteTruncated = true;
  if (raw.stale === true) result.stale = true;
  return result;
}

export function parseReviewStoreData(raw: unknown): ReviewAnnotationsStoreData {
  const empty = createEmptyReviewStoreData();
  if (!raw || typeof raw !== 'object') return empty;
  const record = raw as Record<string, unknown>;
  const filesRaw = record.files;
  if (!filesRaw || typeof filesRaw !== 'object') return empty;

  const files: Record<string, ReviewFileBucket> = {};
  for (const [key, bucketRaw] of Object.entries(filesRaw as Record<string, unknown>)) {
    if (!key || !bucketRaw || typeof bucketRaw !== 'object') continue;
    const bucket = bucketRaw as Record<string, unknown>;
    if (!Array.isArray(bucket.annotations)) continue;
    const annotations = bucket.annotations
      .map(sanitizeAnnotation)
      .filter((a): a is ReviewAnnotation => a !== null);
    if (annotations.length === 0) continue;
    files[key] = {
      filePath: typeof bucket.filePath === 'string' && bucket.filePath ? bucket.filePath : annotations[0].filePath,
      updatedAt: Number.isFinite(Number(bucket.updatedAt)) ? Number(bucket.updatedAt) : 0,
      annotations,
    };
  }

  return { schemaVersion: REVIEW_STORE_SCHEMA_VERSION, files };
}

export function upsertFileAnnotations(
  data: ReviewAnnotationsStoreData,
  canonicalKey: string,
  filePath: string,
  annotations: ReviewAnnotation[],
  now = Date.now(),
  maxFiles = MAX_ANNOTATED_FILES,
): ReviewAnnotationsStoreData {
  if (!canonicalKey) return data;
  const nextFiles: Record<string, ReviewFileBucket> = { ...data.files };

  if (annotations.length === 0) {
    delete nextFiles[canonicalKey];
    return { schemaVersion: REVIEW_STORE_SCHEMA_VERSION, files: nextFiles };
  }

  nextFiles[canonicalKey] = {
    filePath,
    updatedAt: now,
    annotations: [...annotations],
  };

  const keys = Object.keys(nextFiles);
  if (keys.length > maxFiles) {
    keys.sort((a, b) => nextFiles[a].updatedAt - nextFiles[b].updatedAt);
    const excess = keys.length - maxFiles;
    for (let i = 0; i < excess; i += 1) {
      delete nextFiles[keys[i]];
    }
  }

  return { schemaVersion: REVIEW_STORE_SCHEMA_VERSION, files: nextFiles };
}

/**
 * Return workspace-relative forward-slash path ONLY when filePath is strictly inside
 * primaryFolderPath; otherwise return the original absolute filePath.
 */
export function resolveReviewDisplayPath(
  filePath: string,
  primaryFolderPath: string,
  platform: PlatformKind = detectRuntimePlatform(),
): string {
  if (!filePath) return '';
  if (!primaryFolderPath) return filePath;

  const fileNorm = normalizePathSlashes(filePath);
  const rootNorm = normalizePathSlashes(primaryFolderPath);
  if (!rootNorm) return filePath;

  const rootPrefix = rootNorm.endsWith('/') ? rootNorm : `${rootNorm}/`;
  const fileCmp = platform === 'linux' ? fileNorm : fileNorm.toLowerCase();
  const rootCmpPrefix = platform === 'linux' ? rootPrefix : rootPrefix.toLowerCase();

  if (fileCmp.startsWith(rootCmpPrefix) && fileNorm.length > rootPrefix.length) {
    return fileNorm.slice(rootPrefix.length);
  }
  return filePath;
}

/**
 * Format annotations into a deterministic English Markdown prompt for AI coding agents.
 * Non-stale annotations are sorted by lineStart/lineEnd/createdAt; stale ones appear last.
 */
export function formatReviewPrompt(annotations: ReviewAnnotation[], displayPath: string): string {
  if (annotations.length === 0) return '';

  const active = annotations
    .filter(a => !a.stale)
    .sort((a, b) => (a.lineStart - b.lineStart) || (a.lineEnd - b.lineEnd) || (a.createdAt - b.createdAt));
  const stale = annotations
    .filter(a => a.stale)
    .sort((a, b) => a.createdAt - b.createdAt);

  const ordered = [...active, ...stale];
  const lines: string[] = [
    `Please address the following comments on \`${displayPath}\`:`,
    '',
  ];

  ordered.forEach((annotation, index) => {
    const loc = annotation.stale
      ? '(Original text changed)'
      : annotation.lineStart === annotation.lineEnd
        ? `Line ${annotation.lineStart}`
        : `Lines ${annotation.lineStart}\u2013${annotation.lineEnd}`;
    lines.push(`${index + 1}. **${loc}**`);

    const quoteLines = annotation.quote.replace(/\r\n?/g, '\n').split('\n');
    quoteLines.forEach((qLine, qIdx) => {
      const suffix = annotation.quoteTruncated && qIdx === quoteLines.length - 1 ? '\u2026' : '';
      lines.push(`   > ${qLine}${suffix}`);
    });

    const commentLines = annotation.comment.replace(/\r\n?/g, '\n').split('\n');
    for (const cLine of commentLines) {
      lines.push(cLine.length > 0 ? `   ${cLine}` : '');
    }

    if (index < ordered.length - 1) {
      lines.push('');
    }
  });

  return lines.join('\n');
}
