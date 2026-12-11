import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildRepository } from '../../data/repository.ts';
import { getDeck, resetDecks, storeDeck } from '../../lib/decks.ts';
import { fileImportedSlides } from '../../lib/import.ts';
import { buildWorkspaceZip, mergeWorkspace, readWorkspaceBundle } from '../../lib/workspace.ts';

function seed() {
  resetDecks();
  const deck = storeDeck('source.pptx', new ArrayBuffer(16));
  const library = fileImportedSlides(buildRepository(new Date('2026-01-01T00:00:00Z')), {
    slides: [{ title: 'Alpha', body: ['one'] }],
    position: 'end',
    versioning: 'replace',
    tags: 'unsorted',
    fileName: 'source.pptx',
    deckId: deck.id,
  });
  return { deck, collection: { libraries: [library], activeId: library.id } };
}

describe('workspace bundle', () => {
  it('round-trips the collection and original deck bytes', async () => {
    const { deck, collection } = seed();
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));

    expect(contents.collection.libraries).toHaveLength(1);
    expect(contents.collection.libraries[0]?.name).toBe(collection.libraries[0]?.name);
    expect(contents.decks).toHaveLength(1);
    expect(contents.decks[0]?.bytes.byteLength).toBe(16);
    expect(contents.collection.libraries[0]?.slides[0]?.versions[0]?.source?.deckId).toBe(deck.id);
  });

  it('imports as new libraries with fresh ids and remapped deck pointers', async () => {
    const { deck, collection } = seed();
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const merged = mergeWorkspace(collection, contents);

    expect(merged.addedLibraries).toBe(1);
    expect(merged.addedSlides).toBe(1);
    expect(merged.collection.libraries).toHaveLength(2);

    const imported = merged.collection.libraries[1]!;
    const source = imported.slides[0]!.versions[0]!.source!;
    expect(imported.id).not.toBe(collection.libraries[0]!.id);
    expect(imported.slides[0]!.id).not.toBe(collection.libraries[0]!.slides[0]!.id);
    expect(imported.name).toBe('Main library 2');
    expect(source.deckId).not.toBe(deck.id);
    expect(getDeck(source.deckId)).toBeDefined();
  });

  it('drops source pointers for decks that are not in the store', async () => {
    resetDecks();
    const library = buildRepository(new Date('2026-01-01T00:00:00Z'));
    library.slides = [
      {
        id: 'slide-ghost',
        number: 1,
        tagIds: [],
        visual: 'text',
        versions: [
          {
            version: 1,
            updatedAt: '2026-01-01T00:00:00.000Z',
            title: 'Ghost',
            body: ['one'],
            source: { deckId: 'deck-missing', index: 0 },
          },
        ],
      },
    ];
    const collection = { libraries: [library], activeId: library.id };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));

    expect(contents.decks).toHaveLength(0);
    expect(contents.collection.libraries[0]?.slides[0]?.versions[0]?.source).toBeUndefined();
  });

  it('replaces the untouched default library on a restore', async () => {
    const { collection } = seed();
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const blank = buildRepository(new Date('2026-02-01T00:00:00Z'));
    const merged = mergeWorkspace({ libraries: [blank], activeId: blank.id }, contents);

    expect(merged.collection.libraries).toHaveLength(1);
    expect(merged.collection.libraries[0]?.name).toBe(collection.libraries[0]?.name);
  });

  it('rejects a zip without a manifest', async () => {
    const zip = new JSZip();
    zip.file('readme.txt', 'not a workspace');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    await expect(readWorkspaceBundle(bytes)).rejects.toThrow(/manifest/);
  });

  it('refuses a workspace from a newer app version', async () => {
    const zip = new JSZip();
    zip.file(
      'manifest.json',
      JSON.stringify({ format: 'tessera-workspace', version: 99, exportedAt: '', app: 'Tessera' }),
    );
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    await expect(readWorkspaceBundle(bytes)).rejects.toThrow(/newer version/);
  });
});
