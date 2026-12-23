import test from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { parseWikiLinkTarget, markdownItWikiLinks, resolveWikiLink } from '../src/lib/wikilinks.ts';

test('parseWikiLinkTarget handles all 6 WikiLink forms', () => {
  assert.deepEqual(parseWikiLinkTarget('Note Name'), {
    raw: 'Note Name',
    target: 'Note Name',
    fragment: undefined,
    alias: undefined,
    displayText: 'Note Name'
  });

  assert.deepEqual(parseWikiLinkTarget('guides/getting-started'), {
    raw: 'guides/getting-started',
    target: 'guides/getting-started',
    fragment: undefined,
    alias: undefined,
    displayText: 'getting-started'
  });

  assert.deepEqual(parseWikiLinkTarget('release-checklist|Release Notes'), {
    raw: 'release-checklist|Release Notes',
    target: 'release-checklist',
    fragment: undefined,
    alias: 'Release Notes',
    displayText: 'Release Notes'
  });

  assert.deepEqual(parseWikiLinkTarget('guides/getting-started#Shortcuts'), {
    raw: 'guides/getting-started#Shortcuts',
    target: 'guides/getting-started',
    fragment: 'Shortcuts',
    alias: undefined,
    displayText: 'getting-started#Shortcuts'
  });

  assert.deepEqual(parseWikiLinkTarget('guides/getting-started#Shortcuts|Quick Keys'), {
    raw: 'guides/getting-started#Shortcuts|Quick Keys',
    target: 'guides/getting-started',
    fragment: 'Shortcuts',
    alias: 'Quick Keys',
    displayText: 'Quick Keys'
  });

  assert.deepEqual(parseWikiLinkTarget('#Summary'), {
    raw: '#Summary',
    target: '',
    fragment: 'Summary',
    alias: undefined,
    displayText: '#Summary'
  });

  assert.equal(parseWikiLinkTarget('   '), null);
  assert.equal(parseWikiLinkTarget('|only alias'), null);
});

test('markdownItWikiLinks renders valid wikilinks and skips code blocks, inline code, and embeds', () => {
  const md = new MarkdownIt();
  md.use(markdownItWikiLinks);

  const source = [
    'See [[architecture-overview]] and [[release-checklist|Release Notes]] and [[#Top]].',
    '',
    'Inline code `[[not-a-link]]` and embed ![[diagram.png]] and escaped \\[[escaped]].',
    '',
    '```markdown',
    '[[fenced-not-a-link]]',
    '```'
  ].join('\n');

  const html = md.render(source);
  assert.match(html, /<a class="md-wikilink" data-wikilink="architecture-overview" href="#wikilink">architecture-overview<\/a>/);
  assert.match(html, /<a class="md-wikilink" data-wikilink="release-checklist\|Release Notes" href="#wikilink">Release Notes<\/a>/);
  assert.match(html, /<a class="md-wikilink" data-wikilink="#Top" href="#Top">#Top<\/a>/);

  assert.match(html, /<code>\[\[not-a-link\]\]<\/code>/);
  assert.doesNotMatch(html, /data-wikilink="not-a-link"/);
  assert.doesNotMatch(html, /data-wikilink="diagram\.png"/);
  assert.doesNotMatch(html, /data-wikilink="escaped"/);
  assert.doesNotMatch(html, /data-wikilink="fenced-not-a-link"/);
});

test('resolveWikiLink resolves anchors, relative/root paths, same-folder priority, shortest path, and missing', () => {
  const workspaceFiles = [
    '/kb/architecture-overview.md',
    '/kb/guides/getting-started.md',
    '/kb/guides/notes.md',
    '/kb/archive/deep/notes.md',
    '/kb/notes.md',
    '/linked/extra.mdx'
  ];
  const sourceRoots = ['/kb', '/linked'];

  // Anchor only
  assert.deepEqual(
    resolveWikiLink(parseWikiLinkTarget('#Intro'), {
      currentFilePath: '/kb/guides/getting-started.md',
      workspaceFiles,
      sourceRoots
    }),
    { kind: 'anchor', fragment: 'Intro' }
  );

  // Path with folder + fragment
  assert.deepEqual(
    resolveWikiLink(parseWikiLinkTarget('guides/getting-started#Shortcuts'), {
      currentFilePath: '/kb/architecture-overview.md',
      workspaceFiles,
      sourceRoots
    }),
    { kind: 'file', path: '/kb/guides/getting-started.md', fragment: 'Shortcuts' }
  );

  // Same-folder priority when duplicate note names exist
  assert.deepEqual(
    resolveWikiLink(parseWikiLinkTarget('notes'), {
      currentFilePath: '/kb/guides/getting-started.md',
      workspaceFiles,
      sourceRoots
    }),
    { kind: 'file', path: '/kb/guides/notes.md', fragment: undefined }
  );

  // Shortest path wins when none is in the same folder
  assert.deepEqual(
    resolveWikiLink(parseWikiLinkTarget('notes'), {
      currentFilePath: '/linked/extra.mdx',
      workspaceFiles,
      sourceRoots
    }),
    { kind: 'file', path: '/kb/notes.md', fragment: undefined }
  );

  // Case-insensitive match and .mdx support
  assert.deepEqual(
    resolveWikiLink(parseWikiLinkTarget('EXTRA'), {
      currentFilePath: '/kb/architecture-overview.md',
      workspaceFiles,
      sourceRoots
    }),
    { kind: 'file', path: '/linked/extra.mdx', fragment: undefined }
  );

  // Missing note
  assert.deepEqual(
    resolveWikiLink(parseWikiLinkTarget('does-not-exist'), {
      currentFilePath: '/kb/architecture-overview.md',
      workspaceFiles,
      sourceRoots
    }),
    { kind: 'missing', query: 'does-not-exist' }
  );
});
