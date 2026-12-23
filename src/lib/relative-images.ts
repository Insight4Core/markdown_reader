import type MarkdownIt from 'markdown-it';

const NON_RELATIVE_IMAGE_RE = /^(?:[a-z][a-z\d+.-]*:|\/\/|\/|#)/i;

/** Returns true when an image src points to a local relative file rather than a URL, data URI, or root path. */
export function isRelativeImageSrc(src: string | null | undefined): boolean {
  const value = src?.trim() || '';
  return Boolean(value) && !NON_RELATIVE_IMAGE_RE.test(value);
}

/** Rewrite raw HTML `<img src="relative/path">` attributes to `data-local-src` so the WebView never fires a 404 HTTP request before Tauri FS loads the image. */
export function deferRelativeHtmlImages(html: string): string {
  if (!/<img\b/i.test(html)) return html;
  return html.replace(/<img\b([^>]*?)>/gi, (_tag, attrs: string) => {
    const rewritten = attrs.replace(
      /(\s|^)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
      (match, lead: string, dquoted?: string, squoted?: string, unquoted?: string) => {
        const value = dquoted ?? squoted ?? unquoted ?? '';
        if (!isRelativeImageSrc(value)) return match;
        const quote = dquoted !== undefined ? '"' : squoted !== undefined ? "'" : '"';
        return `${lead}data-local-src=${quote}${value}${quote}`;
      }
    );
    return `<img${rewritten}>`;
  });
}

/**
 * Markdown-it plugin that moves relative image `src` attributes to `data-local-src` during render.
 * `loadRelativeImages()` subsequently loads those files from disk via Tauri FS without triggering
 * spurious `[404] GET /...` requests against Vite or the Tauri app origin.
 */
export function markdownItDeferLocalImages(md: MarkdownIt): void {
  const defaultImage =
    md.renderer.rules.image ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = token.attrGet('src');
    if (isRelativeImageSrc(src)) {
      token.attrSet('data-local-src', src!);
      const srcIndex = token.attrIndex('src');
      if (srcIndex >= 0 && token.attrs) {
        token.attrs.splice(srcIndex, 1);
      }
    }
    return defaultImage(tokens, idx, options, env, self);
  };

  for (const ruleName of ['html_block', 'html_inline'] as const) {
    const prev = md.renderer.rules[ruleName];
    md.renderer.rules[ruleName] = (tokens, idx, options, env, self) => {
      const rendered = prev ? prev(tokens, idx, options, env, self) : tokens[idx].content;
      return deferRelativeHtmlImages(rendered);
    };
  }
}
