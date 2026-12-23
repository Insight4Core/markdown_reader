import test from 'node:test';
import assert from 'node:assert/strict';
import MarkdownIt from 'markdown-it';
import { isRelativeImageSrc, deferRelativeHtmlImages, markdownItDeferLocalImages } from '../src/lib/relative-images.ts';

test('isRelativeImageSrc classifies local relative paths vs external/data/root URLs', () => {
  assert.equal(isRelativeImageSrc('screenshots/01-intro.png'), true);
  assert.equal(isRelativeImageSrc('./assets/pic.webp'), true);
  assert.equal(isRelativeImageSrc('../shared/diagram.svg'), true);

  assert.equal(isRelativeImageSrc('https://example.com/a.png'), false);
  assert.equal(isRelativeImageSrc('http://example.com/a.png'), false);
  assert.equal(isRelativeImageSrc('data:image/png;base64,AAA'), false);
  assert.equal(isRelativeImageSrc('//cdn.example.com/a.png'), false);
  assert.equal(isRelativeImageSrc('/absolute/path.png'), false);
  assert.equal(isRelativeImageSrc('#anchor'), false);
  assert.equal(isRelativeImageSrc(''), false);
});

test('markdownItDeferLocalImages moves relative Markdown and HTML img src to data-local-src', () => {
  const md = new MarkdownIt({ html: true });
  md.use(markdownItDeferLocalImages);

  const source = [
    '![开场](screenshots/01-intro.png)',
    '![Remote](https://example.com/banner.png)',
    '<img src="./screenshots/02-setup.png" width="400" />',
    '<img src="https://example.com/ok.png" />',
    '',
    '```html',
    '<img src="screenshots/code-sample.png" />',
    '```'
  ].join('\n');

  const html = md.render(source);
  assert.match(html, /data-local-src="screenshots\/01-intro\.png"/);
  assert.doesNotMatch(html, /\ssrc="screenshots\/01-intro\.png"/);
  assert.match(html, /\ssrc="https:\/\/example\.com\/banner\.png"/);
  assert.match(html, /data-local-src="\.\/screenshots\/02-setup\.png"/);
  assert.doesNotMatch(html, /\ssrc="\.\/screenshots\/02-setup\.png"/);
  assert.match(html, /\ssrc="https:\/\/example\.com\/ok\.png"/);
  // Fenced code block stays completely untouched (escaped HTML).
  assert.match(html, /&lt;img src=&quot;screenshots\/code-sample\.png&quot; \/&gt;/);
});

test('deferRelativeHtmlImages preserves non-img markup and single-quoted attributes', () => {
  const out = deferRelativeHtmlImages("<p>Hello <img alt='pic' src='img/a.png'></p>");
  assert.equal(out, "<p>Hello <img alt='pic' data-local-src='img/a.png'></p>");
});
