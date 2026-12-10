import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  IconCategory2,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDots,
  IconFolder,
  IconMessageCircle,
  IconPencil,
  IconPin,
  IconPlus,
  IconShare,
  IconTrash,
} from "@tabler/icons-react";
import {
  deleteSkill,
  listSkills,
  revealSkill,
  updateSkill,
  type SkillRow,
} from "../api";
import { getAdminBaseUrl } from "../adminPresence";
import { getAccessToken, LOCAL_AUTH_CHANGED } from "../localAuth";
import {
  SKILLS_CHANGED,
  clearSkillShaCache,
  getCachedSkillCarousels,
  getCachedSkillCategories,
  getCachedSkills,
  installAdminSkill,
  isAdminInstalledSkill,
  loadSkillCarousels,
  loadSkillCategories,
  loadSkillsCatalog,
  readSkillShaCache,
  renameLocalSkillThenInstall,
  revokeInaccessibleAdminSkills,
  suggestSkillRename,
  type SkillCarouselDto,
  type SkillRemoteDto,
} from "../skills-catalog";

type PaneView = "market" | "installed";
type MarketSort = "mixed" | "new";
type InstalledOwner = "custom" | "market";

const CAT_ALL = "all";
const GUIDE_VISIBLE = 4;

const TONES = ["#2563eb", "#0f766e", "#7c3aed", "#b45309", "#059669", "#dc2626", "#0284c7", "#9333ea"];

/** WorkBuddy installed-tile: soft pastel plate + accent letter. */
const LETTER_TILES: { bg: string; fg: string }[] = [
  { bg: "#FFF3BF", fg: "#F08C00" },
  { bg: "#D3F9D8", fg: "#2F9E44" },
  { bg: "#D0EBFF", fg: "#1C7ED6" },
  { bg: "#E5DBFF", fg: "#7048E8" },
  { bg: "#FFE3E3", fg: "#E03131" },
  { bg: "#FFE8CC", fg: "#E8590C" },
  { bg: "#C3FAE8", fg: "#0CA678" },
  { bg: "#E7F5FF", fg: "#1971C2" },
];

function toneFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return TONES[h % TONES.length];
}

/** Stable marketplace metrics (same idea as coworker cards). */
function metricFor(id: string, scale = 1): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 33 + id.charCodeAt(i)) >>> 0;
  const n = ((h % 9000) + 1000) * scale;
  if (n >= 10000) return `${(n / 10000).toFixed(2)}w`;
  return n.toLocaleString("en-US");
}

/**
 * Access chip only when the user still needs to act:
 * - login + not signed in →「登录」
 * - subscribe + no entitlement →「订阅」
 * Already logged in (for login skills) / already entitled → no chip.
 */
function accessBadge(
  visibility: string | undefined,
  opts: { loggedIn: boolean; accessible: boolean },
): string | null {
  const v = (visibility || "subscribe").trim().toLowerCase();
  if (v === "login") return opts.loggedIn ? null : "登录";
  if (v === "subscribe") return opts.accessible ? null : "订阅";
  return null;
}

function letterTileFor(id: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return LETTER_TILES[h % LETTER_TILES.length];
}

function skillLetter(title: string, fallbackKey: string): string {
  const raw = (title || fallbackKey || "?").trim();
  const ch = [...raw][0] || "?";
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
}

/** True when the event target is a real text field (keep caret / I-beam there). */
function isTextFieldTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.("input:not([type='checkbox']):not([type='radio']), textarea, [contenteditable='true']"));
}

/**
 * Block press-drag text selection / I-beam (same contract as Sidebar).
 * Checkboxes & buttons still click; only real text fields keep default.
 */
function suppressCardTextGesture(e: ReactMouseEvent | DragEvent) {
  if ("button" in e && e.button !== 0) return;
  if (isTextFieldTarget(e.target)) return;
  e.preventDefault();
  window.getSelection()?.removeAllRanges();
}

function resolveAdminAssetUrl(url?: string | null): string | null {
  const raw = (url || "").trim();
  if (!raw) return null;
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
  const base = getAdminBaseUrl().replace(/\/$/, "");
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return `${base}${path}`;
}

function displayLine(item: SkillRemoteDto): string {
  const tag = (item.tagline || "").trim();
  if (tag) return tag;
  return (item.description || "").trim() || "—";
}

const PIN_KEY = "opc:skills:pinned";

function readPinnedNames(): string[] {
  try {
    const raw = localStorage.getItem(PIN_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function writePinnedNames(names: string[]) {
  try {
    localStorage.setItem(PIN_KEY, JSON.stringify(names));
  } catch {
    /* ignore */
  }
}

export type SkillsMarketPaneProps = {
  query: string;
  /** Controlled market | installed; omit for internal state. */
  view?: PaneView;
  onViewChange?: (view: PaneView) => void;
  onInstalledCount?: (count: number) => void;
  onCreateSkill?: (description: string) => void;
  /** New chat with this skill pinned in the composer (`/skill-name`). */
  onAskSkill?: (skillName: string) => void;
};

/**
 * Skills marketplace — layout mirrors ExpertsPane / MyCoworkersPane
 * (sort + category chips + card grid; installed uses mine-style owner tabs).
 */
export function SkillsMarketPane({
  query,
  view: viewProp,
  onViewChange,
  onInstalledCount,
  onAskSkill,
}: SkillsMarketPaneProps) {
  const { t } = useTranslation();
  const [viewInternal, setViewInternal] = useState<PaneView>("market");
  const view = viewProp ?? viewInternal;
  const setView = (next: PaneView) => {
    onViewChange?.(next);
    if (viewProp === undefined) setViewInternal(next);
  };
  const [catalog, setCatalog] = useState<SkillRemoteDto[]>(() => getCachedSkills() ?? []);
  const [categories, setCategories] = useState(() => getCachedSkillCategories() ?? []);
  const [carousels, setCarousels] = useState<SkillCarouselDto[]>(
    () => getCachedSkillCarousels() ?? [],
  );
  const [localSkills, setLocalSkills] = useState<SkillRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<string>(CAT_ALL);
  const [sort, setSort] = useState<MarketSort>("mixed");
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    skillKey: string;
    localName: string;
    suggested: string;
  } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busyBatch, setBusyBatch] = useState(false);
  /** Skill names currently calling deleteSkill (overlay). */
  const [uninstalling, setUninstalling] = useState<Set<string>>(() => new Set());
  /** Skill names fading out after successful uninstall. */
  const [exiting, setExiting] = useState<Set<string>>(() => new Set());
  const [installedOwner, setInstalledOwner] = useState<InstalledOwner>("market");
  const [pinnedNames, setPinnedNames] = useState<string[]>(() => readPinnedNames());
  const [editRow, setEditRow] = useState<SkillRow | null>(null);
  const [loggedIn, setLoggedIn] = useState(() => Boolean(getAccessToken()));

  useEffect(() => {
    const sync = () => setLoggedIn(Boolean(getAccessToken()));
    sync();
    window.addEventListener(LOCAL_AUTH_CHANGED, sync);
    return () => window.removeEventListener(LOCAL_AUTH_CHANGED, sync);
  }, []);

  const chipScrollRef = useRef<HTMLDivElement | null>(null);
  const [chipOverflow, setChipOverflow] = useState({ left: false, right: false });
  /** Root of market / installed pane (for layout); gesture block is document-capture. */
  const paneRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const inSkillsChrome = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      return Boolean(
        el?.closest?.(
          '[data-testid="skills-market-pane"], [data-testid="skills-market-installed"], .skills-chrome-card, [data-skills-scroll], [data-skills-body]',
        ),
      );
    };
    let pressArmed = false;
    const armPress = () => {
      if (pressArmed) return;
      pressArmed = true;
      document.documentElement.classList.add("skills-press-no-caret");
    };
    const disarmPress = () => {
      if (!pressArmed) return;
      pressArmed = false;
      document.documentElement.classList.remove("skills-press-no-caret");
      window.getSelection()?.removeAllRanges();
    };
    const blockSelect = (e: Event) => {
      if (!inSkillsChrome(e.target)) return;
      if (isTextFieldTarget(e.target)) return;
      e.preventDefault();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (!inSkillsChrome(e.target)) return;
      if (isTextFieldTarget(e.target)) return;
      armPress();
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
    };
    // Capture on document — installed/market early-return remounts must not miss the bind.
    document.addEventListener("selectstart", blockSelect, true);
    document.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", disarmPress, true);
    window.addEventListener("blur", disarmPress);
    return () => {
      document.removeEventListener("selectstart", blockSelect, true);
      document.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", disarmPress, true);
      window.removeEventListener("blur", disarmPress);
      disarmPress();
    };
  }, []);

  const shaCache = useMemo(() => readSkillShaCache(), [localSkills, catalog]);

  const reloadLocal = useCallback(async () => {
    try {
      const rows = await listSkills();
      setLocalSkills(rows);
    } catch {
      setLocalSkills([]);
    }
  }, []);

  const reloadAll = useCallback(
    async (opts?: { silent?: boolean; force?: boolean }) => {
      if (!opts?.silent) setLoading(true);
      try {
        const force = opts?.force !== false;
        const [list, cats, cards] = await Promise.all([
          loadSkillsCatalog({ force }),
          loadSkillCategories({ force }),
          loadSkillCarousels({ force }),
        ]);
        setCatalog(Array.isArray(list) ? list : getCachedSkills() ?? []);
        setCategories(Array.isArray(cats) ? cats : getCachedSkillCategories() ?? []);
        setCarousels(Array.isArray(cards) ? cards : getCachedSkillCarousels() ?? []);
        if (force) {
          await revokeInaccessibleAdminSkills();
        }
        await reloadLocal();
      } catch {
        setCatalog(getCachedSkills() ?? []);
        setCategories(getCachedSkillCategories() ?? []);
        setCarousels(getCachedSkillCarousels() ?? []);
        await reloadLocal();
      } finally {
        setLoading(false);
      }
    },
    [reloadLocal],
  );

  useEffect(() => {
    void reloadAll({ silent: true, force: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onInstalledCount?.(localSkills.length);
  }, [localSkills.length, onInstalledCount]);

  useEffect(() => {
    const onChange = () => {
      setCatalog(getCachedSkills() ?? []);
      setCategories(getCachedSkillCategories() ?? []);
      setCarousels(getCachedSkillCarousels() ?? []);
      void reloadLocal();
    };
    window.addEventListener(SKILLS_CHANGED, onChange);
    return () => window.removeEventListener(SKILLS_CHANGED, onChange);
  }, [reloadLocal]);

  useEffect(() => {
    if (view !== "market") return;
    setBatchMode(false);
    setSelected(new Set());
  }, [view]);

  const installedSet = useMemo(() => new Set(localSkills.map((s) => s.name)), [localSkills]);
  const takenNames = useMemo(() => new Set(localSkills.map((s) => s.name)), [localSkills]);

  const catalogByKey = useMemo(() => {
    const map = new Map<string, SkillRemoteDto>();
    for (const item of catalog) {
      if (item.skillKey) map.set(item.skillKey, item);
    }
    return map;
  }, [catalog]);

  const categoryTags = useMemo(() => {
    const admin = [...categories]
      .filter((c) => c.categoryName?.trim())
      .sort(
        (a, b) =>
          (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
          a.categoryId - b.categoryId ||
          a.categoryName.localeCompare(b.categoryName),
      )
      .map((c) => ({ key: String(c.categoryId), label: c.categoryName.trim() }));
    return [{ key: CAT_ALL, label: t("coworker_kit.tag_all", { defaultValue: "全部" }) }, ...admin];
  }, [categories, t]);

  useEffect(() => {
    if (!categoryTags.some((x) => x.key === category)) setCategory(CAT_ALL);
  }, [categoryTags, category]);

  const marketFiltered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = catalog.filter((item) => {
      if (!item.skillKey) return false;
      if (category !== CAT_ALL && String(item.categoryId ?? "") !== category) return false;
      if (!q) return true;
      const hay = [item.name, item.skillKey, item.tagline, item.description, item.categoryName]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
    if (sort === "mixed") {
      list = [...list].sort(
        (a, b) =>
          Number(b.accessible) - Number(a.accessible) ||
          (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
          (a.name || "").localeCompare(b.name || "") ||
          a.skillKey.localeCompare(b.skillKey),
      );
    } else {
      list = [...list].sort(
        (a, b) =>
          (b.skillId ?? 0) - (a.skillId ?? 0) || a.skillKey.localeCompare(b.skillKey),
      );
    }
    return list;
  }, [catalog, query, category, sort]);

  const customSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return localSkills.filter((s) => {
      if (isAdminInstalledSkill(s, shaCache)) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q);
    });
  }, [localSkills, shaCache, query]);

  const marketInstalled = useMemo(() => {
    const q = query.trim().toLowerCase();
    return localSkills.filter((s) => {
      if (!isAdminInstalledSkill(s, shaCache)) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || (s.description || "").toLowerCase().includes(q);
    });
  }, [localSkills, shaCache, query]);

  const updateChipOverflow = () => {
    const el = chipScrollRef.current;
    if (!el) {
      setChipOverflow({ left: false, right: false });
      return;
    }
    const max = el.scrollWidth - el.clientWidth;
    setChipOverflow({
      left: el.scrollLeft > 2,
      right: max > 2 && el.scrollLeft < max - 2,
    });
  };

  const scrollChips = (dir: -1 | 1) => {
    const el = chipScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(180, Math.floor(el.clientWidth * 0.6)), behavior: "smooth" });
  };

  useEffect(() => {
    if (view !== "market") return;
    const el = chipScrollRef.current;
    if (!el) return;
    const measure = () => requestAnimationFrame(() => updateChipOverflow());
    measure();
    const onScroll = () => updateChipOverflow();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [view, categoryTags]);

  const runInstall = async (skillKey: string, renameFrom?: string, renameTo?: string) => {
    setInstallingKey(skillKey);
    try {
      const res =
        renameFrom && renameTo
          ? await renameLocalSkillThenInstall(renameFrom, renameTo, skillKey)
          : await installAdminSkill(skillKey);
      if (res.ok) {
        setConflict(null);
        await reloadLocal();
        return;
      }
      if (res.conflict && res.localName) {
        const suggested = suggestSkillRename(skillKey, takenNames);
        setConflict({ skillKey, localName: res.localName, suggested });
        return;
      }
      if (import.meta.env.DEV) console.debug("[skills] install failed", res.error);
    } finally {
      setInstallingKey(null);
    }
  };

  const toggleSkill = async (row: SkillRow, enabled: boolean) => {
    const res = await updateSkill(row.name, { enabled });
    if (res.ok) await reloadLocal();
  };

  const uninstallSkills = async (names: string[]) => {
    const targets = names.filter(Boolean);
    if (targets.length === 0) return;
    const EXIT_MS = 220;
    setUninstalling((prev) => {
      const next = new Set(prev);
      for (const n of targets) next.add(n);
      return next;
    });
    setBusyBatch(true);

    const succeeded: string[] = [];
    for (const name of targets) {
      const row = localSkills.find((s) => s.name === name);
      try {
        const res = await deleteSkill(name);
        if (res.ok) {
          succeeded.push(name);
          if (row && isAdminInstalledSkill(row, shaCache)) clearSkillShaCache(name);
        } else {
          setUninstalling((prev) => {
            const next = new Set(prev);
            next.delete(name);
            return next;
          });
        }
      } catch {
        setUninstalling((prev) => {
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
      }
    }

    if (succeeded.length > 0) {
      setExiting((prev) => {
        const next = new Set(prev);
        for (const n of succeeded) next.add(n);
        return next;
      });
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, EXIT_MS);
      });
      setPinnedNames((prev) => {
        const drop = new Set(succeeded);
        const next = prev.filter((n) => !drop.has(n));
        writePinnedNames(next);
        return next;
      });
      setSelected((prev) => {
        const next = new Set(prev);
        for (const n of succeeded) next.delete(n);
        return next;
      });
      await reloadLocal();
    }

    setUninstalling((prev) => {
      const next = new Set(prev);
      for (const n of targets) next.delete(n);
      return next;
    });
    setExiting((prev) => {
      const next = new Set(prev);
      for (const n of succeeded) next.delete(n);
      return next;
    });
    setBusyBatch(false);
  };

  const batchToggle = (enable: boolean) => {
    const names = [...selected];
    if (names.length === 0) return;
    setBusyBatch(true);
    void Promise.all(names.map((name) => updateSkill(name, { enabled: enable })))
      .then(() => reloadLocal())
      .finally(() => setBusyBatch(false));
  };

  const toggleSelect = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const togglePin = (name: string) => {
    setPinnedNames((prev) => {
      const next = prev.includes(name) ? prev.filter((n) => n !== name) : [name, ...prev.filter((n) => n !== name)];
      writePinnedNames(next);
      return next;
    });
  };

  const sortPinned = (rows: SkillRow[]) => {
    const rank = new Map(pinnedNames.map((n, i) => [n, i]));
    return [...rows].sort((a, b) => {
      const ai = rank.has(a.name) ? rank.get(a.name)! : Number.MAX_SAFE_INTEGER;
      const bi = rank.has(b.name) ? rank.get(b.name)! : Number.MAX_SAFE_INTEGER;
      return ai - bi || a.name.localeCompare(b.name);
    });
  };

  if (view === "installed") {
    const shown = sortPinned(installedOwner === "custom" ? customSkills : marketInstalled);
    const emptyTitle =
      installedOwner === "custom"
        ? t("coworker_kit.skills_empty_custom_title", { defaultValue: "还没有自定义技能" })
        : t("coworker_kit.skills_empty_market_title", { defaultValue: "还没有从市场安装的技能" });
    const emptySub =
      installedOwner === "custom"
        ? t("coworker_kit.skills_empty_custom_sub", {
            defaultValue: "可通过「添加技能」新建或导入本机 zip",
          })
        : t("coworker_kit.skills_empty_market_sub", {
            defaultValue: "去技能市场挑选并安装",
          });

    return (
      <section
        ref={paneRef}
        data-testid="skills-market-installed"
        className="min-h-full select-none cursor-default [&_button]:cursor-pointer"
        onMouseDown={suppressCardTextGesture}
        onDragStart={suppressCardTextGesture}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div className="flex items-center gap-5 text-body">
            <button
              type="button"
              className={
                "pb-1 border-b-2 transition-colors " +
                (installedOwner === "custom"
                  ? "border-ink text-ink font-semibold"
                  : "border-transparent text-muted hover:text-ink")
              }
              data-testid="skills-installed-tab-custom"
              onClick={() => {
                setInstalledOwner("custom");
                setSelected(new Set());
              }}
            >
              {t("coworker_kit.skills_section_custom", { defaultValue: "用户自定义" })} (
              {customSkills.length})
            </button>
            <button
              type="button"
              className={
                "pb-1 border-b-2 transition-colors " +
                (installedOwner === "market"
                  ? "border-ink text-ink font-semibold"
                  : "border-transparent text-muted hover:text-ink")
              }
              data-testid="skills-installed-tab-market"
              onClick={() => {
                setInstalledOwner("market");
                setSelected(new Set());
              }}
            >
              {t("coworker_kit.skills_section_market", { defaultValue: "来自市场" })} (
              {marketInstalled.length})
            </button>
          </div>
          <div className="flex items-center gap-2">
            {batchMode && selected.size > 0 ? (
              <>
                <button
                  type="button"
                  className="text-ui px-3 py-1.5 rounded-lg border border-line bg-panel hover:bg-paper disabled:opacity-40"
                  disabled={busyBatch}
                  onClick={() => batchToggle(true)}
                >
                  {t("coworker_kit.batch_enable", { defaultValue: "开启" })}
                </button>
                <button
                  type="button"
                  className="text-ui px-3 py-1.5 rounded-lg border border-line bg-panel hover:bg-paper disabled:opacity-40"
                  disabled={busyBatch}
                  onClick={() => batchToggle(false)}
                >
                  {t("coworker_kit.batch_disable", { defaultValue: "关闭" })}
                </button>
                <button
                  type="button"
                  className="text-ui px-3 py-1.5 rounded-lg border border-danger/40 text-danger hover:bg-danger/5 disabled:opacity-40"
                  disabled={busyBatch}
                  onClick={() => void uninstallSkills([...selected])}
                >
                  {t("coworker_kit.batch_uninstall", { defaultValue: "卸载" })}
                </button>
              </>
            ) : null}
            {batchMode && shown.length > 0 ? (
              <button
                type="button"
                className="text-ui text-accent"
                onClick={() => setSelected(new Set(shown.map((r) => r.name)))}
              >
                {t("coworker_kit.select_all", { defaultValue: "全选" })}
              </button>
            ) : null}
            <button
              type="button"
              className="h-8 inline-flex items-center px-3.5 rounded-full border border-line bg-panel text-body text-ink hover:bg-paper"
              data-testid="skills-market-batch-toggle"
              onClick={() => {
                setBatchMode((v) => !v);
                setSelected(new Set());
              }}
            >
              {batchMode
                ? t("coworker_kit.batch_cancel", { defaultValue: "取消批量管理" })
                : t("coworker_kit.batch_manage", { defaultValue: "批量管理" })}
            </button>
          </div>
        </div>

        {loading && localSkills.length === 0 ? (
          <div className="text-ui text-muted py-10 text-center">{t("coworker_kit.loading")}</div>
        ) : shown.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center py-16 px-4 text-center"
            data-testid="skills-installed-empty"
          >
            <div
              className="w-16 h-16 rounded-full border border-line bg-paper grid place-items-center text-faint mb-4"
              aria-hidden
            >
              <IconCategory2 size={28} stroke={1.4} />
            </div>
            <div className="text-heading font-semibold text-ink">{emptyTitle}</div>
            <p className="text-ui text-muted mt-1.5 max-w-sm">{emptySub}</p>
            {installedOwner === "market" ? (
              <button
                type="button"
                className="mt-5 h-9 inline-flex items-center gap-1.5 px-4 rounded-full bg-ink text-white text-body hover:opacity-90"
                data-testid="skills-installed-discover"
                onClick={() => setView("market")}
              >
                <IconPlus size={16} stroke={1.8} aria-hidden />
                {t("coworker_kit.mine_discover", { defaultValue: "去发现" })}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(280px,1fr))]">
            {shown.map((row) => {
              const remote = catalogByKey.get(row.name);
              return (
                <InstalledSkillCard
                  key={row.name}
                  row={row}
                  displayName={remote?.name?.trim() || undefined}
                  /** Prefer admin catalog Chinese copy; local SKILL.md is often English upstream. */
                  blurb={
                    (remote?.tagline || remote?.description || row.description || "").trim() ||
                    undefined
                  }
                  avatarUrl={resolveAdminAssetUrl(remote?.avatar)}
                  batchMode={batchMode}
                  selected={selected.has(row.name)}
                  pinned={pinnedNames.includes(row.name)}
                  uninstalling={uninstalling.has(row.name)}
                  exiting={exiting.has(row.name)}
                  onToggleSelect={() => toggleSelect(row.name)}
                  onToggleEnabled={(en) => void toggleSkill(row, en)}
                  onAsk={() => onAskSkill?.(row.name)}
                  onEdit={() => setEditRow(row)}
                  onTogglePin={() => togglePin(row.name)}
                  onReveal={() => void revealSkill(row.name)}
                  onShare={() => {
                    const title = (remote?.name?.trim() || row.name).trim();
                    const blurb = (remote?.tagline || remote?.description || row.description || "").trim();
                    const text = blurb ? `${title}\n/${row.name}\n${blurb}` : `${title}\n/${row.name}`;
                    void navigator.clipboard?.writeText(text).catch(() => undefined);
                  }}
                  onUninstall={() => void uninstallSkills([row.name])}
                />
              );
            })}
          </div>
        )}
        {editRow ? (
          <EditSkillModal
            row={editRow}
            onClose={() => setEditRow(null)}
            onSaved={async () => {
              setEditRow(null);
              await reloadLocal();
            }}
          />
        ) : null}
      </section>
    );
  }

  return (
    <section
      ref={paneRef}
      data-testid="skills-market-pane"
      className="min-h-full select-none cursor-default [&_button]:cursor-pointer"
      onMouseDown={suppressCardTextGesture}
      onDragStart={suppressCardTextGesture}
    >
      {carousels.length > 0 ? (
        <SkillGuideStrip
          cards={carousels}
          installedSet={installedSet}
          installingKey={installingKey}
          onPickSkill={(skillKey) => {
            if (installedSet.has(skillKey)) return;
            void runInstall(skillKey);
          }}
        />
      ) : null}

      {/* Same chrome as ExpertsPane: sort right, then category chip scroller. */}
      <div className="flex items-center justify-end mb-2 min-w-0">
        <SortPills
          value={sort}
          options={[
            ["mixed", "coworker_kit.sort_mixed"],
            ["new", "coworker_kit.sort_new"],
          ]}
          onChange={setSort}
        />
      </div>
      <div className="relative mb-4 min-w-0">
        <div ref={chipScrollRef} className="overflow-x-auto coworker-kit-chip-scroll">
          <div className="flex items-center gap-1.5 w-max px-0.5">
            {categoryTags.map((item) => (
              <Chip
                key={item.key}
                active={category === item.key}
                onClick={() => setCategory(item.key)}
                label={item.label}
              />
            ))}
          </div>
        </div>
        {chipOverflow.left ? (
          <>
            <div className="coworker-kit-scroll-fade coworker-kit-scroll-fade--left" aria-hidden />
            <button
              type="button"
              className="coworker-kit-scroll-arrow coworker-kit-scroll-arrow--left"
              aria-label="scroll categories left"
              onClick={() => scrollChips(-1)}
            >
              <IconChevronLeft size={12} stroke={2} />
            </button>
          </>
        ) : null}
        {chipOverflow.right ? (
          <>
            <div className="coworker-kit-scroll-fade coworker-kit-scroll-fade--right" aria-hidden />
            <button
              type="button"
              className="coworker-kit-scroll-arrow coworker-kit-scroll-arrow--right"
              aria-label="scroll categories right"
              onClick={() => scrollChips(1)}
            >
              <IconChevronRight size={12} stroke={2} />
            </button>
          </>
        ) : null}
      </div>

      {loading && catalog.length === 0 ? (
        <div className="text-ui text-muted py-10 text-center">{t("coworker_kit.loading")}</div>
      ) : marketFiltered.length === 0 ? (
        <div className="rounded-xl2 border border-line bg-panel px-5 py-10 text-center text-muted text-ui">
          {t("coworker_kit.empty_skills")}
        </div>
      ) : (
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(280px,1fr))]">
          {marketFiltered.map((item) => (
            <MarketSkillCard
              key={item.skillKey}
              item={item}
              loggedIn={loggedIn}
              installed={installedSet.has(item.skillKey)}
              installing={installingKey === item.skillKey}
              onInstall={() => void runInstall(item.skillKey)}
            />
          ))}
        </div>
      )}

      {conflict ? (
        <ConflictModal
          skillKey={conflict.skillKey}
          localName={conflict.localName}
          suggested={conflict.suggested}
          busy={installingKey === conflict.skillKey}
          onCancel={() => setConflict(null)}
          onConfirm={() =>
            void runInstall(conflict.skillKey, conflict.localName, conflict.suggested)
          }
        />
      ) : null}
    </section>
  );
}

function SkillGuideStrip({
  cards,
  installedSet,
  installingKey,
  onPickSkill,
}: {
  cards: SkillCarouselDto[];
  installedSet: Set<string>;
  installingKey: string | null;
  onPickSkill: (skillKey: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = () => {
    const el = scrollRef.current;
    if (!el) {
      setOverflow({ left: false, right: false });
      return;
    }
    const max = el.scrollWidth - el.clientWidth;
    setOverflow({
      left: el.scrollLeft > 2,
      right: max > 2 && el.scrollLeft < max - 2,
    });
  };

  const scrollByDir = (dir: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({
      left: dir * Math.max(180, Math.floor(el.clientWidth / GUIDE_VISIBLE)),
      behavior: "smooth",
    });
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => requestAnimationFrame(() => updateOverflow());
    measure();
    el.addEventListener("scroll", updateOverflow, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      el.removeEventListener("scroll", updateOverflow);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [cards]);

  const trackWidth =
    cards.length <= GUIDE_VISIBLE ? "100%" : `${(cards.length / GUIDE_VISIBLE) * 100}%`;

  return (
    <div className="relative mb-4 min-w-0" data-testid="skills-guide-strip">
      <div ref={scrollRef} className="overflow-x-auto coworker-kit-chip-scroll">
        <div className="flex gap-3" style={{ width: trackWidth }}>
          {cards.map((card) => {
            const tone = card.themeColor?.trim() || toneFor(String(card.carouselId));
            const cover = resolveAdminAssetUrl(card.coverUrl);
            const items = (card.items || []).filter((it) => it.skillKey).slice(0, 3);
            return (
              <article
                key={card.carouselId}
                className="skills-chrome-card coworker-guide-card min-w-0 flex-1 rounded-xl2 border border-line bg-panel overflow-hidden select-none cursor-default"
              >
                <div
                  className="relative h-[96px] bg-cover bg-center"
                  style={{
                    backgroundColor: tone,
                    backgroundImage: cover ? `url(${cover})` : undefined,
                  }}
                >
                  <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-black/5 to-transparent" />
                  <h3 className="absolute left-3 bottom-2.5 right-3 text-body font-semibold text-white truncate drop-shadow">
                    {card.title}
                  </h3>
                </div>
                <ul className="px-3 py-2.5 space-y-1.5">
                  {items.length === 0 ? (
                    <li className="text-ui text-faint py-1">暂无入口</li>
                  ) : (
                    items.map((it) => {
                      const label = it.displayName?.trim() || it.skillKey;
                      const installed = installedSet.has(it.skillKey);
                      const busy = installingKey === it.skillKey;
                      const locked = it.accessible === false;
                      return (
                        <li key={`${card.carouselId}-${it.skillKey}`}>
                          <button
                            type="button"
                            className={
                              "w-full text-left text-ui inline-flex items-center justify-between gap-2 rounded-md px-1 py-0.5 text-ink disabled:opacity-50 " +
                              (installed
                                ? "skills-cursor-default"
                                : "hover:bg-chromeHover")
                            }
                            disabled={busy || locked || installed}
                            title={
                              locked
                                ? `${label}（待订阅）`
                                : installed
                                  ? `${label}（已安装）`
                                  : label
                            }
                            onClick={() => onPickSkill(it.skillKey)}
                          >
                            <span className="truncate">{label}</span>
                            {installed ? (
                              <IconCheck size={14} stroke={2} className="shrink-0 text-ok" />
                            ) : busy ? (
                              <span className="waiting-spinner scale-50 shrink-0" aria-hidden />
                            ) : (
                              <IconChevronRight
                                size={14}
                                stroke={1.8}
                                className="shrink-0 text-faint"
                              />
                            )}
                          </button>
                        </li>
                      );
                    })
                  )}
                </ul>
              </article>
            );
          })}
        </div>
      </div>
      {overflow.left ? (
        <>
          <div className="coworker-kit-scroll-fade coworker-kit-scroll-fade--left" aria-hidden />
          <button
            type="button"
            className="coworker-kit-scroll-arrow coworker-kit-scroll-arrow--left"
            aria-label="scroll guide left"
            onClick={() => scrollByDir(-1)}
          >
            <IconChevronLeft size={12} stroke={2} />
          </button>
        </>
      ) : null}
      {overflow.right ? (
        <>
          <div className="coworker-kit-scroll-fade coworker-kit-scroll-fade--right" aria-hidden />
          <button
            type="button"
            className="coworker-kit-scroll-arrow coworker-kit-scroll-arrow--right"
            aria-label="scroll guide right"
            onClick={() => scrollByDir(1)}
          >
            <IconChevronRight size={12} stroke={2} />
          </button>
        </>
      ) : null}
    </div>
  );
}

function MarketSkillCard({
  item,
  loggedIn,
  installed,
  installing,
  onInstall,
}: {
  item: SkillRemoteDto;
  loggedIn: boolean;
  installed: boolean;
  installing: boolean;
  onInstall: () => void;
}) {
  const { t } = useTranslation();
  const avatar = resolveAdminAssetUrl(item.avatar);
  const label = (item.name || item.skillKey).trim();
  const blurb = displayLine(item);
  const badgeLabel = accessBadge(item.visibility, {
    loggedIn,
    accessible: item.accessible !== false,
  });
  const uses = metricFor(item.skillKey, 1);
  const installs = metricFor(`${item.skillKey}:install`, 1);
  const disabled = !item.accessible || !item.hasPackage || installing;
  const tip = !item.accessible
    ? t("coworker_kit.skill_no_access", { defaultValue: "管理员尚未开通该技能" })
    : !item.hasPackage
      ? t("coworker_kit.skill_no_package", { defaultValue: "技能包尚未上传" })
      : undefined;

  return (
    <article
      className="skills-chrome-card rounded-2xl border border-[#EBEBEB] bg-white px-3.5 py-3.5 flex gap-3 select-none cursor-default [&_button]:cursor-pointer [&_button:disabled]:cursor-not-allowed transition-[box-shadow,border-color] hover:border-[#E0E0E0] hover:shadow-[0_8px_24px_rgba(0,0,0,0.08)]"
      data-testid={`skills-market-card-${item.skillKey}`}
      onMouseDown={suppressCardTextGesture}
      onDragStart={suppressCardTextGesture}
    >
      {avatar ? (
        <img
          src={avatar}
          alt=""
          className="w-12 h-12 rounded-[12px] shrink-0 object-cover"
          draggable={false}
        />
      ) : (
        <div
          className="w-12 h-12 rounded-[12px] shrink-0 grid place-items-center text-white text-[18px] font-semibold"
          style={{ background: toneFor(item.skillKey) }}
          aria-hidden
        >
          {skillLetter(label, item.skillKey)}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-[#1a1a1a] truncate leading-snug">{label}</div>
            <div className="mt-1 flex items-center gap-1.5 min-w-0">
              {badgeLabel ? (
                <span className="shrink-0 inline-flex items-center justify-center h-[18px] text-[11px] leading-none px-[7px] rounded-full font-normal tracking-tight bg-[#FCEED0] text-[#4A453C]">
                  {badgeLabel}
                </span>
              ) : null}
              <p className="text-[13px] text-[#595959] truncate leading-snug min-w-0" title={blurb}>
                {blurb}
              </p>
            </div>
          </div>
          <div className="skills-card-actions shrink-0">
            {installed ? (
              <span
                className="skills-cursor-default w-7 h-7 rounded-lg grid place-items-center bg-[#E8F8F2] text-[#00C29A]"
                title={t("coworker_kit.installed", { defaultValue: "已安装" })}
                aria-label={t("coworker_kit.installed", { defaultValue: "已安装" })}
              >
                <IconCheck size={15} stroke={2.2} aria-hidden />
              </span>
            ) : (
              <button
                type="button"
                className="w-7 h-7 rounded-lg grid place-items-center bg-[#F0F0F0] text-[#1a1a1a] hover:bg-[#E8E8E8] disabled:opacity-40 disabled:cursor-not-allowed"
                disabled={disabled}
                title={tip}
                aria-label={
                  installing
                    ? t("coworker_kit.installing", { defaultValue: "正在安装" })
                    : t("skills.add_skill")
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onInstall();
                }}
              >
                {installing ? (
                  <span className="waiting-spinner scale-75" aria-hidden />
                ) : (
                  <IconPlus size={15} stroke={2.2} />
                )}
              </button>
            )}
          </div>
        </div>
        <div className="mt-2 flex items-center gap-4 text-[12px] text-[#737373]">
          <span>
            {uses} {t("coworker_kit.skill_uses", { defaultValue: "次使用" })}
          </span>
          <span>
            {installs} {t("coworker_kit.skill_installs", { defaultValue: "人安装" })}
          </span>
        </div>
      </div>
    </article>
  );
}

function InstalledSkillCard({
  row,
  displayName,
  blurb,
  avatarUrl,
  batchMode,
  selected,
  pinned,
  uninstalling,
  exiting,
  onToggleSelect,
  onToggleEnabled,
  onAsk,
  onEdit,
  onTogglePin,
  onReveal,
  onShare,
  onUninstall,
}: {
  row: SkillRow;
  displayName?: string;
  blurb?: string;
  avatarUrl?: string | null;
  batchMode: boolean;
  selected: boolean;
  pinned: boolean;
  uninstalling: boolean;
  exiting: boolean;
  onToggleSelect: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onAsk: () => void;
  onEdit: () => void;
  onTogglePin: () => void;
  onReveal: () => void;
  onShare: () => void;
  onUninstall: () => void;
}) {
  const { t } = useTranslation();
  const title = (displayName || row.name).trim();
  const subtitle = (blurb || row.description || "").trim();
  /** Fallback letter tile when catalog has no avatar (skill key initial). */
  const letter = skillLetter(row.name, row.name);
  const tile = letterTileFor(row.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [shareHint, setShareHint] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const busy = uninstalling || exiting;

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (busy) setMenuOpen(false);
  }, [busy]);

  const runMenu = (fn: () => void) => {
    setMenuOpen(false);
    fn();
  };

  return (
    <article
      className={
        "skills-chrome-card group rounded-2xl border border-[#EBEBEB] bg-white px-3.5 py-3.5 flex items-start gap-3 relative select-none cursor-default [&_button]:cursor-pointer transition-[box-shadow,border-color,opacity,transform] duration-200 ease-out " +
        (exiting ? "opacity-0 -translate-y-1.5 pointer-events-none " : "") +
        (menuOpen
          ? "z-20 border-[#E0E0E0] shadow-[0_8px_24px_rgba(0,0,0,0.08)]"
          : busy
            ? ""
            : "hover:border-[#E0E0E0] hover:shadow-[0_8px_24px_rgba(0,0,0,0.08)]")
      }
      aria-busy={uninstalling || undefined}
      data-testid={`skills-installed-card-${row.name}`}
      onMouseDown={suppressCardTextGesture}
      onDragStart={suppressCardTextGesture}
    >
      {batchMode ? (
        <input
          type="checkbox"
          className="shrink-0 mt-1.5"
          checked={selected}
          disabled={busy}
          onChange={onToggleSelect}
          aria-label={title}
        />
      ) : null}
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt=""
          className="w-12 h-12 rounded-[12px] shrink-0 object-cover"
          draggable={false}
        />
      ) : (
        <div
          className="w-12 h-12 rounded-[12px] shrink-0 grid place-items-center text-[18px] font-semibold leading-none"
          style={{ background: tile.bg, color: tile.fg }}
          aria-hidden
        >
          {letter}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 min-w-0">
          <div className="min-w-0 flex-1 flex items-center gap-1 overflow-hidden">
            <div className="text-[15px] font-semibold text-[#1a1a1a] truncate leading-snug">{title}</div>
            {pinned ? (
              <IconPin size={14} stroke={1.8} className="shrink-0 text-[#00C29A]" aria-hidden />
            ) : null}
          </div>
          {!batchMode ? (
            <div
              className={
                "skills-card-actions shrink-0 flex items-center gap-1.5 " + (busy ? "opacity-40" : "")
              }
            >
              <div
                className={
                  "skills-more-wrap relative transition-opacity " +
                  (busy
                    ? "opacity-0"
                    : menuOpen
                      ? "is-open opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus-within:opacity-100")
                }
                ref={menuRef}
              >
                <button
                  type="button"
                  className={
                    "w-7 h-7 rounded-lg grid place-items-center transition-colors " +
                    (menuOpen
                      ? "bg-[#E8E8E8] text-[#1a1a1a]"
                      : "bg-[#EFEFEF] text-[#333] hover:bg-[#E8E8E8] hover:text-[#1a1a1a]")
                  }
                  aria-label={t("coworker_kit.more_actions", { defaultValue: "更多" })}
                  aria-expanded={menuOpen}
                  disabled={busy}
                  data-testid={`skills-installed-menu-${row.name}`}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <IconDots size={15} stroke={2} />
                </button>
                {menuOpen ? (
                  <div
                    className="absolute right-0 top-[calc(100%+6px)] z-50 w-[158px] py-1.5 rounded-xl bg-white border border-[#EFEFEF] shadow-[0_8px_28px_rgba(0,0,0,0.12)]"
                    role="menu"
                  >
                    <InstalledMenuItem
                      icon={<IconMessageCircle size={16} stroke={1.6} />}
                      label={t("coworker_kit.skill_go_chat", { defaultValue: "去对话" })}
                      onClick={() => runMenu(onAsk)}
                    />
                    <InstalledMenuItem
                      icon={<IconPencil size={16} stroke={1.6} />}
                      label={t("coworker_kit.skill_edit", { defaultValue: "编辑" })}
                      onClick={() => runMenu(onEdit)}
                    />
                    <InstalledMenuItem
                      icon={<IconPin size={16} stroke={1.6} />}
                      label={
                        pinned
                          ? t("coworker_kit.skill_unpin", { defaultValue: "取消置顶" })
                          : t("coworker_kit.skill_pin", { defaultValue: "置顶" })
                      }
                      onClick={() => runMenu(onTogglePin)}
                    />
                    <InstalledMenuItem
                      icon={<IconFolder size={16} stroke={1.6} />}
                      label={t("coworker_kit.skill_open_folder", { defaultValue: "打开文件夹" })}
                      onClick={() => runMenu(onReveal)}
                    />
                    <InstalledMenuItem
                      icon={<IconShare size={16} stroke={1.6} />}
                      label={t("coworker_kit.skill_share", { defaultValue: "分享" })}
                      onClick={() =>
                        runMenu(() => {
                          onShare();
                          setShareHint(true);
                          window.setTimeout(() => setShareHint(false), 1800);
                        })
                      }
                    />
                    <InstalledMenuItem
                      icon={<IconTrash size={16} stroke={1.6} />}
                      label={t("coworker_kit.uninstall_skill", { defaultValue: "卸载" })}
                      danger
                      onClick={() => runMenu(onUninstall)}
                    />
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={row.enabled}
                aria-label={t("coworker_kit.toggle_skill", { defaultValue: "启用技能" })}
                disabled={busy}
                className={
                  "relative w-9 h-5 rounded-full transition-colors disabled:cursor-not-allowed " +
                  (row.enabled ? "bg-[#00C29A]" : "bg-[#D9D9D9]")
                }
                onClick={() => onToggleEnabled(!row.enabled)}
              >
                <span
                  className={
                    "absolute top-[2px] w-4 h-4 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.18)] transition-transform " +
                    (row.enabled ? "left-[18px]" : "left-[2px]")
                  }
                />
              </button>
            </div>
          ) : null}
        </div>
        <p
          className="mt-1 text-[13px] text-[#595959] truncate leading-snug"
          title={subtitle || undefined}
        >
          {subtitle || t("coworker_kit.no_tagline")}
        </p>
        {shareHint ? (
          <p className="text-[12px] text-[#00C29A] mt-0.5">
            {t("coworker_kit.skill_share_copied", { defaultValue: "已复制到剪贴板" })}
          </p>
        ) : null}
      </div>
      {uninstalling && !exiting ? (
        <div
          className="absolute inset-0 z-10 rounded-2xl bg-white/72 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2"
          data-skills-overlay=""
          data-testid={`skills-installed-uninstalling-${row.name}`}
        >
          <span className="waiting-spinner scale-75" aria-hidden />
          <span className="text-[12px] text-[#595959]">
            {t("coworker_kit.skill_uninstalling", { defaultValue: "正在卸载" })}
          </span>
        </div>
      ) : null}
    </article>
  );
}

function InstalledMenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={
        "w-full flex items-center gap-2.5 px-3.5 py-[9px] text-[13px] text-left hover:bg-[#F7F7F7] " +
        (danger ? "text-[#FF4D4F]" : "text-[#1a1a1a]")
      }
      onClick={onClick}
    >
      <span className={"shrink-0 " + (danger ? "" : "text-[#595959]")}>{icon}</span>
      <span>{label}</span>
    </button>
  );
}

function EditSkillModal({
  row,
  onClose,
  onSaved,
}: {
  row: SkillRow;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [description, setDescription] = useState(row.description || "");
  const [instructions, setInstructions] = useState(row.instructions || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await updateSkill(row.name, {
        description: description.trim(),
        instructions: instructions.trim(),
      });
      if (!res.ok) {
        setError(res.error || t("coworker_kit.skill_edit_failed", { defaultValue: "保存失败" }));
        return;
      }
      await onSaved();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" data-testid="skills-edit-modal">
      <div className="absolute inset-0 bg-black/30" onClick={() => (!busy ? onClose() : undefined)} />
      <div className="absolute left-1/2 top-[12%] -translate-x-1/2 w-[520px] max-w-[calc(100vw-2rem)] max-h-[80vh] overflow-y-auto rounded-2xl border border-line bg-panel p-5 shadow-2xl">
        <h3 className="text-body font-semibold text-ink">
          {t("coworker_kit.skill_edit_title", { defaultValue: "编辑技能" })}
        </h3>
        <p className="text-ui text-muted mt-1 truncate">/{row.name}</p>
        <label className="block mt-4 text-ui text-muted" htmlFor="skill-edit-desc">
          {t("skills.description_label", { defaultValue: "描述" })}
        </label>
        <input
          id="skill-edit-desc"
          className="mt-1 w-full rounded-lg border border-line bg-paper px-3 py-2 text-body text-ink"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <label className="block mt-3 text-ui text-muted" htmlFor="skill-edit-instructions">
          {t("skills.instructions_label", { defaultValue: "指令" })}
        </label>
        <textarea
          id="skill-edit-instructions"
          className="mt-1 w-full min-h-[220px] rounded-lg border border-line bg-paper px-3 py-2 text-body text-ink font-mono leading-relaxed"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
        {error ? <p className="mt-2 text-ui text-danger">{error}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            className="text-ui px-3 py-2 rounded-lg border border-line bg-panel"
            onClick={onClose}
            disabled={busy}
          >
            {t("common.cancel", { defaultValue: "取消" })}
          </button>
          <button
            type="button"
            className="text-ui px-3 py-2 rounded-lg bg-ink text-white disabled:opacity-40"
            disabled={busy || !instructions.trim()}
            onClick={() => void save()}
          >
            {t("common.save", { defaultValue: "保存" })}
          </button>
        </div>
      </div>
    </div>
  );
}

function ConflictModal({
  skillKey,
  localName,
  suggested,
  busy,
  onCancel,
  onConfirm,
}: {
  skillKey: string;
  localName: string;
  suggested: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/30" onClick={onCancel} />
      <div className="absolute left-1/2 top-[20%] -translate-x-1/2 w-[400px] max-w-[calc(100vw-2rem)] rounded-2xl border border-line bg-panel p-5 shadow-2xl">
        <h3 className="text-body font-semibold text-ink">
          {t("coworker_kit.skill_conflict_title", { defaultValue: "与系统技能冲突" })}
        </h3>
        <p className="text-ui text-muted mt-2 leading-relaxed">
          {t("coworker_kit.skill_conflict_body", {
            defaultValue:
              "本地已有同名技能「{{local}}」。建议重命名为「{{suggested}}」后安装「{{skill}}」。",
            local: localName,
            suggested,
            skill: skillKey,
          })}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            className="text-ui px-3 py-2 rounded-lg border border-line bg-panel"
            onClick={onCancel}
            disabled={busy}
          >
            {t("common.cancel", { defaultValue: "取消" })}
          </button>
          <button
            type="button"
            className="text-ui px-3 py-2 rounded-lg bg-ink text-white disabled:opacity-40"
            disabled={busy}
            onClick={onConfirm}
          >
            {t("coworker_kit.rename_and_install", { defaultValue: "重命名并安装" })}
          </button>
        </div>
      </div>
    </div>
  );
}

function Chip({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      className={
        "shrink-0 h-8 inline-flex items-center px-3 rounded-full text-ui border whitespace-nowrap " +
        (active
          ? "bg-chromeHover border-lineStrong text-ink font-medium"
          : "bg-transparent border-transparent text-muted hover:text-ink")
      }
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function SortPills<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="inline-flex items-center h-8 rounded-lg border border-line bg-panel p-0.5 text-ui shrink-0">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          className={
            "h-full inline-flex items-center px-3 rounded-md " +
            (value === key ? "bg-chromeHover text-ink font-medium" : "text-muted hover:text-ink")
          }
          onClick={() => onChange(key)}
        >
          {t(label)}
        </button>
      ))}
    </div>
  );
}
