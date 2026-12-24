import { isPresentationFileName } from './ingest.ts';

/**
 * Folder import helpers.
 *
 * The pure filtering/sorting functions are shared by both the File System
 * Access API traversal and the `<input webkitdirectory>` fallback so both paths
 * collect the same presentations in the same deterministic path order.
 */

export interface FolderFileLike {
  name: string;
  webkitRelativePath?: string | undefined;
}

export interface FolderPresentation {
  /** Slash-separated path relative to the chosen folder. */
  path: string;
  file: File;
}

export interface DirectoryHandleLike {
  kind?: 'file' | 'directory' | string;
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<DirectoryHandleLike>;
  entries?: () => AsyncIterable<[string, DirectoryHandleLike]>;
}

export type ShowDirectoryPicker = (options?: {
  mode?: 'read' | 'readwrite';
}) => Promise<DirectoryHandleLike>;

const SYSTEM_DIRECTORY_NAMES = new Set([
  '__macosx',
  '$recycle.bin',
  'system volume information',
]);

/** Normalises separators and redundant slashes without touching the root name. */
export function normalizeFolderPath(path: string): string {
  const slashed = path.replace(/\\/g, '/');
  const collapsed = slashed.replace(/\/+/g, '/').replace(/^\.\//, '');
  return collapsed.replace(/\/$/, '');
}

export function isIgnoredFolderDirectory(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed === '' || trimmed === '.' || trimmed === '..') return true;
  if (trimmed.startsWith('.')) return true;
  if (trimmed.startsWith('~$')) return true;
  return SYSTEM_DIRECTORY_NAMES.has(trimmed.toLowerCase());
}

export function isIgnoredFolderFile(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed === '') return true;
  if (trimmed.startsWith('~$')) return true;
  return false;
}

/** True for a presentation path that is not hidden, temp or in a system dir. */
export function isFolderPresentationPath(path: string): boolean {
  const segments = normalizeFolderPath(path)
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  if (segments.length === 0) return false;
  const base = segments[segments.length - 1]!;
  const directories = segments.slice(0, -1);
  if (directories.some(isIgnoredFolderDirectory)) return false;
  if (isIgnoredFolderFile(base)) return false;
  return isPresentationFileName(base);
}

/** Case-insensitive lexical path order with a stable case-sensitive tie-break. */
export function compareFolderPaths(a: string, b: string): number {
  const normalizedA = normalizeFolderPath(a);
  const normalizedB = normalizeFolderPath(b);
  const lowerA = normalizedA.toLowerCase();
  const lowerB = normalizedB.toLowerCase();
  if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
  if (normalizedA !== normalizedB) return normalizedA < normalizedB ? -1 : 1;
  return 0;
}

/** Filters and sorts relative presentation paths for folder import. */
export function filterFolderPresentationPaths(paths: readonly string[]): string[] {
  return paths
    .map(normalizeFolderPath)
    .filter(isFolderPresentationPath)
    .sort(compareFolderPaths);
}

/** Filters and sorts files picked through `<input webkitdirectory>`. */
export function sortFolderFiles<T extends FolderFileLike>(files: readonly T[]): T[] {
  return files
    .map((file, index) => ({
      file,
      index,
      path: normalizeFolderPath(file.webkitRelativePath || file.name),
    }))
    .filter(({ path }) => isFolderPresentationPath(path))
    .sort((a, b) => compareFolderPaths(a.path, b.path) || a.index - b.index)
    .map(({ file }) => file);
}

async function entriesOf(handle: DirectoryHandleLike): Promise<DirectoryHandleLike[]> {
  const found: DirectoryHandleLike[] = [];
  if (typeof handle.values === 'function') {
    for await (const entry of handle.values()) found.push(entry);
    return found;
  }
  if (typeof handle.entries === 'function') {
    for await (const [name, entry] of handle.entries()) {
      found.push(entry.name ? entry : { ...entry, name });
    }
  }
  return found;
}

function compareFolderPresentations(a: FolderPresentation, b: FolderPresentation): number {
  return compareFolderPaths(a.path, b.path);
}

/**
 * Recursively collects presentations from a directory handle. Errors bubble to
 * the caller so the UI can report permission failures; cancel happens before
 * this is called.
 */
export async function collectDirectoryPresentations(
  root: DirectoryHandleLike,
): Promise<FolderPresentation[]> {
  const collected: FolderPresentation[] = [];

  const walk = async (handle: DirectoryHandleLike, prefix: string): Promise<void> => {
    const entries = await entriesOf(handle);
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (isIgnoredFolderDirectory(entry.name)) continue;
        await walk(entry, path);
        continue;
      }
      if (isIgnoredFolderFile(entry.name)) continue;
      if (!isFolderPresentationPath(path)) continue;
      if (typeof entry.getFile !== 'function') continue;
      collected.push({ path, file: await entry.getFile() });
    }
  };

  await walk(root, '');
  return collected.sort(compareFolderPresentations);
}

/** Returns the browser's directory picker when available, bound to window. */
export function getDirectoryPicker(): ShowDirectoryPicker | undefined {
  if (typeof window === 'undefined') return undefined;
  const candidate = (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  if (typeof candidate !== 'function') return undefined;
  return candidate.bind(window) as ShowDirectoryPicker;
}
