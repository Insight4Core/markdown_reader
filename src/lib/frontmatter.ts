export interface FrontmatterEntry {
  key: string;
  label: string;
  value: string;
  values?: string[];
}

export interface DocumentFrontmatter {
  title?: string;
  description?: string;
  date?: string;
  updated?: string;
  author?: string;
  status?: string;
  category?: string;
  tags: string[];
  aliases: string[];
  extra: FrontmatterEntry[];
  hasVisibleMetadata: boolean;
}

export interface FrontmatterParseResult {
  meta: DocumentFrontmatter | null;
  bodyWithPreservedLines: string;
  frontmatterLineCount: number;
}

function stripQuotes(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1).trim();
    }
  }
  return value;
}

function stripUnquotedComment(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    return trimmed;
  }
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && i > 0 && /\s/.test(trimmed[i - 1])) {
      return trimmed.slice(0, i).trim();
    }
  }
  return trimmed;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote && inner[i - 1] !== '\\') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ',') {
      const cleaned = stripQuotes(current);
      if (cleaned) items.push(cleaned);
      current = '';
      continue;
    }
    current += ch;
  }
  const cleaned = stripQuotes(current);
  if (cleaned) items.push(cleaned);
  return items;
}

function deduplicateStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function formatEntryLabel(key: string): string {
  return key.replace(/[_-]+/g, ' ').trim();
}

/**
 * Parse YAML Frontmatter at the top of a Markdown file while preserving the exact
 * number of newlines in `bodyWithPreservedLines` so source line mappings stay aligned.
 */
export function parseFrontmatter(raw: string): FrontmatterParseResult {
  if (!raw) {
    return { meta: null, bodyWithPreservedLines: raw, frontmatterLineCount: 0 };
  }

  const hasBom = raw.startsWith('\uFEFF');
  const source = hasBom ? raw.slice(1) : raw;
  const openMatch = source.match(/^---[ \t]*\r?\n/);
  if (!openMatch) {
    return { meta: null, bodyWithPreservedLines: raw, frontmatterLineCount: 0 };
  }

  const afterOpenOffset = openMatch[0].length;
  const rest = source.slice(afterOpenOffset);
  const closeMatch = rest.match(/^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m);
  if (!closeMatch || closeMatch.index === undefined) {
    return { meta: null, bodyWithPreservedLines: raw, frontmatterLineCount: 0 };
  }

  const yamlBlock = rest.slice(0, closeMatch.index);
  const consumedLength = afterOpenOffset + closeMatch.index + closeMatch[0].length;
  const consumedText = source.slice(0, consumedLength);
  const newlineCount = (consumedText.match(/\n/g) || []).length;
  const bodyWithPreservedLines = '\n'.repeat(newlineCount) + source.slice(consumedLength);

  const parsedMap = new Map<string, { originalKey: string; scalar?: string; list?: string[] }>();
  let currentListKey: string | null = null;
  let skippingBlock = false;

  for (const rawLine of yamlBlock.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const isIndented = /^[ \t]+/.test(rawLine);
    if (isIndented) {
      if (skippingBlock) continue;
      if (currentListKey) {
        const listItemMatch = rawLine.match(/^[ \t]+-[ \t]+(.+)$/);
        if (listItemMatch) {
          const itemValue = stripQuotes(stripUnquotedComment(listItemMatch[1]));
          if (itemValue) {
            const entry = parsedMap.get(currentListKey);
            if (entry?.list) entry.list.push(itemValue);
          }
        }
      }
      continue;
    }

    // Also tolerate zero-indent YAML list items immediately following `key:`.
    if (currentListKey && /^-[ \t]+(.+)$/.test(rawLine)) {
      const listItemMatch = rawLine.match(/^-[ \t]+(.+)$/);
      if (listItemMatch) {
        const itemValue = stripQuotes(stripUnquotedComment(listItemMatch[1]));
        if (itemValue) {
          const entry = parsedMap.get(currentListKey);
          if (entry?.list) entry.list.push(itemValue);
        }
      }
      continue;
    }

    skippingBlock = false;
    currentListKey = null;

    const kvMatch = rawLine.match(/^([A-Za-z0-9_.\-\u4e00-\u9fff]+)[ \t]*:[ \t]*(.*)$/);
    if (!kvMatch) continue;

    const originalKey = kvMatch[1].trim();
    const normKey = originalKey.toLocaleLowerCase();
    const rawValue = stripUnquotedComment(kvMatch[2]);

    if (!rawValue) {
      parsedMap.set(normKey, { originalKey, list: [] });
      currentListKey = normKey;
      continue;
    }

    if (/^[|>][+-]?$/.test(rawValue)) {
      skippingBlock = true;
      continue;
    }

    if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      parsedMap.set(normKey, { originalKey, list: parseInlineArray(rawValue) });
      continue;
    }

    const scalar = stripQuotes(rawValue);
    if (scalar) {
      parsedMap.set(normKey, { originalKey, scalar });
    }
  }

  let title: string | undefined;
  let description: string | undefined;
  let date: string | undefined;
  let updated: string | undefined;
  let author: string | undefined;
  let status: string | undefined;
  let category: string | undefined;
  const tagItems: string[] = [];
  const aliasItems: string[] = [];
  const extra: FrontmatterEntry[] = [];

  for (const [normKey, entry] of parsedMap.entries()) {
    const scalar = entry.scalar;
    const list = entry.list;

    if (normKey === 'title') {
      if (scalar && !title) title = scalar;
      continue;
    }
    if (normKey === 'description' || normKey === 'summary' || normKey === 'subtitle') {
      if (scalar && !description) description = scalar;
      continue;
    }
    if (normKey === 'date' || normKey === 'created' || normKey === 'created_at' || normKey === 'published') {
      if (scalar && !date) date = scalar;
      continue;
    }
    if (normKey === 'updated' || normKey === 'updated_at' || normKey === 'modified' || normKey === 'lastmod') {
      if (scalar && !updated) updated = scalar;
      continue;
    }
    if (normKey === 'author' || normKey === 'authors') {
      const resolved = scalar || (list?.length ? list.join(', ') : '');
      if (resolved && !author) author = resolved;
      continue;
    }
    if (normKey === 'status' || normKey === 'stage') {
      if (scalar && !status) status = scalar;
      continue;
    }
    if (normKey === 'category' || normKey === 'categories') {
      const resolved = scalar || (list?.length ? list.join(' / ') : '');
      if (resolved && !category) category = resolved;
      continue;
    }
    if (normKey === 'tags' || normKey === 'tag' || normKey === 'keywords') {
      if (list) tagItems.push(...list);
      else if (scalar) tagItems.push(...scalar.split(/[,，]/).map(s => s.trim()).filter(Boolean));
      continue;
    }
    if (normKey === 'aliases' || normKey === 'alias') {
      if (list) aliasItems.push(...list);
      else if (scalar) aliasItems.push(...scalar.split(/[,，]/).map(s => s.trim()).filter(Boolean));
      continue;
    }

    if (scalar) {
      extra.push({ key: entry.originalKey, label: formatEntryLabel(entry.originalKey), value: scalar });
    } else if (list && list.length > 0) {
      const deduped = deduplicateStrings(list);
      if (deduped.length > 0) {
        extra.push({
          key: entry.originalKey,
          label: formatEntryLabel(entry.originalKey),
          value: deduped.join(', '),
          values: deduped
        });
      }
    }
  }

  const tags = deduplicateStrings(tagItems);
  const aliases = deduplicateStrings(aliasItems);

  const hasVisibleMetadata = Boolean(
    description || date || updated || author || status || category || tags.length > 0 || aliases.length > 0 || extra.length > 0
  );

  if (!hasVisibleMetadata) {
    return { meta: null, bodyWithPreservedLines, frontmatterLineCount: newlineCount };
  }

  return {
    meta: {
      title,
      description,
      date,
      updated,
      author,
      status,
      category,
      tags,
      aliases,
      extra,
      hasVisibleMetadata
    },
    bodyWithPreservedLines,
    frontmatterLineCount: newlineCount
  };
}
