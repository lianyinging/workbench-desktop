/**
 * Fetch OPC coworker catalog + sync accessible persona packages into the local engine.
 */
import { getAdminBaseUrl } from "../adminPresence";
import { loggedFetch } from "../appRequestLog";
import {
  deletePersona,
  getPersonasIndex,
  installPersona,
  updatePersona,
  type Persona,
} from "../api";
import { getAccessToken } from "../localAuth";
import type {
  CoworkerCarouselDto,
  CoworkerCategoryDto,
  CoworkerPackageDto,
  CoworkerRemoteDto,
} from "./types";

export const COWORKERS_CHANGED = "opc:coworkers-changed";

const CACHE_KEY = "opc:coworkers:cache";
const CATEGORY_CACHE_KEY = "opc:coworker-categories:cache";
const CAROUSEL_CACHE_KEY = "opc:coworker-carousels:cache";
const SHA_CACHE_KEY = "opc:coworkers:sha";

let remoteCache: CoworkerRemoteDto[] | null = null;
let loading: Promise<CoworkerRemoteDto[]> | null = null;
let loadGen = 0;
let categoryCache: CoworkerCategoryDto[] | null = null;
let categoryLoading: Promise<CoworkerCategoryDto[]> | null = null;
let categoryLoadGen = 0;
let carouselCache: CoworkerCarouselDto[] | null = null;
let carouselLoading: Promise<CoworkerCarouselDto[]> | null = null;
let carouselLoadGen = 0;

/** Avoid serving a stale HTTP/disk cache when entering the coworkers page. */
function freshGetInit(headers: Record<string, string>): RequestInit {
  return {
    headers: {
      ...headers,
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
    },
    cache: "no-store",
  };
}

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

/** Admin may store `data:application/zip;base64,…` — strip before installPersona. */
export function unwrapPackageZipBase64(raw: string): string {
  const s = (raw || "").trim();
  if (s.startsWith("data:") && s.includes(",")) {
    return s.slice(s.indexOf(",") + 1).replace(/\s/g, "");
  }
  return s.replace(/\s/g, "");
}

export function getCachedCoworkerCategories(): CoworkerCategoryDto[] | null {
  if (categoryCache) return categoryCache;
  try {
    const raw = localStorage.getItem(CATEGORY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CoworkerCategoryDto[];
    if (Array.isArray(parsed)) {
      categoryCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persistCategories(list: CoworkerCategoryDto[]) {
  categoryCache = list;
  try {
    localStorage.setItem(CATEGORY_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

/** Load enabled admin categories for coworker-page chips. Soft-fails to cache/empty. */
export function loadCoworkerCategories(opts?: { force?: boolean }): Promise<CoworkerCategoryDto[]> {
  if (categoryLoading && !opts?.force) return categoryLoading;
  const gen = ++categoryLoadGen;
  categoryLoading = (async () => {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const token = getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await loggedFetch(
        `${getAdminBaseUrl()}/opc/desktop/coworker-categories`,
        freshGetInit(headers),
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const data = (json?.data ?? []) as CoworkerCategoryDto[];
      const list = Array.isArray(data) ? data : [];
      if (gen !== categoryLoadGen) return categoryCache ?? list;
      persistCategories(list);
      return list;
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] categories fetch failed", err);
      }
      return getCachedCoworkerCategories() ?? [];
    } finally {
      if (gen === categoryLoadGen) categoryLoading = null;
    }
  })();
  return categoryLoading;
}

export function getCachedCoworkerCarousels(): CoworkerCarouselDto[] | null {
  if (carouselCache) return carouselCache;
  try {
    const raw = localStorage.getItem(CAROUSEL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CoworkerCarouselDto[];
    if (Array.isArray(parsed)) {
      carouselCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persistCarousels(list: CoworkerCarouselDto[]) {
  carouselCache = list;
  try {
    localStorage.setItem(CAROUSEL_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

/** Load enabled shopping-guide cards for the coworkers page. Soft-fails to cache/empty. */
export function loadCoworkerCarousels(opts?: { force?: boolean }): Promise<CoworkerCarouselDto[]> {
  if (carouselLoading && !opts?.force) return carouselLoading;
  const gen = ++carouselLoadGen;
  carouselLoading = (async () => {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const token = getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await loggedFetch(
        `${getAdminBaseUrl()}/opc/desktop/coworker-carousels`,
        freshGetInit(headers),
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const data = (json?.data ?? []) as CoworkerCarouselDto[];
      const list = Array.isArray(data) ? data : [];
      if (gen !== carouselLoadGen) return carouselCache ?? list;
      persistCarousels(list);
      return list;
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] carousels fetch failed", err);
      }
      return getCachedCoworkerCarousels() ?? [];
    } finally {
      if (gen === carouselLoadGen) carouselLoading = null;
    }
  })();
  return carouselLoading;
}

/** Load catalog (startup / login / coworkers page). Soft-fails to cache/empty. */
export function loadCoworkersCatalog(opts?: { force?: boolean }): Promise<CoworkerRemoteDto[]> {
  if (loading && !opts?.force) return loading;
  const gen = ++loadGen;
  loading = (async () => {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const token = getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await loggedFetch(
        `${getAdminBaseUrl()}/opc/desktop/coworkers`,
        freshGetInit(headers),
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const data = (json?.data ?? []) as CoworkerRemoteDto[];
      const list = Array.isArray(data) ? data : [];
      // A newer force-refresh won the race — don't clobber its persist.
      if (gen !== loadGen) return remoteCache ?? list;
      persist(list);
      return list;
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] catalog fetch failed", err);
      }
      return getCachedCoworkers() ?? [];
    } finally {
      if (gen === loadGen) loading = null;
    }
  })();
  return loading;
}

function isWorkerPersona(id: string, team?: string | null, name?: string | null): boolean {
  const t = (team || "").trim().toLowerCase();
  if (t === "worker") return true;
  if (/-worker$/i.test(id)) return true;
  return /(-队友|队友|工人)$/.test((name || "").trim());
}

/** Admin-synced personas should land ready to use (not waiting on consent UI). */
async function ensureAdminPersonaActive(
  key: string,
  installedById: Map<string, Persona>,
): Promise<Map<string, Persona>> {
  const entry = installedById.get(key);
  if (!entry) return installedById;
  // Never auto-enable workers — leads staff them on demand; end users shouldn't land on them.
  if (isWorkerPersona(entry.id, entry.team, entry.name)) return installedById;
  if (entry.enabled && entry.surfaced) return installedById;
  const r = await updatePersona(key, { enabled: true, surfaced: true });
  if (r.personas) return new Map(r.personas.map((p) => [p.id, p]));
  return installedById;
}

function clearShaCacheKey(personaKey: string) {
  const map = readShaCache();
  if (!(personaKey in map)) return;
  delete map[personaKey];
  try {
    localStorage.setItem(SHA_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

/**
 * Admin revoked access (or coworker left the catalog): disable + uninstall the local
 * snapshot so the picker / marketplace stop offering it.
 */
async function revokeAdminPersona(
  key: string,
  installedById: Map<string, Persona>,
): Promise<Map<string, Persona>> {
  const entry = installedById.get(key);
  if (!entry || entry.builtin) return installedById;
  try {
    if (entry.enabled) {
      const off = await updatePersona(key, { enabled: false, surfaced: false });
      if (off.personas) installedById = new Map(off.personas.map((p) => [p.id, p]));
    }
    const del = await deletePersona(key);
    clearShaCacheKey(key);
    if (del.personas) return new Map(del.personas.map((p) => [p.id, p]));
    installedById.delete(key);
  } catch (err) {
    if (import.meta.env.DEV) {
      console.debug("[coworkers] revoke failed", key, err);
    }
  }
  return installedById;
}

/**
 * Make sure one admin coworker is installed + enabled before「问一问」opens a session.
 * Full catalog sync can quietly skip a package; this verifies the persona id is local.
 */
export async function ensureCoworkerReady(
  personaKey: string,
): Promise<{ ok: boolean; error?: string; personas?: Persona[] }> {
  const key = personaKey.trim();
  if (!key) return { ok: false, error: "missing persona" };

  const token = getAccessToken();
  if (!token) return { ok: false, error: "not signed in" };

  await loadCoworkersCatalog({ force: true });
  const remote = (getCachedCoworkers() ?? []).find((c) => c.personaKey === key);
  if (!remote?.accessible) {
    return { ok: false, error: "coworker not accessible" };
  }
  if (!remote.hasPackage || !remote.packageSha256) {
    return { ok: false, error: "coworker package unavailable" };
  }

  try {
    let index = await getPersonasIndex();
    let local = index.personas.find((p) => p.id === key);
    const cachedSha = readShaCache()[key];
    const versionDrift = Boolean(
      local?.version && remote.version && local.version !== remote.version,
    );
    const needInstall = !local || cachedSha !== remote.packageSha256 || versionDrift;

    let personas = index.personas;
    if (needInstall) {
      const res = await loggedFetch(
        `${getAdminBaseUrl()}/opc/desktop/coworkers/${encodeURIComponent(key)}/package`,
        { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const pkg = (json?.data ?? {}) as CoworkerPackageDto;
      const zipB64 = unwrapPackageZipBase64(pkg.packageZipBase64 || "");
      if (!zipB64) {
        return { ok: false, error: "empty coworker package" };
      }

      const installed = await installPersona({ zip_b64: zipB64, filename: `${key}.zip` });
      if (!installed.ok) {
        return { ok: false, error: installed.error || "install failed", personas: installed.personas };
      }
      writeShaCache(key, remote.packageSha256);
      if (installed.personas) personas = installed.personas;
      local = personas.find((p) => p.id === key);
    }

    if (!local) {
      return { ok: false, error: `persona not registered: ${key}`, personas };
    }

    if (!local.enabled || !local.surfaced) {
      const enabled = await updatePersona(key, { enabled: true, surfaced: true });
      if (!enabled.ok) {
        return {
          ok: false,
          error: enabled.error || `could not enable persona: ${key}`,
          personas: enabled.personas || personas,
        };
      }
      personas = enabled.personas || personas;
    }

    return { ok: true, personas };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Install or refresh packages for subscribed coworkers; revoke local copies that lost access. */
export async function syncAccessibleCoworkerPackages(): Promise<void> {
  const token = getAccessToken();
  if (!token) return;

  const catalog = getCachedCoworkers() ?? [];
  const accessibleKeys = new Set(
    catalog
      .filter((c) => c.accessible && c.personaKey)
      .map((c) => c.personaKey.trim()),
  );
  const catalogKeys = new Set(
    catalog.map((c) => (c.personaKey || "").trim()).filter(Boolean),
  );
  // Solo/lead only — workers are team internals; keeping them installed resurfaces
  // 「股票工人」in history/composer. Leads can re-pull when staffing.
  const targets = catalog.filter(
    (c) =>
      c.accessible &&
      c.hasPackage &&
      c.personaKey &&
      c.packageSha256 &&
      !isWorkerPersona(c.personaKey, c.teamRole, c.name),
  );

  let installedById = new Map<string, Persona>();
  try {
    const index = await getPersonasIndex();
    installedById = new Map(index.personas.map((p) => [p.id, p]));
  } catch {
    /* proceed — treat all as missing */
  }

  const shaCache = readShaCache();

  // Drop local admin installs the user can no longer access (or that left the catalog),
  // and always drop worker snapshots so they don't linger after a prior sync.
  // shaCache marks packages we pulled from admin; catalogKeys covers still-listed revoked ones.
  for (const [key, entry] of [...installedById.entries()]) {
    if (entry.builtin) continue;
    const worker = isWorkerPersona(entry.id, entry.team, entry.name);
    const fromAdmin = key in shaCache || catalogKeys.has(key);
    if (!worker && !fromAdmin) continue; // keep manual zip/git installs
    if (!worker && accessibleKeys.has(key)) continue;
    installedById = await revokeAdminPersona(key, installedById);
  }

  for (const item of targets) {
    const key = item.personaKey;
    const wantSha = item.packageSha256!;
    try {
      const local = installedById.get(key);
      const cachedSha = shaCache[key];
      const versionDrift =
        Boolean(local?.version && item.version && local.version !== item.version);
      const need = !local || cachedSha !== wantSha || versionDrift;

      if (need) {
        const res = await loggedFetch(
          `${getAdminBaseUrl()}/opc/desktop/coworkers/${encodeURIComponent(key)}/package`,
          { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } },
        );
        const json = await res.json().catch(() => ({}));
        if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
          throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
        }
        const pkg = (json?.data ?? {}) as CoworkerPackageDto;
        const zipB64 = unwrapPackageZipBase64(pkg.packageZipBase64 || "");
        if (!zipB64) continue;

        const r = await installPersona({ zip_b64: zipB64, filename: `${key}.zip` });
        if (r.ok) {
          writeShaCache(key, wantSha);
          if (r.personas) {
            installedById = new Map(r.personas.map((p) => [p.id, p]));
          }
        }
      }

      installedById = await ensureAdminPersonaActive(key, installedById);
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] package sync failed", key, err);
      }
    }
  }
}