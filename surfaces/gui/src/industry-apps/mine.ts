/** Local “my apps” favorites for the industry-apps list (desktop-only). */

export const INDUSTRY_APPS_MINE_CHANGED = "opc:industry-apps-mine-changed";

const STORAGE_KEY = "opc:industry-apps:mine";

function readIds(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

function writeIds(ids: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(INDUSTRY_APPS_MINE_CHANGED));
}

export function listMineAppIds(): string[] {
  return readIds();
}

export function isMineApp(id: string): boolean {
  return readIds().includes(id);
}

export function addMineApp(id: string) {
  const ids = readIds();
  if (ids.includes(id)) return;
  writeIds([...ids, id]);
}

export function removeMineApp(id: string) {
  writeIds(readIds().filter((x) => x !== id));
}

export function toggleMineApp(id: string): boolean {
  const ids = readIds();
  if (ids.includes(id)) {
    writeIds(ids.filter((x) => x !== id));
    return false;
  }
  writeIds([...ids, id]);
  return true;
}
