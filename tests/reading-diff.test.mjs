import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReadingDiff,
  SnapshotLruMap,
} from '../src/lib/reading-diff.ts';

describe('computeReadingDiff', () => {
  it('short-circuits identical texts and avoids phantom EOF blank lines on POSIX trailing newline', () => {
    const same = computeReadingDiff('a\nb\n', 'a\nb\n');
    assert.equal(same.hasChanges, false);
    assert.equal(same.blocks.length, 0);

    const edited = computeReadingDiff('line1\nline2\nline3\n', 'line1\nline2-mod\nline3\n');
    assert.equal(edited.hasChanges, true);
    assert.equal(edited.added, 1);
    assert.equal(edited.removed, 1);
    const allRows = edited.blocks.flatMap(b => b.rows);
    assert.equal(allRows[allRows.length - 1].text, 'line3');
    assert.equal(allRows[allRows.length - 1].newLine, 3);
  });

  it('tracks Frontmatter and body edits with 3-line context and collapsible unchanged spans', () => {
    const oldLines = [
      '---',
      'status: draft',
      'owner: claude',
      '---',
      ...Array.from({ length: 15 }, (_, i) => `Body line ${i + 1}`),
      'Target line old',
      'Tail 1',
      'Tail 2',
    ];
    const newLines = [
      '---',
      'status: revised',
      'owner: claude',
      '---',
      ...Array.from({ length: 15 }, (_, i) => `Body line ${i + 1}`),
      'Target line new 1',
      'Target line new 2',
      'Tail 1',
      'Tail 2',
    ];

    const diff = computeReadingDiff(oldLines.join('\n') + '\n', newLines.join('\n') + '\n');
    assert.equal(diff.hasChanges, true);
    assert.equal(diff.tooLarge, false);
    assert.equal(diff.added, 3);
    assert.equal(diff.removed, 2);

    const collapsed = diff.blocks.filter(b => b.type === 'collapsed');
    assert.equal(collapsed.length, 1);
    assert.equal(collapsed[0].count, 11);
  });

  it('does not collapse a single unchanged line between two hunks', () => {
    const oldLines = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    const newLines = ['a-mod', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i-mod'];
    // Visible: 0..3 and 5..8 -> only index 4 ('e') is outside 3-line context -> should NOT collapse.
    const diff = computeReadingDiff(oldLines.join('\n'), newLines.join('\n'));
    assert.equal(diff.blocks.some(b => b.type === 'collapsed'), false);
    assert.equal(diff.blocks.length, 1);
  });

  it('gracefully degrades to tooLarge when combined lines exceed budget or edit distance exceeds limit', () => {
    const bigOld = Array.from({ length: 2005 }, (_, i) => `old-${i}`).join('\n');
    const bigNew = Array.from({ length: 2005 }, (_, i) => `new-${i}`).join('\n');
    const res1 = computeReadingDiff(bigOld, bigNew);
    assert.equal(res1.hasChanges, true);
    assert.equal(res1.tooLarge, true);
    assert.equal(res1.blocks.length, 0);

    const a = Array.from({ length: 40 }, (_, i) => `a-${i}`).join('\n');
    const b = Array.from({ length: 40 }, (_, i) => `b-${i}`).join('\n');
    const res2 = computeReadingDiff(a, b, { maxEditDistance: 10 });
    assert.equal(res2.hasChanges, true);
    assert.equal(res2.tooLarge, true);
  });
});

describe('SnapshotLruMap', () => {
  it('preserves first baseline, supports advancing baseline, and evicts LRU beyond limit', () => {
    const lru = new SnapshotLruMap(2);
    assert.equal(lru.ensureBaseline('a', 'v0'), 'v0');
    assert.equal(lru.ensureBaseline('a', 'v1'), 'v0');
    lru.ensureBaseline('b', 'b0');
    // Touch 'a' so 'b' becomes oldest
    assert.equal(lru.get('a'), 'v0');
    lru.ensureBaseline('c', 'c0');
    assert.equal(lru.has('a'), true);
    assert.equal(lru.has('b'), false);
    assert.equal(lru.has('c'), true);

    lru.advanceBaseline('a', 'v2');
    assert.equal(lru.get('a'), 'v2');
  });
});
