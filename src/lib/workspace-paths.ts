const WINDOWS_DRIVE_ROOT = /^[a-zA-Z]:$/;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:[/\\]/;

const IGNORED_SCAN_DIRS = new Set([
  'node_modules',
  'target',
  'dist',
  'build',
  'out',
  'coverage',
  '__pycache__',
  'venv',
  'env',
  'vendor',
  'pods',
  'deriveddata',
  'bower_components',
  'jspm_packages',
]);

/** Skip hidden directories and heavy dependency/build directories during workspace folder scanning. */
export function shouldIgnoreDirectory(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith('.')) return true;
  return IGNORED_SCAN_DIRS.has(trimmed.toLowerCase());
}

/**
 * Return the parent directory of a file path across POSIX and Windows formats.
 * Returns null for empty strings, bare filenames, or filesystem roots.
 */
export function parentDirectory(filePath: string): string | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;

  const usesBackslash = trimmed.includes('\\') && !trimmed.includes('/');
  const sep = usesBackslash ? '\\' : '/';

  // Handle UNC paths: \\server\share\dir\file.md
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    const normalized = trimmed.replace(/[\\/]+$/, '');
    const parts = normalized.slice(2).split(/[\\/]/).filter(Boolean);
    if (parts.length <= 2) return null;
    const prefix = usesBackslash ? '\\\\' : '//';
    return prefix + parts.slice(0, -1).join(sep);
  }

  // Strip trailing slashes unless the entire path is just root slashes.
  const withoutTrailing = trimmed.replace(/[\\/]+$/, '');
  if (!withoutTrailing || WINDOWS_DRIVE_ROOT.test(withoutTrailing)) {
    return null;
  }

  const lastSlash = Math.max(withoutTrailing.lastIndexOf('/'), withoutTrailing.lastIndexOf('\\'));
  if (lastSlash === -1) return null;

  if (lastSlash === 0) {
    return withoutTrailing.startsWith('/') ? '/' : '\\';
  }

  const parent = withoutTrailing.slice(0, lastSlash);
  if (WINDOWS_DRIVE_ROOT.test(parent)) {
    return `${parent}${sep}`;
  }
  return parent;
}

/** Normalize slashes and trim trailing slash for cross-platform path comparison. */
export function normalizePathSlashes(path: string): string {
  const unified = path.replace(/\\/g, '/');
  if (unified === '/' || /^[a-zA-Z]:\/$/.test(unified)) return unified;
  return unified.replace(/\/+$/, '');
}

/** Resolve a relative path segment list (supporting `.` and `..`) against a base directory. */
export function resolveNormalizedPath(baseDir: string, relativePath: string): string {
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
    prefix = '';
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

  if (prefix) {
    return stack.length > 0 ? `${prefix}/${stack.join('/')}` : `${prefix}/`;
  }
  return cleanBase.startsWith('/') ? `/${stack.join('/')}` : stack.join('/');
}
