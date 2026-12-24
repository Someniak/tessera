import { describe, expect, it } from 'vitest';
import {
  collectDirectoryPresentations,
  compareFolderPaths,
  filterFolderPresentationPaths,
  isFolderPresentationPath,
  isIgnoredFolderDirectory,
  isIgnoredFolderFile,
  sortFolderFiles,
  type DirectoryHandleLike,
} from '../../lib/folder.ts';

function fileHandle(name: string): DirectoryHandleLike {
  return {
    kind: 'file',
    name,
    async getFile() {
      return new File(['deck'], name);
    },
  };
}

function directoryHandle(name: string, children: DirectoryHandleLike[]): DirectoryHandleLike {
  return {
    kind: 'directory',
    name,
    async *values() {
      for (const child of children) yield child;
    },
  };
}

describe('folder filtering helpers', () => {
  it('recognises hidden and system directories', () => {
    expect(isIgnoredFolderDirectory('.git')).toBe(true);
    expect(isIgnoredFolderDirectory('__MACOSX')).toBe(true);
    expect(isIgnoredFolderDirectory('$RECYCLE.BIN')).toBe(true);
    expect(isIgnoredFolderDirectory('System Volume Information')).toBe(true);
    expect(isIgnoredFolderDirectory('~$temp')).toBe(true);
    expect(isIgnoredFolderDirectory('Slides')).toBe(false);
  });

  it('recognises Office temp lock files', () => {
    expect(isIgnoredFolderFile('~$Deck.pptx')).toBe(true);
    expect(isIgnoredFolderFile('Deck.pptx')).toBe(false);
  });

  it('accepts only non-hidden, non-temp presentations', () => {
    expect(isFolderPresentationPath('Deck.PPTX')).toBe(true);
    expect(isFolderPresentationPath('nested/sub/Deck.pptm')).toBe(true);
    expect(isFolderPresentationPath('nested\\sub\\Deck.pptx')).toBe(true);
    expect(isFolderPresentationPath('.hidden/Deck.pptx')).toBe(false);
    expect(isFolderPresentationPath('__MACOSX/Deck.pptx')).toBe(false);
    expect(isFolderPresentationPath('~$Deck.pptx')).toBe(false);
    expect(isFolderPresentationPath('nested/notes.txt')).toBe(false);
  });

  it('filters and sorts paths deterministically', () => {
    const paths = [
      'z/Deck.pptx',
      'a/Deck.pptm',
      'a/sub/Deck.PPTX',
      'a/notes.txt',
      'a/~$Lock.pptx',
      'a/.hidden/Deck.pptx',
      '__MACOSX/Deck.pptx',
      'a\\sub2\\Deck.pptm',
      'a/Deck.OLD',
    ];
    expect(filterFolderPresentationPaths(paths)).toEqual([
      'a/Deck.pptm',
      'a/sub/Deck.PPTX',
      'a/sub2/Deck.pptm',
      'z/Deck.pptx',
    ]);
  });

  it('compares paths case-insensitively with a stable tie-break', () => {
    expect(compareFolderPaths('A/Deck.pptx', 'a/deck.pptx')).toBeLessThan(0);
    expect(compareFolderPaths('a/Deck.pptx', 'A/Deck.pptx')).toBeGreaterThan(0);
    expect(compareFolderPaths('a/b.pptx', 'a/b.pptx')).toBe(0);
  });

  it('sorts webkitdirectory files using their relative paths', () => {
    const files = [
      { name: 'b.pptx', webkitRelativePath: 'Root/b.pptx' },
      { name: '~$b.pptx', webkitRelativePath: 'Root/~$b.pptx' },
      { name: 'A.PPTM', webkitRelativePath: 'Root/a/A.PPTM' },
      { name: 'a.pptx', webkitRelativePath: 'Root/a.pptx' },
      { name: 'x.txt', webkitRelativePath: 'Root/x.txt' },
      { name: '.DS_Store', webkitRelativePath: 'Root/.DS_Store' },
      { name: 'top.pptx' },
    ];
    expect(sortFolderFiles(files).map((file) => file.name)).toEqual([
      'a.pptx',
      'A.PPTM',
      'b.pptx',
      'top.pptx',
    ]);
  });
});

describe('collectDirectoryPresentations', () => {
  it('walks nested folders while skipping hidden dirs, temp locks and non-presentations', async () => {
    const root = directoryHandle('root', [
      directoryHandle('.hidden', [fileHandle('secret.pptx')]),
      directoryHandle('__MACOSX', [fileHandle('ghost.pptx')]),
      directoryHandle('Session', [
        fileHandle('Alpha.pptx'),
        directoryHandle('nested', [
          fileHandle('Zeta.PPTM'),
          fileHandle('~$Lock.pptx'),
          fileHandle('readme.txt'),
        ]),
      ]),
      fileHandle('Thumbs.db'),
    ]);

    const collected = await collectDirectoryPresentations(root);
    expect(collected.map((entry) => entry.path)).toEqual([
      'Session/Alpha.pptx',
      'Session/nested/Zeta.PPTM',
    ]);
    expect(collected.map((entry) => entry.file.name)).toEqual(['Alpha.pptx', 'Zeta.PPTM']);
  });

  it('supports handles exposing entries() instead of values()', async () => {
    const root: DirectoryHandleLike = {
      kind: 'directory',
      name: 'root',
      async *entries() {
        yield ['file', fileHandle('Deck.pptx')];
      },
    };
    const collected = await collectDirectoryPresentations(root);
    expect(collected.map((entry) => entry.path)).toEqual(['Deck.pptx']);
  });
});
