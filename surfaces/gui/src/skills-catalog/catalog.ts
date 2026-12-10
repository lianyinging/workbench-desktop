/**
 * Admin skill catalog: metadata refresh, click-to-install, revoke on lost access.
 */
import { getAdminBaseUrl } from "../adminPresence";
import { loggedFetch } from "../appRequestLog";
import {
  confirmSkillUpload,
  deleteSkill,
  listSkills,
  renameSkill,
  stageSkillUpload,
  type SkillRow,
} from "../api";
import { getAccessToken } from "../localAuth";
import type {
  SkillCarouselDto,
  SkillCategoryDto,
  SkillPackageDto,
  SkillRemoteDto,
} from "./types";

export const SKILLS_CHANGED = "opc:skills-changed";

const CACHE_KEY = "opc:skills:cache";
const CATEGORY_CACHE_KEY = "opc:skill-categories:cache";
const CAROUSEL_CACHE_KEY = "opc:skill-carousels:cache";
const SHA_CACHE_KEY = "opc:skills:sha";

let remoteCache: SkillRemoteDto[] | null = null;
let loading: Promise<SkillRemoteDto[]> | null = null;
let loadGen = 0;
let categoryCache: SkillCategoryDto[] | null = null;
let categoryLoading: Promise<SkillCategoryDto[]> | null = null;
let categoryLoadGen = 0;
let carouselCache: SkillCarouselDto[] | null = null;
let carouselLoading: Promise<SkillCarouselDto[]> | null = null;
let carouselLoadGen = 0;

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

export function getCachedSkills(): SkillRemoteDto[] | null {
  if (remoteCache) return remoteCache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SkillRemoteDto[];
    if (Array.isArray(parsed)) {
      remoteCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persist(list: SkillRemoteDto[], opts?: { notify?: boolean }) {
  const prev = remoteCache ? JSON.stringify(remoteCache) : null;
  const next = JSON.stringify(list);
  remoteCache = list;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
  // Avoid reload loops: catalog fetch must not always broadcast.
  if (opts?.notify !== false && prev !== next) {
    window.dispatchEvent(new Event(SKILLS_CHANGED));
  }
}

export function readSkillShaCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SHA_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeSkillShaCache(skillKey: string, sha: string) {
  const map = readSkillShaCache();
  map[skillKey] = sha;
  try {
    localStorage.setItem(SHA_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export function clearSkillShaCache(skillKey: string) {
  const map = readSkillShaCache();
  if (!(skillKey in map)) return;
  delete map[skillKey];
  try {
    localStorage.setItem(SHA_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export function getCachedSkillCategories(): SkillCategoryDto[] | null {
  if (categoryCache) return categoryCache;
  try {
    const raw = localStorage.getItem(CATEGORY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SkillCategoryDto[];
    if (Array.isArray(parsed)) {
      categoryCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persistCategories(list: SkillCategoryDto[]) {
  categoryCache = list;
  try {
    localStorage.setItem(CATEGORY_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function mapSkill(raw: Record<string, unknown>): SkillRemoteDto {
  return {
    skillId: typeof raw.skillId === "number" ? raw.skillId : undefined,
    skillKey: String(raw.skillKey || "").trim(),
    name: String(raw.name || raw.skillKey || "").trim(),
    tagline: raw.tagline != null ? String(raw.tagline) : "",
    description: raw.description != null ? String(raw.description) : "",
    icon: raw.icon != null ? String(raw.icon) : "",
    avatar: raw.avatar != null ? String(raw.avatar) : "",
    categoryId: typeof raw.categoryId === "number" ? raw.categoryId : null,
    categoryName: raw.categoryName != null ? String(raw.categoryName) : "",
    version: raw.version != null ? String(raw.version) : "",
    packageSha256: raw.packageSha256 != null ? String(raw.packageSha256) : null,
    packageSize: typeof raw.packageSize === "number" ? raw.packageSize : null,
    hasPackage: Boolean(raw.hasPackage),
    visibility: raw.visibility != null ? String(raw.visibility) : "subscribe",
    accessible: Boolean(raw.accessible),
    sortOrder: typeof raw.sortOrder === "number" ? raw.sortOrder : 0,
    status: raw.status != null ? String(raw.status) : "1",
  };
}

export function loadSkillsCatalog(opts?: { force?: boolean }): Promise<SkillRemoteDto[]> {
  if (!opts?.force && remoteCache) return Promise.resolve(remoteCache);
  if (!opts?.force && loading) return loading;
  const gen = ++loadGen;
  const base = getAdminBaseUrl();
  const token = getAccessToken();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  loading = (async () => {
    try {
      const res = await loggedFetch(`${base}/opc/desktop/skills`, freshGetInit(headers));
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const rows = Array.isArray(json?.data) ? json.data : [];
      const list = rows
        .map((r: Record<string, unknown>) => mapSkill(r || {}))
        .filter((s: SkillRemoteDto) => Boolean(s.skillKey));
      // Metadata refresh only — do not notify (UI already awaits the promise).
      if (gen === loadGen) persist(list, { notify: false });
      return list;
    } catch (err) {
      if (import.meta.env.DEV) console.debug("[skills] catalog load failed", err);
      const cached = getCachedSkills();
      return cached ?? [];
    } finally {
      if (gen === loadGen) loading = null;
    }
  })();
  return loading;
}

export function loadSkillCategories(opts?: { force?: boolean }): Promise<SkillCategoryDto[]> {
  if (!opts?.force && categoryCache) return Promise.resolve(categoryCache);
  if (!opts?.force && categoryLoading) return categoryLoading;
  const gen = ++categoryLoadGen;
  const base = getAdminBaseUrl();
  categoryLoading = (async () => {
    try {
      const res = await loggedFetch(
        `${base}/opc/desktop/skill-categories`,
        freshGetInit({ Accept: "application/json" }),
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const rows = Array.isArray(json?.data) ? json.data : [];
      const list = rows
        .map((r: Record<string, unknown>) => ({
          categoryId: Number(r.categoryId),
          categoryName: String(r.categoryName || ""),
          sortOrder: typeof r.sortOrder === "number" ? r.sortOrder : 0,
          status: r.status != null ? String(r.status) : "1",
        }))
        .filter((c: SkillCategoryDto) => c.categoryId && c.categoryName);
      if (gen === categoryLoadGen) persistCategories(list);
      return list;
    } catch (err) {
      if (import.meta.env.DEV) console.debug("[skills] categories load failed", err);
      return getCachedSkillCategories() ?? [];
    } finally {
      if (gen === categoryLoadGen) categoryLoading = null;
    }
  })();
  return categoryLoading;
}

export function getCachedSkillCarousels(): SkillCarouselDto[] | null {
  if (carouselCache) return carouselCache;
  try {
    const raw = localStorage.getItem(CAROUSEL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SkillCarouselDto[];
    if (Array.isArray(parsed)) {
      carouselCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persistCarousels(list: SkillCarouselDto[]) {
  carouselCache = list;
  try {
    localStorage.setItem(CAROUSEL_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

/** Load enabled shopping-guide cards for the skills page. Soft-fails to cache/empty. */
export function loadSkillCarousels(opts?: { force?: boolean }): Promise<SkillCarouselDto[]> {
  if (!opts?.force && carouselCache) return Promise.resolve(carouselCache);
  if (!opts?.force && carouselLoading) return carouselLoading;
  const gen = ++carouselLoadGen;
  carouselLoading = (async () => {
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      const token = getAccessToken();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await loggedFetch(
        `${getAdminBaseUrl()}/opc/desktop/skill-carousels`,
        freshGetInit(headers),
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const data = (json?.data ?? []) as SkillCarouselDto[];
      const list = Array.isArray(data) ? data : [];
      if (gen !== carouselLoadGen) return carouselCache ?? list;
      persistCarousels(list);
      return list;
    } catch (err) {
      if (import.meta.env.DEV) console.debug("[skills] carousels load failed", err);
      return getCachedSkillCarousels() ?? [];
    } finally {
      if (gen === carouselLoadGen) carouselLoading = null;
    }
  })();
  return carouselLoading;
}

export function isAdminInstalledSkill(row: SkillRow, shaCache?: Record<string, string>): boolean {
  if ((row.source || "").toLowerCase() === "admin") return true;
  const cache = shaCache ?? readSkillShaCache();
  return Boolean(cache[row.name]);
}

export function suggestSkillRename(base: string, taken: Set<string>): string {
  const key = (base || "skill").trim() || "skill";
  const candidates = [`${key}-local`, `${key}-mine`];
  for (const c of candidates) {
    if (!taken.has(c)) return c;
  }
  for (let i = 2; i < 100; i++) {
    const c = `${key}-${i}`;
    if (!taken.has(c)) return c;
  }
  return `${key}-${Date.now()}`;
}

export type InstallSkillResult =
  | { ok: true; name: string }
  | { ok: false; conflict?: true; localName?: string; error: string };

/** Click-to-install; does not auto-bulk sync. */
export async function installAdminSkill(skillKey: string): Promise<InstallSkillResult> {
  const token = getAccessToken();
  if (!token) return { ok: false, error: "未登录" };

  const catalog = getCachedSkills() ?? (await loadSkillsCatalog({ force: true }));
  const item = catalog.find((s) => s.skillKey === skillKey);
  if (!item) return { ok: false, error: "技能不存在" };
  if (!item.accessible) return { ok: false, error: "无权安装该技能" };
  if (!item.hasPackage || !item.packageSha256) return { ok: false, error: "技能包尚未上传" };

  let localRows: SkillRow[] = [];
  try {
    localRows = await listSkills();
  } catch {
    localRows = [];
  }
  const shaCache = readSkillShaCache();
  const existing = localRows.find((s) => s.name === skillKey);
  if (existing && !isAdminInstalledSkill(existing, shaCache)) {
    return {
      ok: false,
      conflict: true,
      localName: existing.name,
      error: `本地已有同名技能「${existing.name}」，请先重命名`,
    };
  }

  // Same admin install with matching sha — noop
  if (existing && shaCache[skillKey] === item.packageSha256) {
    return { ok: true, name: skillKey };
  }

  // Update path: remove previous admin copy then reinstall
  if (existing && isAdminInstalledSkill(existing, shaCache)) {
    await deleteSkill(skillKey);
    clearSkillShaCache(skillKey);
  }

  try {
    const res = await loggedFetch(
      `${getAdminBaseUrl()}/opc/desktop/skills/${encodeURIComponent(skillKey)}/package`,
      {
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      },
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
      throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
    }
    const pkg = (json?.data ?? {}) as SkillPackageDto;
    let zipB64 = (pkg.packageZipBase64 || "").trim();
    // Same data-URL wrapper as coworker packages from admin.
    if (zipB64.startsWith("data:") && zipB64.includes(",")) {
      zipB64 = zipB64.slice(zipB64.indexOf(",") + 1).replace(/\s/g, "");
    }
    if (!zipB64) return { ok: false, error: "技能包为空" };

    const preview = await stageSkillUpload(zipB64, `${skillKey}.zip`);
    if (!preview.ok || !preview.token) {
      return { ok: false, error: preview.error || "预览失败" };
    }
    const confirmed = await confirmSkillUpload(preview.token, "global", undefined, null, "admin");
    if (!confirmed.ok) {
      return { ok: false, error: confirmed.error || "安装失败" };
    }
    writeSkillShaCache(skillKey, item.packageSha256 || pkg.packageSha256 || "");
    window.dispatchEvent(new Event(SKILLS_CHANGED));
    return { ok: true, name: skillKey };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function renameLocalSkillThenInstall(
  localName: string,
  suggestedName: string,
  skillKey: string,
): Promise<InstallSkillResult> {
  const moved = await renameSkill(localName, suggestedName);
  if (!moved.ok) {
    return { ok: false, error: moved.error || "重命名失败" };
  }
  return installAdminSkill(skillKey);
}

/** After catalog refresh: drop admin installs the user can no longer access. */
export async function revokeInaccessibleAdminSkills(): Promise<void> {
  const catalog = getCachedSkills() ?? [];
  const accessible = new Set(
    catalog.filter((c) => c.accessible && c.skillKey).map((c) => c.skillKey),
  );
  const shaCache = readSkillShaCache();
  let local: SkillRow[] = [];
  try {
    local = await listSkills();
  } catch {
    return;
  }
  let revoked = 0;
  for (const row of local) {
    if (!isAdminInstalledSkill(row, shaCache)) continue;
    if (accessible.has(row.name)) continue;
    try {
      await deleteSkill(row.name);
      clearSkillShaCache(row.name);
      revoked += 1;
    } catch (err) {
      if (import.meta.env.DEV) console.debug("[skills] revoke failed", row.name, err);
    }
  }
  if (revoked > 0) {
    window.dispatchEvent(new Event(SKILLS_CHANGED));
  }
}
