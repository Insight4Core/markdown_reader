import type MarkdownIt from 'markdown-it';

const MARKDOWN_EXT_RE = /\.(md|markdown|mdx)$/i;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:[/\\]/;
const WINDOWS_DRIVE_ROOT = /^[a-zA-Z]:$/;

function normalizePathSlashes(path: string): string {
  const unified = path.replace(/\\/g, '/');
  if (unified === '/' || /^[a-zA-Z]:\/$/.test(unified)) return unified;
  return unified.replace(/\/+$/, '');
}

function parentDirNormalized(path: string): string | null {
  const norm = normalizePathSlashes(path.trim());
  if (!norm || norm === '/' || WINDOWS_DRIVE_ROOT.test(norm) || /^[a-zA-Z]:\/$/.test(norm)) return null;
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return null;
  if (idx === 0) return '/';
  const parent = norm.slice(0, idx);
  return WINDOWS_DRIVE_ROOT.test(parent) ? `${parent}/` : parent;
}

function resolveNormalizedPath(baseDir: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const cleanBase = normalizePathSlashes(baseDir);
  let prefix = '';
  let baseRest = cleanBase;
  if (cleanBase.startsWith('//')) {
    const parts = cleanBase.slice(2).split('/');
    prefix = `//${parts.slice(0, 2).join('/')}`;
    baseRest = parts.slice(2).join('/');
  } else if (WINDOWS_DRIVE_PREFIX.test(cleanBase) || WINDOWS_DRIVE_ROOT.test(cleanBase)) {
    prefix = cleanBase.slice(0, 2);
    baseRest = cleanBase.slice(2).replace(/^\/+/, '');
  } else if (cleanBase.startsWith('/')) {
    baseRest = cleanBase.slice(1);
  }
  const stack = baseRest ? baseRest.split('/').filter(Boolean) : [];
  for (const segment of cleanRel.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(segment);
    }
  }
  if (prefix) return stack.length > 0 ? `${prefix}/${stack.join('/')}` : `${prefix}/`;
  return cleanBase.startsWith('/') ? `/${stack.join('/')}` : stack.join('/');
}

export interface ParsedWikiLink {
  raw: string;
  target: string;
  fragment?: string;
  alias?: string;
  displayText: string;
}

export type ResolvedWikiLink =
  | { kind: 'anchor'; fragment: string }
  | { kind: 'file'; path: string; fragment?: string }
  | { kind: 'missing'; query: string };

function stripMarkdownExt(name: string): string {
  return name.replace(MARKDOWN_EXT_RE, '');
}

function baseName(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || path;
}

/**
 * Parse the inner text of `[[...]]` into target, optional #fragment, optional |alias, and display text.
 */
export function parseWikiLinkTarget(raw: string): ParsedWikiLink | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const pipeIndex = trimmed.indexOf('|');
  const left = (pipeIndex >= 0 ? trimmed.slice(0, pipeIndex) : trimmed).trim();
  const alias = pipeIndex >= 0 ? trimmed.slice(pipeIndex + 1).trim() : undefined;

  const hashIndex = left.indexOf('#');
  const target = (hashIndex >= 0 ? left.slice(0, hashIndex) : left).trim();
  const fragment = hashIndex >= 0 ? left.slice(hashIndex + 1).trim() : undefined;

  if (!target && !fragment) return null;

  let displayText: string;
  if (alias) {
    displayText = alias;
  } else if (target) {
    const labelTarget = stripMarkdownExt(baseName(target));
    displayText = fragment ? `${labelTarget}#${fragment}` : labelTarget;
  } else {
    displayText = `#${fragment}`;
  }

  return {
    raw: trimmed,
    target,
    fragment: fragment || undefined,
    alias: alias || undefined,
    displayText
  };
}

/**
 * Markdown-it inline plugin that transforms `[[WikiLink]]` syntax into `<a class="md-wikilink">`.
 * Runs before the standard `link` rule (after `backticks`), so fenced/indented code blocks and
 * inline backtick code are automatically ignored, and `![[embed]]` / `\[[escaped]]` are skipped.
 */
export function markdownItWikiLinks(md: MarkdownIt): void {
  md.inline.ruler.before('link', 'wikilinks', (state, silent) => {
    const start = state.pos;
    const max = state.posMax;
    const src = state.src;

    if (start + 4 > max) return false;
    if (src.charCodeAt(start) !== 0x5b || src.charCodeAt(start + 1) !== 0x5b) return false;

    // Skip image/file embeds `![[...]]` and backslash-escaped `\[[...]]`.
    if (start > 0) {
      const prev = src.charCodeAt(start - 1);
      if (prev === 0x21 /* ! */ || prev === 0x5c /* \ */) return false;
    }

    let end = start + 2;
    let found = false;
    while (end + 1 < max) {
      const ch = src.charCodeAt(end);
      if (ch === 0x0a || ch === 0x0d || ch === 0x5b) {
        // Disallow newlines and nested `[` inside a wikilink.
        return false;
      }
      if (ch === 0x5d && src.charCodeAt(end + 1) === 0x5d) {
        found = true;
        break;
      }
      end += 1;
    }

    if (!found) return false;

    const inner = src.slice(start + 2, end);
    const parsed = parseWikiLinkTarget(inner);
    if (!parsed) return false;

    if (!silent) {
      const openToken = state.push('wikilink_open', 'a', 1);
      openToken.attrSet('class', 'md-wikilink');
      openToken.attrSet('data-wikilink', parsed.raw);
      openToken.attrSet(
        'href',
        !parsed.target && parsed.fragment ? `#${encodeURIComponent(parsed.fragment)}` : '#wikilink'
      );

      const textToken = state.push('text', '', 0);
      textToken.content = parsed.displayText;

      state.push('wikilink_close', 'a', -1);
    }

    state.pos = end + 2;
    return true;
  });
}

interface IndexedFile {
  original: string;
  norm: string;
  normLower: string;
  noExtLower: string;
  dirLower: string;
  baseLower: string;
  stemLower: string;
}

function indexFiles(files: string[]): IndexedFile[] {
  return files.map(original => {
    const norm = normalizePathSlashes(original);
    const normLower = norm.toLocaleLowerCase();
    const noExtLower = stripMarkdownExt(normLower);
    const parent = parentDirNormalized(norm);
    const dirLower = parent ? normalizePathSlashes(parent).toLocaleLowerCase() : '';
    const baseLower = baseName(norm).toLocaleLowerCase();
    const stemLower = stripMarkdownExt(baseLower);
    return { original, norm, normLower, noExtLower, dirLower, baseLower, stemLower };
  });
}

/**
 * Resolve a parsed WikiLink against the current file, workspace file list, and source roots.
 */
export function resolveWikiLink(
  parsed: ParsedWikiLink,
  options: {
    currentFilePath: string;
    workspaceFiles: string[];
    sourceRoots: string[];
  }
): ResolvedWikiLink {
  if (!parsed.target) {
    if (parsed.fragment) return { kind: 'anchor', fragment: parsed.fragment };
    return { kind: 'missing', query: parsed.raw };
  }

  const indexed = indexFiles(options.workspaceFiles);
  const currentParent = parentDirNormalized(options.currentFilePath);
  const currentDirLower = currentParent ? normalizePathSlashes(currentParent).toLocaleLowerCase() : '';
  const targetNormalized = parsed.target.replace(/\\/g, '/').trim();
  const hasPathSeparator = targetNormalized.includes('/');
  const hasExplicitExt = MARKDOWN_EXT_RE.test(targetNormalized);

  if (hasPathSeparator) {
    const candidateBases: string[] = [];
    if (currentParent) {
      candidateBases.push(resolveNormalizedPath(currentParent, targetNormalized));
    }
    for (const root of options.sourceRoots) {
      if (root) candidateBases.push(resolveNormalizedPath(root, targetNormalized));
    }

    const candidateSet = new Set(candidateBases.map(c => normalizePathSlashes(c).toLocaleLowerCase()));
    const candidateNoExtSet = new Set(candidateBases.map(c => stripMarkdownExt(normalizePathSlashes(c).toLocaleLowerCase())));

    const exact = indexed.find(item =>
      hasExplicitExt
        ? candidateSet.has(item.normLower)
        : candidateNoExtSet.has(item.noExtLower)
    );
    if (exact) {
      return { kind: 'file', path: exact.original, fragment: parsed.fragment };
    }

    // Suffix match for nested folders (e.g. `[[guides/getting-started]]` -> `/kb/docs/guides/getting-started.md`).
    const cleanSuffix = targetNormalized.replace(/^(?:\.\/|\/)+/, '').toLocaleLowerCase();
    const suffixNoExt = stripMarkdownExt(cleanSuffix);
    const suffixMatches = indexed.filter(item =>
      hasExplicitExt
        ? item.normLower === cleanSuffix || item.normLower.endsWith(`/${cleanSuffix}`)
        : item.noExtLower === suffixNoExt || item.noExtLower.endsWith(`/${suffixNoExt}`)
    );
    if (suffixMatches.length > 0) {
      suffixMatches.sort((a, b) => a.norm.length - b.norm.length || a.normLower.localeCompare(b.normLower));
      return { kind: 'file', path: suffixMatches[0].original, fragment: parsed.fragment };
    }

    return { kind: 'missing', query: parsed.target };
  }

  // Plain note name resolution: same folder > shortest path > lexical order.
  const targetLower = targetNormalized.toLocaleLowerCase();
  const targetStemLower = stripMarkdownExt(targetLower);
  const matches = indexed.filter(item =>
    hasExplicitExt ? item.baseLower === targetLower : item.stemLower === targetStemLower
  );

  if (matches.length === 0) {
    return { kind: 'missing', query: parsed.target };
  }

  matches.sort((a, b) => {
    const aSameDir = a.dirLower === currentDirLower ? 0 : 1;
    const bSameDir = b.dirLower === currentDirLower ? 0 : 1;
    if (aSameDir !== bSameDir) return aSameDir - bSameDir;
    if (a.norm.length !== b.norm.length) return a.norm.length - b.norm.length;
    return a.normLower.localeCompare(b.normLower);
  });

  return { kind: 'file', path: matches[0].original, fragment: parsed.fragment };
}
