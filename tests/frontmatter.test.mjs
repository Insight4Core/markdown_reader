import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter } from '../src/lib/frontmatter.ts';

test('parses standard YAML frontmatter with scalars, inline/multiline arrays, and preserves exact line count', () => {
  const raw = [
    '---',
    'title: "Architecture Overview"',
    'description: Local-first Markdown reader design notes',
    'date: 2026-04-12',
    'updated: 2026-04-18',
    'author: Insight4Core',
    'status: Published # ready',
    'category: Engineering',
    'tags:',
    '  - Rust',
    '  - "Svelte 5"',
    '  - rust',
    'reviewer: Alice',
    '---',
    '# Architecture Overview',
    '',
    'Body paragraph on line 17.'
  ].join('\n');

  const result = parseFrontmatter(raw);
  assert.ok(result.meta);
  assert.equal(result.meta.title, 'Architecture Overview');
  assert.equal(result.meta.description, 'Local-first Markdown reader design notes');
  assert.equal(result.meta.date, '2026-04-12');
  assert.equal(result.meta.updated, '2026-04-18');
  assert.equal(result.meta.author, 'Insight4Core');
  assert.equal(result.meta.status, 'Published');
  assert.equal(result.meta.category, 'Engineering');
  assert.deepEqual(result.meta.tags, ['Rust', 'Svelte 5']);
  assert.deepEqual(result.meta.extra, [{ key: 'reviewer', label: 'reviewer', value: 'Alice' }]);

  // Crucial: source line numbers in the body must stay identical to the raw file.
  const rawLines = raw.split('\n');
  const bodyLines = result.bodyWithPreservedLines.split('\n');
  assert.equal(bodyLines.length, rawLines.length);
  assert.equal(bodyLines[14], '# Architecture Overview');
  assert.equal(bodyLines[16], 'Body paragraph on line 17.');
});

test('supports UTF-8 BOM, inline arrays, ... closing delimiter, and Chinese keys', () => {
  const raw = '\uFEFF---\ntags: [写作, "AI 工作流", local-first]\nsummary: \'Brief note\'\n...\n# Title\n';
  const result = parseFrontmatter(raw);
  assert.ok(result.meta);
  assert.deepEqual(result.meta.tags, ['写作', 'AI 工作流', 'local-first']);
  assert.equal(result.meta.description, 'Brief note');
  assert.equal(result.bodyWithPreservedLines.split('\n')[4], '# Title');
});

test('ignores files without valid frontmatter or with unclosed delimiters', () => {
  const noFm = '# Hello\n\n---\n\nHorizontal rule.';
  const res1 = parseFrontmatter(noFm);
  assert.equal(res1.meta, null);
  assert.equal(res1.bodyWithPreservedLines, noFm);

  const unclosed = '---\ntitle: Unclosed\n# Still body';
  const res2 = parseFrontmatter(unclosed);
  assert.equal(res2.meta, null);
  assert.equal(res2.bodyWithPreservedLines, unclosed);
});

test('gracefully degrades on malformed lines and hides bar when only title exists', () => {
  const onlyTitle = '---\ntitle: Only Title\n# comment\nnot a kv line\n---\n# Only Title\n';
  const res = parseFrontmatter(onlyTitle);
  assert.equal(res.meta, null);
  assert.equal(res.bodyWithPreservedLines.split('\n')[5], '# Only Title');
});
