/**
 * Lưu dự án bài đang làm dở trong trình duyệt (IndexedDB) + xuất / nhập file dự án (.json).
 */

import { SongAnalysis } from "../audio/analyzer";
import { TimedLyricLine } from "../audio/chordProParser";

export interface SavedSongProject {
  id: string;
  title: string;
  author: string;
  updatedAt: string;
  rightsConfirmed: boolean;
  transposeSemitones: number;
  sourceMode?: "file" | "link";
  analysis: SongAnalysis;
  timedLines?: TimedLyricLine[];
}

const DB_NAME = "karaoke-guitar-projects-db";
const STORE_NAME = "projects";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveProjectToBrowser(project: SavedSongProject): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(project);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listProjectsFromBrowser(): Promise<SavedSongProject[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const list = (req.result as SavedSongProject[]) || [];
      list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteProjectFromBrowser(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function exportProjectJsonBlob(project: SavedSongProject): Blob {
  return new Blob([JSON.stringify(project, null, 2)], { type: "application/json" });
}

export async function parseImportedProjectJson(file: File): Promise<SavedSongProject> {
  const text = await file.text();
  const parsed = JSON.parse(text) as Partial<SavedSongProject>;
  if (!parsed.analysis || !Array.isArray(parsed.analysis.measures)) {
    throw new Error("File dự án không hợp lệ hoặc thiếu dữ liệu hợp âm.");
  }
  return {
    id: parsed.id || `proj_${Date.now()}`,
    title: parsed.title || file.name.replace(/\.json$/i, ""),
    author: parsed.author || "",
    updatedAt: new Date().toISOString(),
    rightsConfirmed: Boolean(parsed.rightsConfirmed),
    transposeSemitones: typeof parsed.transposeSemitones === "number" ? parsed.transposeSemitones : 0,
    sourceMode: parsed.sourceMode || "file",
    analysis: parsed.analysis,
    timedLines: Array.isArray(parsed.timedLines) ? parsed.timedLines : undefined,
  };
}
