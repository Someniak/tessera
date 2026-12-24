import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { buildRepository } from '../../data/repository.ts';
import { getDeck, resetDecks, storeDeck } from '../../lib/decks.ts';
import { fileImportedSlides } from '../../lib/import.ts';
import { buildWorkspaceZip, mergeWorkspace, readWorkspaceBundle } from '../../lib/workspace.ts';
import { normalizeLibraryCollection } from '../../lib/schema.ts';
import { tagLinksOf, tagSuggestionsOf } from '../../lib/tags.ts';
import {
  deleteSlidesFromLibrary,
  forwardLibraryHistory,
  historyStatusOf,
  restoreTrashEntryInLibrary,
  revertLibraryHistory,
} from '../../lib/trash.ts';

const NOW = '2026-01-01T00:00:00.000Z';

function seed() {
  resetDecks();
  const deck = storeDeck('source.pptx', new ArrayBuffer(16));
  const library = fileImportedSlides(buildRepository(new Date('2026-01-01T00:00:00Z')), {
    slides: [{ title: 'Alpha', body: ['one'] }],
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

  it('round-trips auto-tag settings and keeps existing settings on merge', async () => {
    const { collection } = seed();
    const autoTagSettings = {
      sectionAutoTag: false,
      ignoredSectionNames: ['Untitled', 'Board Pack'],
    };
    const withSettings = { ...collection, autoTagSettings };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(withSettings));
    expect(contents.collection.autoTagSettings).toEqual(autoTagSettings);

    const merged = mergeWorkspace(collection, contents);
    expect(merged.collection.autoTagSettings).toEqual(autoTagSettings);

    const existing = {
      ...collection,
      autoTagSettings: { sectionAutoTag: true, ignoredSectionNames: ['Mine'] },
    };
    const kept = mergeWorkspace(existing, contents);
    expect(kept.collection.autoTagSettings).toEqual(existing.autoTagSettings);

    const normalized = normalizeLibraryCollection({
      ...withSettings,
      autoTagSettings: {
        sectionAutoTag: false,
        ignoredSectionNames: ['  Board   Pack ', 'board pack', '', 7],
      },
    } as unknown as typeof collection);
    expect(normalized.autoTagSettings).toEqual({
      sectionAutoTag: false,
      ignoredSectionNames: ['Board Pack'],
    });
    expect(normalizeLibraryCollection(collection).autoTagSettings).toBeUndefined();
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

  it('round-trips trash and activity, including original decks referenced only by trash', async () => {
    const { deck, collection } = seed();
    const library = collection.libraries[0]!;
    const deleted = deleteSlidesFromLibrary(library, [library.slides[0]!.id], new Date(NOW));
    const labeled = {
      ...deleted.repository,
      activity: (deleted.repository.activity ?? []).map((entry) => ({
        ...entry,
        originDeviceId: 'd1234567890abcdef',
        originDeviceLabel: 'Blue Fox 42',
      })),
    };
    const withTrash = {
      ...collection,
      libraries: [labeled],
    };
    const zip = await buildWorkspaceZip(withTrash);
    const contents = await readWorkspaceBundle(zip);
    expect(contents.decks).toHaveLength(1);
    expect(contents.decks[0]?.id).toBe(deck.id);
    expect(contents.collection.libraries[0]?.trash).toHaveLength(1);
    expect(contents.collection.libraries[0]?.activity?.[0]?.kind).toBe('delete-slide');
    expect(contents.collection.libraries[0]?.activity?.[0]?.originDeviceLabel).toBe(
      'Blue Fox 42',
    );

    const merged = mergeWorkspace(collection, contents);
    const imported = merged.collection.libraries[1]!;
    expect(imported.trash).toHaveLength(1);
    expect(imported.trash?.[0]?.kind).toBe('slide');
    const trashSlide = imported.trash?.[0]?.kind === 'slide' ? imported.trash[0].slide : undefined;
    expect(trashSlide?.id).not.toBe(library.slides[0]!.id);
    expect(trashSlide?.versions[0]?.source?.deckId).not.toBe(deck.id);
    expect(getDeck(trashSlide!.versions[0]!.source!.deckId)).toBeDefined();
    expect(imported.activity?.[0]?.slideId).toBe(trashSlide?.id);
    expect(imported.activity?.[0]?.originDeviceId).toBe('d1234567890abcdef');
    expect(imported.activity?.[0]?.originDeviceLabel).toBe('Blue Fox 42');

    const restored = restoreTrashEntryInLibrary(
      imported,
      imported.trash![0]!.id,
      new Date(NOW),
    );
    expect(restored.repository.slides).toHaveLength(1);
    expect(restored.repository.slides[0]?.id).toBe(trashSlide?.id);

    const status = historyStatusOf(imported);
    expect(status).toMatchObject({ cursor: 1, canRevert: true, canForward: false });
    const reverted = revertLibraryHistory(imported, new Date(NOW));
    expect(reverted.changed).toBe(true);
    expect(reverted.repository.slides).toHaveLength(1);
    expect(reverted.repository.slides[0]?.id).toBe(trashSlide?.id);
    expect(reverted.repository.trash).toBeUndefined();
    const forwarded = forwardLibraryHistory(reverted.repository, new Date(NOW));
    expect(forwarded.repository.slides).toHaveLength(0);
    expect(forwarded.repository.trash).toHaveLength(1);
    expect(forwarded.repository.trash?.[0]?.kind === 'slide' ? forwarded.repository.trash[0].slide.id : undefined).toBe(trashSlide?.id);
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

  it('round-trips tag aliases, provenance, suggestions and dismissals', async () => {
    resetDecks();
    const library = buildRepository(new Date('2026-01-01T00:00:00Z'));
    library.tags = [
      {
        id: 'planning',
        title: 'Planning',
        aliases: ['  Plan ', 'plan', 'Planning'] as unknown as string[],
      },
      { id: 'risk', title: 'Risk', aliases: [] as unknown as string[] },
      { id: 'delivery', title: 'Delivery' },
      { id: 'metrics', title: 'Metrics' },
    ];
    library.slides = [
      {
        id: 'slide-tagged',
        number: 1,
        tagIds: ['planning', 'risk'],
        tagLinks: [
          { tagId: 'planning', source: 'manual' },
          { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
        ],
        tagSuggestions: [
          { tagId: 'metrics', signal: 'divider', score: 0.45, label: 'Metrics' },
          { tagId: 'metrics', signal: 'vocabulary', score: 0.5 },
          { tagId: 'bad', signal: 'nope', score: 0.4 } as never,
        ],
        dismissedTagIds: ['delivery', 'delivery'],
        visual: 'text',
        versions: [
          { version: 1, updatedAt: NOW, title: 'Plan', body: ['one'] },
        ],
      },
      {
        id: 'slide-legacy',
        number: 2,
        tagIds: ['planning'],
        visual: 'text',
        versions: [
          { version: 1, updatedAt: NOW, title: 'Legacy', body: ['two'] },
        ],
      },
    ];
    const collection = { libraries: [library], activeId: library.id };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const readLibrary = contents.collection.libraries[0]!;
    expect(readLibrary.tags[0]?.aliases).toEqual(['Plan']);
    expect(readLibrary.tags[1]).not.toHaveProperty('aliases');
    const tagged = readLibrary.slides[0]!;
    expect(tagLinksOf(tagged)).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);
    expect(tagSuggestionsOf(tagged)).toEqual([
      { tagId: 'metrics', signal: 'vocabulary', score: 0.5 },
    ]);
    expect(tagged.dismissedTagIds).toEqual(['delivery']);
    const legacy = readLibrary.slides[1]!;
    expect(legacy.tagLinks).toBeUndefined();
    expect(tagLinksOf(legacy)).toEqual([{ tagId: 'planning', source: 'manual' }]);

    const merged = mergeWorkspace(collection, contents);
    const imported = merged.collection.libraries[1]!;
    expect(imported.tags[0]?.aliases).toEqual(['Plan']);
    expect(imported.slides[0]?.tagLinks).toEqual([
      { tagId: 'planning', source: 'manual' },
      { tagId: 'risk', source: 'auto', signal: 'section', score: 1 },
    ]);
    expect(imported.slides[0]?.tagSuggestions).toEqual([
      { tagId: 'metrics', signal: 'vocabulary', score: 0.5 },
    ]);
    expect(imported.slides[0]?.dismissedTagIds).toEqual(['delivery']);
  });

  it('round-trips topic signal provenance and labelled topic suggestions', async () => {
    resetDecks();
    const library = buildRepository(new Date('2026-01-01T00:00:00Z'));
    library.tags = [
      { id: 'renewal-playbooks', title: 'Renewal Playbooks' },
      { id: 'ops', title: 'Operations', aliases: ['Runbook'] },
    ];
    library.slides = [
      {
        id: 'slide-topic',
        number: 1,
        tagIds: ['renewal-playbooks'],
        tagLinks: [
          {
            tagId: 'renewal-playbooks',
            source: 'auto',
            signal: 'topic',
            score: 0.8125,
          },
        ],
        tagSuggestions: [
          {
            tagId: 'appendix-notes',
            signal: 'topic',
            score: 0.42,
            label: 'Appendix Notes',
          },
        ],
        visual: 'text',
        versions: [
          { version: 1, updatedAt: NOW, title: 'Renewal Playbooks', body: ['one'] },
        ],
      },
    ];
    const collection = { libraries: [library], activeId: library.id };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const readLibrary = contents.collection.libraries[0]!;
    expect(tagLinksOf(readLibrary.slides[0]!)).toEqual([
      {
        tagId: 'renewal-playbooks',
        source: 'auto',
        signal: 'topic',
        score: 0.8125,
      },
    ]);
    expect(tagSuggestionsOf(readLibrary.slides[0]!)).toEqual([
      {
        tagId: 'appendix-notes',
        signal: 'topic',
        score: 0.42,
        label: 'Appendix Notes',
      },
    ]);

    const merged = mergeWorkspace(collection, contents);
    const imported = merged.collection.libraries[1]!;
    expect(imported.slides[0]?.tagLinks).toEqual([
      {
        tagId: 'renewal-playbooks',
        source: 'auto',
        signal: 'topic',
        score: 0.8125,
      },
    ]);
    expect(imported.slides[0]?.tagSuggestions).toEqual([
      {
        tagId: 'appendix-notes',
        signal: 'topic',
        score: 0.42,
        label: 'Appendix Notes',
      },
    ]);

    const normalized = normalizeLibraryCollection(contents.collection).libraries[0]!;
    expect(tagSuggestionsOf(normalized.slides[0]!)[0]?.label).toBe('Appendix Notes');
  });

  it('normalizes malformed persisted tag metadata safely', () => {
    resetDecks();
    const library = buildRepository(new Date('2026-01-01T00:00:00Z'));
    const malformed = {
      ...library,
      tags: [
        { id: 'risk', title: 'Risk', aliases: 'runbook' },
        { id: 'ops', title: 'Operations', aliases: [' RUNBOOK ', 'runbook', 4] },
      ],
      slides: [
        {
          id: 's1',
          number: 1,
          tagIds: ['risk', 'risk', 7],
          tagLinks: [
            { tagId: 'risk', source: 'mars', signal: 'section', score: 0.9 },
            { tagId: 'risk', source: 'auto', signal: 'section', score: 0.8 },
          ],
          tagSuggestions: [
            { tagId: 'ops', signal: 'vocabulary', score: 0.4 },
            { tagId: 'ops', signal: 'vocabulary', score: 0.6 },
          ],
          dismissedTagIds: ['ops', ' ops ', ''],
          visual: 'text',
          versions: [{ version: 1, updatedAt: NOW, title: 'One', body: ['body'] }],
        },
      ],
    };
    const normalized = normalizeLibraryCollection({
      libraries: [malformed],
      activeId: library.id,
    } as never);
    const outLibrary = normalized.libraries[0]!;
    expect(outLibrary.tags[0]).toEqual({ id: 'risk', title: 'Risk' });
    expect(outLibrary.tags[1]?.aliases).toEqual(['RUNBOOK']);
    const outSlide = outLibrary.slides[0]!;
    expect(outSlide.tagIds).toEqual(['risk']);
    expect(outSlide.tagLinks).toEqual([{ tagId: 'risk', source: 'manual' }]);
    expect(outSlide.tagSuggestions).toBeUndefined();
    expect(outSlide.dismissedTagIds).toEqual(['ops']);
  });

  it('round-trips keep-separate decisions and remaps slide ids on import', async () => {
    resetDecks();
    const library = buildRepository(new Date('2026-01-01T00:00:00Z'));
    library.slides = [
      {
        id: 'slide-a',
        number: 1,
        tagIds: [],
        visual: 'text',
        versions: [{ version: 1, updatedAt: NOW, title: 'Alpha', body: ['one'] }],
      },
      {
        id: 'slide-b',
        number: 2,
        tagIds: [],
        visual: 'text',
        versions: [{ version: 1, updatedAt: NOW, title: 'Beta', body: ['two'] }],
      },
    ];
    library.duplicateExclusions = [{ a: 'slide-b', b: 'slide-a' }];
    const collection = { libraries: [library], activeId: library.id };
    const contents = await readWorkspaceBundle(await buildWorkspaceZip(collection));
    const readLibrary = contents.collection.libraries[0]!;
    expect(readLibrary.duplicateExclusions).toEqual([{ a: 'slide-a', b: 'slide-b' }]);

    const merged = mergeWorkspace(collection, contents);
    const imported = merged.collection.libraries[1]!;
    const importedIds = imported.slides.map((slide) => slide.id);
    expect(importedIds).not.toContain('slide-a');
    expect(importedIds).not.toContain('slide-b');
    expect(imported.duplicateExclusions).toHaveLength(1);
    const pair = imported.duplicateExclusions![0]!;
    expect(new Set([pair.a, pair.b])).toEqual(new Set(importedIds));
    expect(pair.a < pair.b).toBe(true);
  });

  it('normalizes malformed or stale keep-separate pairs and keeps legacy libraries valid', () => {
    resetDecks();
    const library = buildRepository(new Date('2026-01-01T00:00:00Z'));
    const slide = (id: string, number: number) => ({
      id,
      number,
      tagIds: [],
      visual: 'text' as const,
      versions: [{ version: 1, updatedAt: NOW, title: id, body: ['body'] }],
    });
    const malformed = {
      ...library,
      slides: [slide('a', 1), slide('b', 2)],
      duplicateExclusions: [
        { a: 'b', b: 'a' },
        { a: 'a', b: 'a' },
        { a: 'a', b: 'missing' },
        { a: 'a', b: 'b' },
        { a: 1, b: 'a' },
        'nope',
        null,
      ],
    };
    const normalized = normalizeLibraryCollection({
      libraries: [malformed],
      activeId: library.id,
    } as never);
    expect(normalized.libraries[0]?.duplicateExclusions).toEqual([{ a: 'a', b: 'b' }]);

    const legacy = { ...library, slides: [slide('a', 1)] };
    delete (legacy as { duplicateExclusions?: unknown }).duplicateExclusions;
    const legacyNormalized = normalizeLibraryCollection({
      libraries: [legacy],
      activeId: library.id,
    } as never);
    expect(legacyNormalized.libraries[0]).not.toHaveProperty('duplicateExclusions');
    expect(legacyNormalized.libraries[0]?.slides).toHaveLength(1);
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
