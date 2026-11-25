/**
 * Fetch OPC coworker catalog + sync accessible persona packages into the local engine.
 */
import { getAdminBaseUrl } from "../adminPresence";
import { loggedFetch } from "../appRequestLog";
import { getPersonasIndex, installPersona } from "../api";
import { getAccessToken } from "../localAuth";
import type { CoworkerPackageDto, CoworkerRemoteDto } from "./types";

export const COWORKERS_CHANGED = "opc:coworkers-changed";

const CACHE_KEY = "opc:coworkers:cache";
const SHA_CACHE_KEY = "opc:coworkers:sha";

let remoteCache: CoworkerRemoteDto[] | null = null;
let loading: Promise<CoworkerRemoteDto[]> | null = null;

export function getCachedCoworkers(): CoworkerRemoteDto[] | null {
  if (remoteCache) return remoteCache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CoworkerRemoteDto[];
    if (Array.isArray(parsed)) {
      remoteCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persist(list: CoworkerRemoteDto[]) {
  remoteCache = list;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new Event(COWORKERS_CHANGED));
}

function readShaCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SHA_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeShaCache(personaKey: string, sha: string) {
  const map = readShaCache();
  map[personaKey] = sha;
  try {
    localStorage.setItem(SHA_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

/** Load catalog (startup / login / coworkers page). Soft-fails to cache/empty. */
export function loadCoworkersCatalog(opts?: { force?: boolean }): Promise<CoworkerRemoteDto[]> {
  if (loading && !opts?.force) return loading;
  loading = (async () => {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const token = getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await loggedFetch(`${getAdminBaseUrl()}/opc/desktop/coworkers`, { headers });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const data = (json?.data ?? []) as CoworkerRemoteDto[];
      const list = Array.isArray(data) ? data : [];
      persist(list);
      return list;
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] catalog fetch failed", err);
      }
      return getCachedCoworkers() ?? [];
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Install or refresh packages for subscribed coworkers (requires login). */
export async function syncAccessibleCoworkerPackages(): Promise<void> {
  const token = getAccessToken();
  if (!token) return;

  const catalog = getCachedCoworkers() ?? [];
  const targets = catalog.filter(
    (c) => c.accessible && c.hasPackage && c.personaKey && c.packageSha256,
  );
  if (targets.length === 0) return;

  let installedById = new Map<string, { version?: string }>();
  try {
    const index = await getPersonasIndex();
    installedById = new Map(index.personas.map((p) => [p.id, p]));
  } catch {
    /* proceed — treat all as missing */
  }

  const shaCache = readShaCache();

  for (const item of targets) {
    const key = item.personaKey;
    const wantSha = item.packageSha256!;
    try {
      const local = installedById.get(key);
      const cachedSha = shaCache[key];
      const versionDrift =
        Boolean(local?.version && item.version && local.version !== item.version);
      const need = !local || cachedSha !== wantSha || versionDrift;
      if (!need) continue;

      const res = await loggedFetch(
        `${getAdminBaseUrl()}/opc/desktop/coworkers/${encodeURIComponent(key)}/package`,
        { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const pkg = (json?.data ?? {}) as CoworkerPackageDto;
      const zipB64 = pkg.packageZipBase64;
      if (!zipB64) continue;

      const r = await installPersona({ zip_b64: zipB64, filename: `${key}.zip` });
      if (r.ok) {
        writeShaCache(key, wantSha);
        if (r.personas) {
          installedById = new Map(r.personas.map((p) => [p.id, p]));
        }
      }
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] package sync failed", key, err);
      }
    }
  }
}