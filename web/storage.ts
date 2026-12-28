// Keeps the study in the browser's own storage (IndexedDB), so it is still there
// after the page is closed. It stays on this phone and is sent nowhere.

const NAME = 'hazwright-phone';
const STORE = 'study';
const KEY = 'current';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Some private browsing modes never answer, so give up rather than hang.
    setTimeout(() => reject(new Error('Storage did not answer')), 2000);
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const load = () => run<Uint8Array | undefined>('readonly', (store) => store.get(KEY));
export const save = (bytes: Uint8Array) => run('readwrite', (store) => store.put(bytes, KEY));
