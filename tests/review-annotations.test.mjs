import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalAnnotationPath,
  canonicalBasename,
  collapseWhitespace,
  normalizeQuoteText,
  reanchorAnnotations,
  createEmptyReviewStoreData,
  parseReviewStoreData,
  upsertFileAnnotations,
  resolveReviewDisplayPath,
  formatReviewPrompt,
  MAX_QUOTE_LENGTH,
} from '../src/lib/review-annotations.ts';

describe('canonicalAnnotationPath & canonicalBasename', () => {
  it('normalizes Windows extended prefixes, backslashes, trailing slashes, and case', () => {
    assert.equal(
      canonicalAnnotationPath('\\\\?\\C:\\Users\\Alice\\Docs\\Plan.MD', 'win'),
      'c:/users/alice/docs/plan.md',
    );
    assert.equal(
      canonicalAnnotationPath('C:\\Users\\Alice\\Docs\\', 'win'),
      'c:/users/alice/docs',
    );
    assert.equal(canonicalAnnotationPath('C:\\', 'win'), 'c:/');
    assert.equal(canonicalBasename('\\\\?\\C:\\Users\\Alice\\Plan.MD', 'win'), 'plan.md');
  });

  it('normalizes macOS NFD vs NFC and folds case', () => {
    const nfd = '/Users/alice/Cafe\u0301/Plan.md';
    const nfc = '/Users/alice/caf\u00e9/plan.md';
    assert.equal(canonicalAnnotationPath(nfd, 'mac'), canonicalAnnotationPath(nfc, 'mac'));
  });

  it('preserves case sensitivity on Linux', () => {
    assert.notEqual(
      canonicalAnnotationPath('/home/alice/Plan.md', 'linux'),
      canonicalAnnotationPath('/home/alice/plan.md', 'linux'),
    );
    assert.equal(canonicalBasename('/home/alice/Plan.md', 'linux'), 'Plan.md');
  });
});

describe('collapseWhitespace & normalizeQuoteText', () => {
  it('collapses horizontal spaces and excessive blank lines', () => {
    assert.equal(
      collapseWhitespace('  hello   world \r\n\r\n\r\n\tsecond\u00a0line  '),
      'hello world\n\nsecond line',
    );
  });

  it('truncates quotes > 300 chars safely without splitting surrogate pairs or adding ellipsis', () => {
    const exact = 'a'.repeat(MAX_QUOTE_LENGTH);
    assert.deepEqual(normalizeQuoteText(exact), { quote: exact, truncated: false });

    const withEmojiBoundary = 'a'.repeat(MAX_QUOTE_LENGTH - 1) + '🚀' + 'tail';
    const res = normalizeQuoteText(withEmojiBoundary);
    assert.equal(res.truncated, true);
    assert.equal(res.quote.length, MAX_QUOTE_LENGTH - 1);
    assert.ok(!res.quote.endsWith('\u2026'));
  });
});

describe('reanchorAnnotations', () => {
  it('relocates shifted annotations including >300-char truncated quotes and multi-block selections', () => {
    const longParagraph = 'Sentence start ' + 'word '.repeat(80) + 'sentence end.';
    const { quote, truncated } = normalizeQuoteText(longParagraph);
    assert.equal(truncated, true);

    const annotations = [
      {
        id: 'a1',
        filePath: '/docs/plan.md',
        lineStart: 20,
        lineEnd: 20,
        quote,
        quoteTruncated: true,
        comment: 'Shorten this paragraph',
        createdAt: 1,
      },
      {
        id: 'a2',
        filePath: '/docs/plan.md',
        lineStart: 35,
        lineEnd: 37,
        quote: 'First block text Second block text',
        comment: 'Merge both blocks',
        createdAt: 2,
      },
    ];

    const newBlocks = [
      { lineStart: 1, lineEnd: 5, text: 'Newly inserted intro block' },
      { lineStart: 25, lineEnd: 25, text: longParagraph },
      { lineStart: 40, lineEnd: 40, text: 'First block text' },
      { lineStart: 42, lineEnd: 42, text: 'Second block text' },
    ];

    const res = reanchorAnnotations(annotations, newBlocks);
    assert.equal(res.changed, true);
    assert.equal(res.annotations[0].lineStart, 25);
    assert.equal(res.annotations[0].lineEnd, 25);
    assert.equal(res.annotations[0].stale, false);
    assert.equal(res.annotations[1].lineStart, 40);
    assert.equal(res.annotations[1].lineEnd, 42);
    assert.equal(res.annotations[1].stale, false);
  });

  it('marks rewritten/deleted text as stale and picks nearest match for duplicate paragraphs', () => {
    const annotations = [
      {
        id: 'dup',
        filePath: '/docs/plan.md',
        lineStart: 50,
        lineEnd: 50,
        quote: 'Repeated sentence here',
        comment: 'Update second occurrence',
        createdAt: 1,
      },
      {
        id: 'gone',
        filePath: '/docs/plan.md',
        lineStart: 12,
        lineEnd: 12,
        quote: 'Deleted legacy sentence',
        comment: 'Check removal',
        createdAt: 2,
      },
    ];

    const blocks = [
      { lineStart: 8, lineEnd: 8, text: 'Repeated sentence here' },
      { lineStart: 55, lineEnd: 55, text: 'Repeated sentence here' },
    ];

    const res = reanchorAnnotations(annotations, blocks);
    assert.equal(res.changed, true);
    assert.equal(res.annotations[0].lineStart, 55);
    assert.equal(res.annotations[0].stale, false);
    assert.equal(res.annotations[1].lineStart, 12);
    assert.equal(res.annotations[1].stale, true);
  });
});

describe('Store parsing & 200-file LRU governance', () => {
  it('removes key on empty annotations and evicts oldest updatedAt beyond limit', () => {
    let data = createEmptyReviewStoreData();
    const mk = (id) => [{
      id,
      filePath: `/${id}.md`,
      lineStart: 1,
      lineEnd: 1,
      quote: 'q',
      comment: 'c',
      createdAt: 1,
    }];

    data = upsertFileAnnotations(data, '/a.md', '/a.md', mk('a'), 100, 2);
    data = upsertFileAnnotations(data, '/b.md', '/b.md', mk('b'), 200, 2);
    data = upsertFileAnnotations(data, '/c.md', '/c.md', mk('c'), 300, 2);
    assert.deepEqual(Object.keys(data.files).sort(), ['/b.md', '/c.md']);

    data = upsertFileAnnotations(data, '/b.md', '/b.md', [], 400, 2);
    assert.deepEqual(Object.keys(data.files), ['/c.md']);

    const parsed = parseReviewStoreData(JSON.parse(JSON.stringify(data)));
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.files['/c.md'].annotations.length, 1);
  });
});

describe('resolveReviewDisplayPath & formatReviewPrompt', () => {
  it('uses workspace-relative path only inside primary folder and handles NFD/NFC & root paths', () => {
    assert.equal(
      resolveReviewDisplayPath('/Users/alice/Vault/specs/auth/plan.md', '/Users/alice/Vault', 'mac'),
      'specs/auth/plan.md',
    );
    // macOS NFD vs NFC safe slicing
    assert.equal(
      resolveReviewDisplayPath('/Users/alice/Cafe\u0301/docs/Plan.md', '/Users/alice/Caf\u00e9', 'mac'),
      'docs/Plan.md',
    );
    // Outside primary workspace (linked source or standalone) stays absolute
    assert.equal(
      resolveReviewDisplayPath('/Users/alice/OtherRepo/README.md', '/Users/alice/Vault', 'mac'),
      '/Users/alice/OtherRepo/README.md',
    );
    // Root folder edge case
    assert.equal(
      resolveReviewDisplayPath('C:\\Docs\\note.md', 'C:\\', 'win'),
      'Docs/note.md',
    );
  });

  it('formats fixed English Markdown sorted by lineStart with stale last and 3-space multiline indent', () => {
    const prompt = formatReviewPrompt([
      {
        id: 's1',
        filePath: '/repo/docs/plan.md',
        lineStart: 5,
        lineEnd: 5,
        quote: 'Old section text',
        quoteTruncated: true,
        comment: 'Verify if still needed.',
        createdAt: 1,
        stale: true,
      },
      {
        id: 'a2',
        filePath: '/repo/docs/plan.md',
        lineStart: 42,
        lineEnd: 45,
        quote: 'Token expiry is 30 days.',
        comment: 'Change to 7 days.',
        createdAt: 2,
      },
      {
        id: 'a1',
        filePath: '/repo/docs/plan.md',
        lineStart: 12,
        lineEnd: 12,
        quote: 'Line A\nLine B',
        comment: 'First instruction\nSecond instruction',
        createdAt: 3,
      },
    ], 'docs/plan.md');

    const expected = [
      'Please address the following comments on `docs/plan.md`:',
      '',
      '1. **Line 12**',
      '   > Line A',
      '   > Line B',
      '   First instruction',
      '   Second instruction',
      '',
      '2. **Lines 42\u201345**',
      '   > Token expiry is 30 days.',
      '   Change to 7 days.',
      '',
      '3. **(Original text changed)**',
      '   > Old section text\u2026',
      '   Verify if still needed.',
    ].join('\n');

    assert.equal(prompt, expected);
  });
});
