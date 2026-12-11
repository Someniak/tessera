import type { StoredDeck } from './decks.ts';
import type { LibraryCollection } from './libraries.ts';
import { buildWorkspaceZip } from './workspace-format.ts';

interface Request {
  collection: LibraryCollection;
  decks: StoredDeck[];
}

interface ResponseOk {
  ok: true;
  bytes: Uint8Array;
}

interface ResponseError {
  ok: false;
  message: string;
}

interface WorkerScope {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: ResponseOk | ResponseError, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  void (async () => {
    try {
      const bytes = await buildWorkspaceZip(event.data.collection, event.data.decks);
      scope.postMessage({ ok: true, bytes }, [bytes.buffer as ArrayBuffer]);
    } catch (error) {
      scope.postMessage({
        ok: false,
        message: error instanceof Error ? error.message : 'Workspace zip failed.',
      });
    }
  })();
};
