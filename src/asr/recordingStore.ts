/** Cất bản thu giọng gần nhất trong IndexedDB để không phải hát lại nếu trang bị đóng. */

export interface VideoSyncPoint {
  rec: number; // giây trong bản thu
  video: number; // giây trong video lúc đó
}

export interface StoredRecording {
  blob: Blob;
  sync: VideoSyncPoint[];
}

function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("karaoke-guitar-recordings", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("last");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("last", mode);
      const req = run(tx.objectStore("last"));
      tx.oncomplete = () => {
        open.result.close();
        resolve(req.result);
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

export async function saveRecording(rec: StoredRecording): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.put(rec, "recording"));
  } catch {
    // Không lưu được (chế độ riêng tư / đầy bộ nhớ) thì vẫn ghi lời bình thường
  }
}

export async function loadRecording(): Promise<StoredRecording | null> {
  try {
    return ((await withStore("readonly", (s) => s.get("recording"))) as StoredRecording) ?? null;
  } catch {
    return null;
  }
}
