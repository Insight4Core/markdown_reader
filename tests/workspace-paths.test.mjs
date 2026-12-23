import test from 'node:test';
import assert from 'node:assert/strict';
import { parentDirectory, normalizePathSlashes, resolveNormalizedPath, shouldIgnoreDirectory } from '../src/lib/workspace-paths.ts';

test('parentDirectory handles POSIX paths, trailing slashes, and roots', () => {
  assert.equal(parentDirectory('/Users/alice/notes/guide.md'), '/Users/alice/notes');
  assert.equal(parentDirectory('/Users/alice/notes/'), '/Users/alice');
  assert.equal(parentDirectory('/guide.md'), '/');
  assert.equal(parentDirectory('/'), null);
  assert.equal(parentDirectory('guide.md'), null);
  assert.equal(parentDirectory('   '), null);
});

test('parentDirectory handles Windows drive and UNC paths', () => {
  assert.equal(parentDirectory('C:\\Users\\Alice\\Docs\\plan.md'), 'C:\\Users\\Alice\\Docs');
  assert.equal(parentDirectory('C:\\plan.md'), 'C:\\');
  assert.equal(parentDirectory('C:\\'), null);
  assert.equal(parentDirectory('C:/'), null);
  assert.equal(parentDirectory('C:'), null);
  assert.equal(parentDirectory('\\\\fileserver\\vault\\notes\\plan.md'), '\\\\fileserver\\vault\\notes');
  assert.equal(parentDirectory('\\\\fileserver\\vault\\plan.md'), '\\\\fileserver\\vault');
  assert.equal(parentDirectory('\\\\fileserver\\vault'), null);
});

test('resolveNormalizedPath resolves nested and parent segments across platforms', () => {
  assert.equal(normalizePathSlashes('C:\\Notes\\sub\\'), 'C:/Notes/sub');
  assert.equal(resolveNormalizedPath('/kb/guides', '../architecture'), '/kb/architecture');
  assert.equal(resolveNormalizedPath('C:\\kb\\guides', './getting-started'), 'C:/kb/guides/getting-started');
});

test('shouldIgnoreDirectory skips dot-dirs and heavy dependency/build directories', () => {
  assert.equal(shouldIgnoreDirectory('.git'), true);
  assert.equal(shouldIgnoreDirectory('.svelte-kit'), true);
  assert.equal(shouldIgnoreDirectory('node_modules'), true);
  assert.equal(shouldIgnoreDirectory('NODE_MODULES'), true);
  assert.equal(shouldIgnoreDirectory('target'), true);
  assert.equal(shouldIgnoreDirectory('dist'), true);
  assert.equal(shouldIgnoreDirectory('build'), true);
  assert.equal(shouldIgnoreDirectory('__pycache__'), true);
  assert.equal(shouldIgnoreDirectory('docs'), false);
  assert.equal(shouldIgnoreDirectory('guides'), false);
  assert.equal(shouldIgnoreDirectory('screenshots'), false);
});
