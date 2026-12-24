/**
 * Pure line-level Reading Diff engine for v0.13.0:
 * Myers O(ND) shortest edit script with combined-line & edit-distance budgets,
 * 3-line context hunk folding, and 20-document session snapshot LRU.
 */

export const MAX_DIFF_COMBINED_LINES = 4000;
export const MAX_DIFF_EDIT_DISTANCE = 1200;
export const MAX_DIFF_SNAPSHOTS = 20;
export const DIFF_CONTEXT_LINES = 3;

export type DiffRowKind = 'context' | 'add' | 'del';

export interface DiffRow {
  kind: DiffRowKind;
  oldLine: number | null;
  newLine: number | null;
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

function splitLinesForComparison(oldText: string, newText: string): { oldLines: string[]; newLines: string[] } {
  const oldNorm = oldText.replace(/\r\n?/g, '\n');
  const newNorm = newText.replace(/\r\n?/g, '\n');
  const bothTrailingNewline = oldNorm.endsWith('\n') && newNorm.endsWith('\n');

  const toLines = (value: string): string[] => {
    if (value.length === 0) return [];
    const trimmed = bothTrailingNewline ? value.slice(0, -1) : value;
    if (trimmed.length === 0 && value === '\n' && bothTrailingNewline) return [''];
    return trimmed.split('\n');
  };

  return {
    oldLines: toLines(oldNorm),
    newLines: toLines(newNorm),
  };
}

type EditOp = 'equal' | 'add' | 'del';

/**
 * Myers O(ND) shortest edit script over two string arrays with a strict edit-distance budget.
 * Returns null if the budget is exceeded.
 */
function myersDiff(a: string[], b: string[], maxD: number): EditOp[] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return Array<EditOp>(m).fill('add');
  if (m === 0) return Array<EditOp>(n).fill('del');

  const limit = Math.min(n + m, maxD);
  const offset = limit;
  const v = new Int32Array(2 * limit + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace: Int32Array[] = [];

  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        // Backtrack from (n, m) through trace[d..1].
        const ops: EditOp[] = [];
        let bx = n;
        let by = m;
        for (let step = d; step > 0; step -= 1) {
          const prevV = trace[step];
          const curK = bx - by;
          let prevK: number;
          if (curK === -step || (curK !== step && prevV[offset + curK - 1] < prevV[offset + curK + 1])) {
            prevK = curK + 1;
          } else {
            prevK = curK - 1;
          }
          const prevX = prevV[offset + prevK];
          const prevY = prevX - prevK;

          while (bx > prevX && by > prevY) {
            ops.push('equal');
            bx -= 1;
            by -= 1;
          }
          if (bx === prevX) {
            ops.push('add');
            by -= 1;
          } else {
            ops.push('del');
            bx -= 1;
          }
        }
        while (bx > 0 && by > 0) {
          ops.push('equal');
          bx -= 1;
          by -= 1;
        }
        ops.reverse();
        return ops;
      }
    }
  }

  return null;
}

/**
 * Group DiffRows into visible change hunks (with contextLines above/below each change)
 * and collapsible unchanged spans (>= 2 hidden rows; single-row gaps stay visible).
 */
export function buildCollapsedDiffBlocks(rows: DiffRow[], contextLines = DIFF_CONTEXT_LINES): DiffBlock[] {
  if (rows.length === 0) return [];
  const visible = new Uint8Array(rows.length);

  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].kind !== 'context') {
      const start = Math.max(0, i - contextLines);
      const end = Math.min(rows.length - 1, i + contextLines);
      for (let j = start; j <= end; j += 1) {
        visible[j] = 1;
      }
    }
  }

  const blocks: DiffBlock[] = [];
  let i = 0;
  while (i < rows.length) {
    if (visible[i]) {
      const slice: DiffRow[] = [];
      while (i < rows.length && visible[i]) {
        slice.push(rows[i]);
        i += 1;
      }
      const prev = blocks[blocks.length - 1];
      if (prev && prev.type === 'rows') {
        prev.rows.push(...slice);
      } else {
        blocks.push({ type: 'rows', rows: slice });
      }
    } else {
      const hidden: DiffRow[] = [];
      while (i < rows.length && !visible[i]) {
        hidden.push(rows[i]);
        i += 1;
      }
      if (hidden.length === 1) {
        const prev = blocks[blocks.length - 1];
        if (prev && prev.type === 'rows') {
          prev.rows.push(hidden[0]);
        } else {
          blocks.push({ type: 'rows', rows: [hidden[0]] });
        }
      } else {
        const first = hidden[0];
        blocks.push({
          type: 'collapsed',
          id: `${first.oldLine ?? 0}-${first.newLine ?? 0}-${hidden.length}`,
          count: hidden.length,
          rows: hidden,
        });
      }
    }
  }

  return blocks;
}

export function computeReadingDiff(
  oldText: string,
  newText: string,
  options: {
    maxCombinedLines?: number;
    maxEditDistance?: number;
    contextLines?: number;
  } = {},
): ReadingDiffResult {
  if (oldText === newText) {
    return { hasChanges: false, tooLarge: false, added: 0, removed: 0, blocks: [] };
  }

  const maxCombined = options.maxCombinedLines ?? MAX_DIFF_COMBINED_LINES;
  const maxD = options.maxEditDistance ?? MAX_DIFF_EDIT_DISTANCE;
  const contextLines = options.contextLines ?? DIFF_CONTEXT_LINES;

  const { oldLines, newLines } = splitLinesForComparison(oldText, newText);
  if (oldLines.length + newLines.length > maxCombined) {
    return { hasChanges: true, tooLarge: true, added: 0, removed: 0, blocks: [] };
  }

  // Trim shared prefix and suffix for near-O(N) common edits.
  let prefixLen = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const coreOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const coreNew = newLines.slice(prefixLen, newLines.length - suffixLen);
  const ops = myersDiff(coreOld, coreNew, maxD);
  if (ops === null) {
    return { hasChanges: true, tooLarge: true, added: 0, removed: 0, blocks: [] };
  }

  const rows: DiffRow[] = [];
  let oldNum = 1;
  let newNum = 1;

  for (let i = 0; i < prefixLen; i += 1) {
    rows.push({ kind: 'context', oldLine: oldNum, newLine: newNum, text: oldLines[i] });
    oldNum += 1;
    newNum += 1;
  }

  let oi = 0;
  let ni = 0;
  let added = 0;
  let removed = 0;

  for (const op of ops) {
    if (op === 'equal') {
      rows.push({ kind: 'context', oldLine: oldNum, newLine: newNum, text: coreOld[oi] });
      oi += 1;
      ni += 1;
      oldNum += 1;
      newNum += 1;
    } else if (op === 'del') {
      rows.push({ kind: 'del', oldLine: oldNum, newLine: null, text: coreOld[oi] });
      oi += 1;
      oldNum += 1;
      removed += 1;
    } else {
      rows.push({ kind: 'add', oldLine: null, newLine: newNum, text: coreNew[ni] });
      ni += 1;
      newNum += 1;
      added += 1;
    }
  }

  const oldSuffixStart = oldLines.length - suffixLen;
  for (let i = 0; i < suffixLen; i += 1) {
    rows.push({ kind: 'context', oldLine: oldNum, newLine: newNum, text: oldLines[oldSuffixStart + i] });
    oldNum += 1;
    newNum += 1;
  }

  if (added === 0 && removed === 0) {
    // Only CRLF vs LF line-ending difference with identical logical lines.
    return { hasChanges: false, tooLarge: false, added: 0, removed: 0, blocks: [] };
  }

  return {
    hasChanges: true,
    tooLarge: false,
    added,
    removed,
    blocks: buildCollapsedDiffBlocks(rows, contextLines),
  };
}

/** Session-only baseline snapshot store with bounded LRU eviction. */
export class SnapshotLruMap {
  private readonly maxEntries: number;
  private readonly map = new Map<string, string>();

  constructor(maxEntries = MAX_DIFF_SNAPSHOTS) {
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  get(key: string): string | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    // Refresh LRU recency.
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  ensureBaseline(key: string, content: string): string {
    const existing = this.get(key);
    if (existing !== undefined) return existing;
    this.advanceBaseline(key, content);
    return content;
  }

  advanceBaseline(key: string, content: string): void {
    if (!key) return;
    this.map.delete(key);
    this.map.set(key, content);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}
