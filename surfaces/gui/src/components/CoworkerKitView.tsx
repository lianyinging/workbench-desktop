import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  IconBolt,
  IconBulb,
  IconCategory2,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconLink,
  IconListDetails,
  IconMessageCircle,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconUser,
} from "@tabler/icons-react";
import {
  getCloudStatus,
  getConnectors,
  getPersonaDetail,
  getPersonasIndex,
  listSkills,
  updatePersona,
  updateSkill,
  type CloudStatus,
  type Connector,
  type Persona,
  type PersonaDetail,
  type SkillRow,
} from "../api";
import { ConnectorBadge } from "../connectors/ConnectorIcon";
import { DEFAULT_PERSONA_ID, listPersonaName } from "../personaScope";
import { beginWindowDrag, WINDOW_DRAG_CLASS } from "../windowDrag";
import { AddConnectionModal } from "./connectors/AddConnectionModal";
import { AddMcpModal } from "./connectors/CustomMcp";
import { ConnectorsSection } from "./connectors/ConnectorsSection";
import { Icon } from "./Icon";
import { PersonaGlyph } from "./personaIcon";
import { SkillsTab } from "./SkillsTab";
import { getAdminBaseUrl } from "../adminPresence";
import { encodeCoworkerSerial } from "../utils/coworkerSerial";
import {
  getCachedCoworkerCarousels,
  getCachedCoworkerCategories,
  getCachedCoworkers,
  loadCoworkerCarousels,
  loadCoworkerCategories,
  loadCoworkersCatalog,
  syncAccessibleCoworkerPackages,
  type CoworkerCarouselDto,
  type CoworkerCategoryDto,
  type CoworkerRemoteDto,
} from "../coworkers-catalog";

export type CoworkerKitTab = "experts" | "skills" | "connectors";

type Props = {
  initialTab?: CoworkerKitTab;
  /** Incremented each time the sidebar opens「同事」— forces a fresh admin catalog pull. */
  catalogVisit?: number;
  onOpenPersona?: (id: string) => void;
  /** New session with this coworker and drop the sample prompt straight into chat. */
  onAskCoworker?: (personaId: string, prompt: string) => void;
  onCreateSkill?: (description: string) => void;
  onConfigureConnector?: (name: string) => void;
  /** Sidebar collapsed — show inline reveal beside the title (reference chrome). */
  navCollapsed?: boolean;
  onToggleNav?: () => void;
  /** 「问一问」loading — covers only this kit pane, not the whole window. */
  askHandoff?: { name: string } | null;
};

type ExpertSort = "mixed" | "hot" | "new";
type SkillSort = "mixed" | "usage" | "installs" | "new";

const TONES = ["#2563eb", "#0f766e", "#7c3aed", "#b45309", "#059669", "#dc2626", "#0284c7", "#9333ea"];

function toneFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return TONES[h % TONES.length];
}

function metricFor(id: string, scale = 1): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 33 + id.charCodeAt(i)) >>> 0;
  const n = ((h % 9000) + 1000) * scale;
  return n >= 10000 ? `${(n / 10000).toFixed(2)}w` : String(n);
}

/**
 * Marketplace shell for coworkers · skills · connectors — layout matches the
 * product reference (search chrome, filters, card grids) while every action
 * hits the real personas / skills / connectors APIs.
 */
export function CoworkerKitView({
  initialTab = "experts",
  catalogVisit = 0,
  onOpenPersona,
  onAskCoworker,
  onCreateSkill,
  onConfigureConnector,
  navCollapsed = false,
  onToggleNav,
  askHandoff = null,
}: Props) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<CoworkerKitTab>(initialTab);
  const [query, setQuery] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [skillsManage, setSkillsManage] = useState(false);
  /** Experts tab →「我的同事」sub-view (created / purchased). */
  const [expertsMine, setExpertsMine] = useState(false);

  // Sidebar can retarget an already-open kit surface (three separate nav rows).
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Reset search when switching sections so placeholders stay honest.
  useEffect(() => {
    setQuery("");
    setMineOnly(false);
    setSkillsManage(false);
    setExpertsMine(false);
  }, [tab]);

  const searchPlaceholder =
    tab === "experts"
      ? expertsMine
        ? t("coworker_kit.search_mine")
        : t("coworker_kit.search_experts")
      : tab === "skills"
        ? t("coworker_kit.search_skills")
        : t("coworker_kit.search_connectors");

  const pageTitle = expertsMine
    ? t("coworker_kit.mine_experts")
    : tab === "experts"
      ? t("sidebar.coworkers")
      : tab === "skills"
        ? t("sidebar.skills")
        : t("sidebar.connectors");
  const TitleIcon =
    tab === "experts" ? IconUser : tab === "skills" ? IconCategory2 : IconLink;

  /* Fill the main pane; only horizontal padding — avoid max-w-* leaving a large right gutter. */
  const chromeInner = navCollapsed ? "px-4" : "px-6";

  return (
    <main className="relative flex-1 min-w-0 min-h-0 flex flex-col bg-panel" data-testid="coworker-kit">
      {/* 「问一问」handoff: splash only over the kit content (sidebar stays). */}
      {askHandoff && (
        <div
          className="absolute inset-0 z-[40] flex flex-col items-center justify-center gap-3 bg-panel/70 backdrop-blur-[1px]"
          data-testid="ask-handoff"
          role="status"
          aria-live="polite"
        >
          <span className="waiting-spinner" />
          <div className="text-body text-ink font-medium">
            {t("app.ask_handoff", { name: askHandoff.name })}
          </div>
        </div>
      )}
      {/* Fixed chrome (not sticky-in-scroll) — only the pane below scrolls. */}
      <div
        className={"coworker-kit-sticky shrink-0 bg-panel border-b border-line " + WINDOW_DRAG_CLASS}
        onPointerDown={beginWindowDrag}
      >
        <div className={chromeInner}>
          <div className="flex flex-wrap items-center gap-3 justify-between">
            <div className="flex items-center gap-2 min-w-0">
              {navCollapsed && onToggleNav && (
                <>
                  <button
                    type="button"
                    className="topbar-icon-btn shrink-0"
                    data-testid="coworker-kit-nav-reveal"
                    title={t("topbar.show_sidebar")}
                    aria-label={t("topbar.show_sidebar_short")}
                    onClick={onToggleNav}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <Icon name="sidebar" size={18} />
                  </button>
                  <span className="topbar-cluster-sep text-faint select-none" aria-hidden="true">
                    |
                  </span>
                </>
              )}
              {expertsMine ? (
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    className="topbar-icon-btn shrink-0"
                    data-testid="coworker-kit-mine-back"
                    title={t("coworker_kit.back_marketplace")}
                    aria-label={t("coworker_kit.back_marketplace")}
                    onClick={() => {
                      setExpertsMine(false);
                      setQuery("");
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <IconChevronLeft size={18} stroke={1.8} aria-hidden />
                  </button>
                  <h1
                    className="inline-flex items-center gap-1.5 h-8 text-body font-semibold text-ink truncate"
                    data-testid="coworker-kit-title-mine"
                  >
                    {pageTitle}
                  </h1>
                </div>
              ) : (
                /* Title only — 同事 / 技能 / 连接器 live as separate sidebar rows. */
                <h1
                  className={
                    "inline-flex items-center gap-1.5 h-8 rounded-lg text-body font-semibold text-ink " +
                    (navCollapsed ? "px-3" : "pl-0 pr-3")
                  }
                  data-testid={`coworker-kit-title-${tab}`}
                >
                  <TitleIcon size={18} stroke={1.7} aria-hidden />
                  {pageTitle}
                </h1>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap justify-end">
              <label className="relative flex items-center">
                <IconSearch size={16} stroke={1.7} className="absolute left-2.5 text-faint pointer-events-none" />
                <input
                  className="h-8 w-[220px] pl-8 pr-3 rounded-full border border-line bg-panel text-body text-ink placeholder:text-placeholder outline-none focus:border-lineStrong"
                  placeholder={searchPlaceholder}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  data-testid="coworker-kit-search"
                />
              </label>

              {tab === "experts" && !expertsMine && (
                <button
                  type="button"
                  className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full border border-line bg-panel text-body text-ink hover:bg-paper"
                  onClick={() => {
                    setExpertsMine(true);
                    setQuery("");
                  }}
                  data-testid="coworker-kit-mine"
                >
                  <IconUser size={15} stroke={1.8} aria-hidden />
                  {t("coworker_kit.mine_experts")}
                </button>
              )}

              {tab === "experts" && expertsMine && (
                <button
                  type="button"
                  className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full border border-line bg-panel text-body text-ink hover:bg-paper"
                  onClick={() => {
                    setExpertsMine(false);
                    setQuery("");
                  }}
                  data-testid="coworker-kit-go-list"
                  title={t("coworker_kit.go_list_tip")}
                >
                  <IconExternalLink size={15} stroke={1.8} aria-hidden />
                  {t("coworker_kit.go_list")}
                </button>
              )}

              {tab === "skills" && (
                <>
                  <SkillsInstalledChip active={mineOnly} onToggle={() => setMineOnly((v) => !v)} />
                  <button
                    type="button"
                    className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full bg-ink text-white text-body hover:opacity-90"
                    onClick={() => setSkillsManage(true)}
                    data-testid="coworker-kit-add-skill"
                  >
                    <IconPlus size={16} stroke={1.8} aria-hidden />
                    {t("skills.add_skill")}
                  </button>
                </>
              )}

              {tab === "connectors" && <ConnectorsCustomButton />}
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 min-w-0 overflow-y-auto hairline-scroll">
        <div className={`${chromeInner} pt-4 pb-5`}>
          {tab === "experts" ? (
            expertsMine ? (
              <MyCoworkersPane
                active
                catalogVisit={catalogVisit}
                query={query}
                onDiscover={() => {
                  setExpertsMine(false);
                  setQuery("");
                }}
                onOpenPersona={onOpenPersona}
                onAskCoworker={onAskCoworker}
              />
            ) : (
              <ExpertsPane
                active={tab === "experts"}
                catalogVisit={catalogVisit}
                query={query}
                onOpenPersona={onOpenPersona}
                onAskCoworker={onAskCoworker}
              />
            )
          ) : tab === "skills" ? (
            skillsManage ? (
              <div>
                <button
                  type="button"
                  className="text-ui text-accent mb-3"
                  onClick={() => setSkillsManage(false)}
                >
                  ← {t("coworker_kit.back_marketplace")}
                </button>
                <SkillsTab onCreateSkill={onCreateSkill} />
              </div>
            ) : (
              <SkillsPane
                query={query}
                installedOnly={mineOnly}
                onManage={() => setSkillsManage(true)}
                onCreateSkill={onCreateSkill}
              />
            )
          ) : (
            <ConnectorsPane query={query} onConfigureConnector={onConfigureConnector} />
          )}
        </div>
      </div>
    </main>
  );
}

function SkillsInstalledChip({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const [n, setN] = useState(0);
  useEffect(() => {
    listSkills()
      .then((rows) => setN(rows.length))
      .catch(() => setN(0));
  }, []);
  return (
    <button
      type="button"
      className={
        "h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full border text-body " +
        (active
          ? "border-lineStrong bg-chromeHover text-ink font-medium"
          : "border-line bg-panel text-ink hover:bg-chromeHover")
      }
      aria-pressed={active}
      onClick={onToggle}
    >
      <IconCheck size={16} stroke={1.8} aria-hidden />
      {t("coworker_kit.installed_n", { count: n })}
    </button>
  );
}

function ConnectorsCustomButton() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="h-8 inline-flex items-center gap-1.5 px-3.5 rounded-full bg-ink text-white text-body hover:opacity-90"
        onClick={() => setOpen(true)}
        data-testid="coworker-kit-custom-connector"
      >
        <IconPencil size={16} stroke={1.8} aria-hidden />
        {t("coworker_kit.custom_connector")}
      </button>
      {open && (
        <AddMcpModal
          onClose={() => setOpen(false)}
          onChanged={() => setOpen(false)}
          onAdded={() => setOpen(false)}
        />
      )}
    </>
  );
}

/* ---------------- Experts ---------------- */

const CAT_ALL = "all";
const CAT_SYSTEM = "system";
const CAT_LOCAL = "local";
const ADMIN_PREFIX = "admin:";

function resolveAdminAssetUrl(url?: string | null): string | null {
  const raw = (url || "").trim();
  if (!raw) return null;
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
  const base = getAdminBaseUrl().replace(/\/$/, "");
  const path = raw.startsWith("/") ? raw : `/${raw}`;
  return `${base}${path}`;
}

type TeamRole = "solo" | "lead" | "worker";

type ExpertRow = {
  id: string;
  persona?: Persona;
  remote?: CoworkerRemoteDto;
  categoryKey: string;
  categoryLabel: string;
  displayName: string;
  displayTagline: string;
  avatarUrl?: string | null;
  tools: string[];
  enabled: boolean;
  /** 管理端给当前桌面用户开通的同事权限；本地/系统自带视为有权限。 */
  accessible: boolean;
  source: "admin" | "system" | "local";
  teamRole: TeamRole;
  /** Solo has a paired worker in catalog/installed — show「可组队」. */
  canTeam: boolean;
};

function inferTeamRole(id: string, name?: string | null, team?: string | null): TeamRole {
  const t = (team || "").trim().toLowerCase();
  if (t === "lead" || t === "worker") return t;
  if (/-worker$/i.test(id) || /工人$/.test((name || "").trim())) return "worker";
  if (/-lead$/i.test(id) || /主管$/.test((name || "").trim())) return "lead";
  return "solo";
}

/** Solo personaKey → paired worker id (convention in seeded packages). */
function pairedWorkerId(soloId: string): string | null {
  if (/-coworker$/i.test(soloId)) return soloId.replace(/-coworker$/i, "-worker");
  if (/-expert$/i.test(soloId)) return soloId.replace(/-expert$/i, "-worker");
  return null;
}

function adminCategoryKeyFromId(categoryId?: number | null, categoryName?: string | null): string | null {
  const name = categoryName?.trim();
  if (!name && categoryId == null) return null;
  if (categoryId != null) return `${ADMIN_PREFIX}${categoryId}`;
  return name ? `${ADMIN_PREFIX}${name}` : null;
}

function adminCategoryForRemote(
  remote: CoworkerRemoteDto,
): { key: string; label: string } {
  const adminKey = adminCategoryKeyFromId(remote.categoryId, remote.categoryName);
  if (adminKey && remote.categoryName?.trim()) {
    return { key: adminKey, label: remote.categoryName.trim() };
  }
  // In admin catalog but uncategorized — only under「全部」
  return { key: CAT_ALL, label: "" };
}

/** Hide technical tool ids like `stock-akshare-help` from end-user UI. */
function isUserFacingLabel(raw?: string | null): boolean {
  const s = (raw || "").trim();
  if (!s) return false;
  if (/[\u4e00-\u9fff]/.test(s)) return true;
  if (/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(s)) return false;
  if (/^[a-z][a-z0-9]{0,2}$/i.test(s)) return false;
  return s.length <= 16 && !/[.\/\\:]/.test(s);
}

/** Capability chips: prefer logical MCP 中文名, never raw tool ids. */
function capabilityLabels(
  remote?: CoworkerRemoteDto,
  personaTools?: string[],
): string[] {
  const fromLogical = [
    ...new Set(
      (remote?.tools || [])
        .map((x) => (x.logicalMcp || "").trim())
        .filter((x) => isUserFacingLabel(x)),
    ),
  ];
  if (fromLogical.length) return fromLogical.slice(0, 4);
  return [...new Set((personaTools || []).filter((x) => isUserFacingLabel(x)))].slice(0, 4);
}

function ExpertsPane({
  active,
  catalogVisit = 0,
  query,
  onOpenPersona,
  onAskCoworker,
}: {
  active: boolean;
  catalogVisit?: number;
  query: string;
  onOpenPersona?: (id: string) => void;
  onAskCoworker?: (personaId: string, prompt: string) => void;
}) {
  const { t } = useTranslation();
  const [personas, setPersonas] = useState<Persona[]>([]);
  // Paint from cache immediately; enter-page reload always overlays with admin latest (names).
  const [catalog, setCatalog] = useState<CoworkerRemoteDto[]>(() => getCachedCoworkers() ?? []);
  const [adminCategories, setAdminCategories] = useState<CoworkerCategoryDto[]>(
    () => getCachedCoworkerCategories() ?? [],
  );
  const [carousels, setCarousels] = useState<CoworkerCarouselDto[]>(
    () => getCachedCoworkerCarousels() ?? [],
  );
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<ExpertSort>("mixed");
  const [tag, setTag] = useState<string>(CAT_ALL);
  const [detailId, setDetailId] = useState<string | null>(null);
  const chipScrollRef = useRef<HTMLDivElement | null>(null);
  const [chipOverflow, setChipOverflow] = useState({ left: false, right: false });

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

  const reload = (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    return Promise.all([
      loadCoworkersCatalog({ force: true }),
      loadCoworkerCategories({ force: true }),
      loadCoworkerCarousels({ force: true }),
    ])
      .then(([list, cats, cards]) => {
        setCatalog(Array.isArray(list) ? list : getCachedCoworkers() ?? []);
        setAdminCategories(Array.isArray(cats) ? cats : getCachedCoworkerCategories() ?? []);
        setCarousels(Array.isArray(cards) ? cards : getCachedCoworkerCarousels() ?? []);
        return syncAccessibleCoworkerPackages();
      })
      .then(() => getPersonasIndex())
      .then((r) => setPersonas(r.personas.filter((p) => p.ships !== false)))
      .catch(() => {
        setCatalog(getCachedCoworkers() ?? []);
        setAdminCategories(getCachedCoworkerCategories() ?? []);
        setCarousels(getCachedCoworkerCarousels() ?? []);
        setPersonas([]);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!active) return;
    void reload({ silent: true });
    // Re-fetch on enter / every sidebar「同事」click (catalogVisit), so admin names stay current.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional enter-page refresh
  }, [active, catalogVisit]);

  const personaById = useMemo(() => {
    const map = new Map<string, Persona>();
    for (const p of personas) map.set(p.id, p);
    return map;
  }, [personas]);

  const catalogByKey = useMemo(() => {
    const map = new Map<string, CoworkerRemoteDto>();
    for (const c of catalog) {
      if (c.personaKey) map.set(c.personaKey, c);
    }
    return map;
  }, [catalog]);

  const knownIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of catalog) if (c.personaKey) ids.add(c.personaKey);
    for (const p of personas) ids.add(p.id);
    return ids;
  }, [catalog, personas]);

  const rows = useMemo<ExpertRow[]>(() => {
    const out: ExpertRow[] = [];
    const seen = new Set<string>();

    // 1) Admin catalog first — category chips filter these directly.
    // Workers are omitted: they pair with a solo card marked「可组队」.
    const adminSorted = [...catalog].sort(
      (a, b) =>
        (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
        (a.name || "").localeCompare(b.name || "") ||
        (a.personaKey || "").localeCompare(b.personaKey || ""),
    );
    for (const remote of adminSorted) {
      const id = remote.personaKey?.trim();
      if (!id || seen.has(id)) continue;
      // 目录默认展示全部；有无权限在详情弹窗用「问一问 / 待订阅」区分。
      const persona = personaById.get(id);
      const teamRole = inferTeamRole(id, remote.name || persona?.name, persona?.team);
      if (teamRole === "worker") continue;
      seen.add(id);
      const cat = adminCategoryForRemote(remote);
      const workerId = teamRole === "solo" ? pairedWorkerId(id) : null;
      out.push({
        id,
        persona,
        remote,
        categoryKey: cat.key,
        categoryLabel: cat.label,
        displayName: remote.name?.trim() || listPersonaName(persona?.name || id, id, t),
        displayTagline:
          (remote.tagline?.trim() || persona?.tagline || "").trim() || t("coworker_kit.no_tagline"),
        avatarUrl: resolveAdminAssetUrl(remote.avatar),
        tools: capabilityLabels(remote, persona?.tools),
        enabled: !!persona?.enabled,
        accessible: remote.accessible !== false,
        source: "admin",
        teamRole,
        canTeam: !!(workerId && knownIds.has(workerId)),
      });
    }

    // 2) Local / default builtins not in admin catalog.
    // Marketplace only keeps the default coworker from builtins (Code/Ops/leads stay in
    // the engine for existing sessions, but are too jargon-y for this storefront).
    for (const p of personas) {
      if (seen.has(p.id)) continue;
      if (p.builtin && p.id !== DEFAULT_PERSONA_ID) continue;
      const teamRole = inferTeamRole(p.id, p.name, p.team);
      if (teamRole === "worker") continue;
      seen.add(p.id);
      const source = p.builtin ? "system" : "local";
      const workerId = teamRole === "solo" ? pairedWorkerId(p.id) : null;
      out.push({
        id: p.id,
        persona: p,
        categoryKey: source === "system" ? CAT_SYSTEM : CAT_LOCAL,
        categoryLabel:
          source === "system"
            ? t("coworker_kit.category_system")
            : t("coworker_kit.category_local_installed"),
        displayName: listPersonaName(p.name, p.id, t),
        displayTagline: (p.tagline || "").trim() || t("coworker_kit.no_tagline"),
        avatarUrl: null,
        tools: capabilityLabels(undefined, p.tools),
        enabled: !!p.enabled,
        accessible: true,
        source,
        teamRole,
        canTeam: !!(workerId && knownIds.has(workerId)),
      });
    }
    return out;
  }, [catalog, personas, personaById, knownIds, t]);

  const tags = useMemo(() => {
    // Always surface enabled admin categories (even if no coworker is mounted yet).
    const adminOrder = [...adminCategories]
      .filter((c) => c.categoryName?.trim() && c.categoryId != null)
      .sort(
        (a, b) =>
          (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
          Number(a.categoryId) - Number(b.categoryId) ||
          a.categoryName.localeCompare(b.categoryName),
      )
      .map((c) => ({
        key: adminCategoryKeyFromId(c.categoryId, c.categoryName)!,
        label: c.categoryName.trim(),
      }));

    const out: { key: string; label: string }[] = [
      { key: CAT_ALL, label: t("coworker_kit.tag_all") },
      ...adminOrder,
    ];
    if (rows.some((r) => r.categoryKey === CAT_SYSTEM)) {
      out.push({ key: CAT_SYSTEM, label: t("coworker_kit.category_system") });
    }
    if (rows.some((r) => r.categoryKey === CAT_LOCAL)) {
      out.push({ key: CAT_LOCAL, label: t("coworker_kit.category_local_installed") });
    }
    return out;
  }, [adminCategories, rows, t]);

  // If current tag disappeared after refresh, fall back to「全部」
  useEffect(() => {
    if (!tags.some((x) => x.key === tag)) setTag(CAT_ALL);
  }, [tags, tag]);

  useEffect(() => {
    const el = chipScrollRef.current;
    if (!el) return;
    const onScroll = () => updateChipOverflow();
    const measure = () => requestAnimationFrame(() => updateChipOverflow());
    measure();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [tags]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = rows.filter((r) => {
      // 「全部」只看管理端目录；默认同事走「系统自带」chip。
      if (tag === CAT_ALL) {
        if (r.source === "system" || r.categoryKey === CAT_LOCAL) return false;
      } else if (r.categoryKey !== tag) {
        return false;
      }
      if (!q) return true;
      return (
        r.displayName.toLowerCase().includes(q) ||
        r.displayTagline.toLowerCase().includes(q) ||
        r.id.includes(q)
      );
    });
    if (sort === "hot") list = [...list].sort((a, b) => b.tools.length - a.tools.length);
    else if (sort === "new")
      list = [...list].sort((a, b) =>
        (b.persona?.installed_at || "").localeCompare(a.persona?.installed_at || ""),
      );
    else
      list = [...list].sort(
        (a, b) =>
          Number(b.accessible) - Number(a.accessible) ||
          (a.source === "admin" ? 0 : 1) - (b.source === "admin" ? 0 : 1) ||
          a.displayName.localeCompare(b.displayName),
      );
    return list;
  }, [rows, query, tag, sort]);

  /** Worker entries redirect to their paired solo card. */
  const openDetail = (id: string) => {
    const remote = catalogByKey.get(id);
    const persona = personaById.get(id);
    const role = inferTeamRole(id, remote?.name || persona?.name, persona?.team);
    if (role === "worker") {
      const coworker = id.replace(/-worker$/i, "-coworker");
      const expert = id.replace(/-worker$/i, "-expert");
      if (knownIds.has(coworker)) {
        setDetailId(coworker);
        return;
      }
      if (knownIds.has(expert)) {
        setDetailId(expert);
        return;
      }
    }
    setDetailId(id);
  };

  const detailRow = useMemo(() => {
    if (!detailId) return null;
    const hit = rows.find((r) => r.id === detailId);
    if (hit) return hit;
    const remote = catalogByKey.get(detailId);
    if (!remote) return null;
    const persona = personaById.get(detailId);
    const teamRole = inferTeamRole(detailId, remote.name || persona?.name, persona?.team);
    if (teamRole === "worker") return null;
    const cat = adminCategoryForRemote(remote);
    const workerId = teamRole === "solo" ? pairedWorkerId(detailId) : null;
    return {
      id: detailId,
      persona,
      remote,
      categoryKey: cat.key,
      categoryLabel: cat.label,
      displayName: remote.name?.trim() || detailId,
      displayTagline: (remote.tagline || "").trim() || t("coworker_kit.no_tagline"),
      avatarUrl: resolveAdminAssetUrl(remote.avatar),
      tools: capabilityLabels(remote, persona?.tools),
      enabled: !!persona?.enabled,
      accessible: remote.accessible !== false,
      source: "admin" as const,
      teamRole,
      canTeam: !!(workerId && knownIds.has(workerId)),
    };
  }, [detailId, rows, catalogByKey, personaById, knownIds, t]);

  return (
    <section>
      {carousels.length > 0 ? (
        <CoworkerGuideStrip
          cards={carousels}
          onOpenPersona={(id) => openDetail(id)}
        />
      ) : null}
      {/* WorkBuddy-style: row1 sort (right), row2 category scroller with arrows. */}
      <div className="flex items-center justify-end mb-2 min-w-0">
        <SortPills
          value={sort}
          options={[
            ["mixed", "coworker_kit.sort_mixed"],
            ["hot", "coworker_kit.sort_hot"],
            ["new", "coworker_kit.sort_new"],
          ]}
          onChange={setSort}
        />
      </div>
      <div className="relative mb-4 min-w-0">
        <div
          ref={chipScrollRef}
          className="overflow-x-auto coworker-kit-chip-scroll"
        >
          <div className="flex items-center gap-1.5 w-max px-0.5">
            {tags.map((item) => (
              <Chip
                key={item.key}
                active={tag === item.key}
                onClick={() => setTag(item.key)}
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

      {loading && rows.length === 0 ? (
        <div className="text-ui text-muted py-10 text-center">{t("coworker_kit.loading")}</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl2 border border-line bg-panel px-5 py-10 text-center text-muted text-ui">
          {t("coworker_kit.empty_experts")}
        </div>
      ) : (
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((r) => {
            const p = r.persona;
            return (
              <article
                key={r.id}
                className="rounded-xl2 border border-line bg-panel px-4 py-4 flex gap-3.5 hover:border-lineStrong transition-colors cursor-pointer"
                data-testid={`coworker-kit-card-${r.id}`}
                onClick={() => openDetail(r.id)}
              >
                {r.avatarUrl ? (
                  <img
                    src={r.avatarUrl}
                    alt=""
                    className="w-14 h-14 rounded-xl shrink-0 object-cover border border-line"
                  />
                ) : (
                  <div
                    className="w-14 h-14 rounded-xl shrink-0 grid place-items-center text-white"
                    style={{ background: toneFor(r.id) }}
                    aria-hidden
                  >
                    <PersonaGlyph
                      icon={p?.icon || r.remote?.icon || "sparkle"}
                      folderScoped={p?.requires_folder}
                      size={26}
                    />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-body font-semibold text-ink truncate">{r.displayName}</div>
                  <p className="text-ui text-muted mt-0.5 line-clamp-2 leading-snug">{r.displayTagline}</p>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {r.teamRole === "lead" ? (
                      <span className="text-meta px-1.5 py-0.5 rounded bg-paper border border-line text-muted">
                        可带队
                      </span>
                    ) : null}
                    {r.canTeam ? (
                      <span className="text-meta px-1.5 py-0.5 rounded bg-ok/10 border border-ok/25 text-ok">
                        可组队
                      </span>
                    ) : null}
                    {r.categoryLabel ? (
                      <span className="text-meta px-1.5 py-0.5 rounded bg-paper border border-line text-muted">
                        {r.categoryLabel}
                      </span>
                    ) : null}
                    {r.tools.slice(0, 2).map((tool) => (
                      <span
                        key={tool}
                        className="text-meta px-1.5 py-0.5 rounded bg-paper border border-line text-muted"
                      >
                        {tool}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 inline-flex items-center gap-1 text-ui text-faint">
                    <IconBolt size={15} stroke={1.7} className="text-warnInk" aria-hidden />
                    {metricFor(r.id)}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {detailRow ? (
        <CoworkerDetailModal
          row={detailRow}
          onClose={() => setDetailId(null)}
          onPersonasChange={(next) => setPersonas(next.filter((x) => x.ships !== false))}
          onOpenFull={() => {
            const id = detailRow.id;
            setDetailId(null);
            onOpenPersona?.(id);
          }}
          onAskCoworker={onAskCoworker}
          onReload={() => void reload({ silent: true })}
        />
      ) : null}
    </section>
  );
}

type MineKind = "solo" | "team";
type MineOwner = "created" | "purchased";

/**
 * 「我的同事」— created / purchased lists with solo vs team tabs.
 * Layout mirrors the product reference (back chrome lives in the kit header).
 */
function MyCoworkersPane({
  active,
  catalogVisit = 0,
  query,
  onDiscover,
  onOpenPersona,
  onAskCoworker,
}: {
  active: boolean;
  catalogVisit?: number;
  query: string;
  onDiscover: () => void;
  onOpenPersona?: (id: string) => void;
  onAskCoworker?: (personaId: string, prompt: string) => void;
}) {
  const { t } = useTranslation();
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [catalog, setCatalog] = useState<CoworkerRemoteDto[]>(() => getCachedCoworkers() ?? []);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<MineKind>("solo");
  const [owner, setOwner] = useState<MineOwner>("purchased");
  const [detailId, setDetailId] = useState<string | null>(null);

  const reload = (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    return loadCoworkersCatalog({ force: true })
      .then((list) => {
        setCatalog(Array.isArray(list) ? list : getCachedCoworkers() ?? []);
        return syncAccessibleCoworkerPackages();
      })
      .then(() => getPersonasIndex())
      .then((r) => setPersonas(r.personas.filter((p) => p.ships !== false)))
      .catch(() => {
        setCatalog(getCachedCoworkers() ?? []);
        setPersonas([]);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!active) return;
    void reload({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- enter / sidebar revisit
  }, [active, catalogVisit]);

  const personaById = useMemo(() => {
    const map = new Map<string, Persona>();
    for (const p of personas) map.set(p.id, p);
    return map;
  }, [personas]);

  const knownIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of catalog) if (c.personaKey) ids.add(c.personaKey);
    for (const p of personas) ids.add(p.id);
    return ids;
  }, [catalog, personas]);

  const rows = useMemo<ExpertRow[]>(() => {
    const out: ExpertRow[] = [];
    const seen = new Set<string>();

    const adminSorted = [...catalog].sort(
      (a, b) =>
        (a.sortOrder ?? 0) - (b.sortOrder ?? 0) ||
        (a.name || "").localeCompare(b.name || "") ||
        (a.personaKey || "").localeCompare(b.personaKey || ""),
    );
    for (const remote of adminSorted) {
      const id = remote.personaKey?.trim();
      if (!id || seen.has(id)) continue;
      const persona = personaById.get(id);
      const teamRole = inferTeamRole(id, remote.name || persona?.name, persona?.team);
      if (teamRole === "worker") continue;
      seen.add(id);
      const cat = adminCategoryForRemote(remote);
      const workerId = teamRole === "solo" ? pairedWorkerId(id) : null;
      out.push({
        id,
        persona,
        remote,
        categoryKey: cat.key,
        categoryLabel: cat.label,
        displayName: remote.name?.trim() || listPersonaName(persona?.name || id, id, t),
        displayTagline:
          (remote.tagline?.trim() || persona?.tagline || "").trim() || t("coworker_kit.no_tagline"),
        avatarUrl: resolveAdminAssetUrl(remote.avatar),
        tools: capabilityLabels(remote, persona?.tools),
        enabled: !!persona?.enabled,
        accessible: remote.accessible !== false,
        source: "admin",
        teamRole,
        canTeam: !!(workerId && knownIds.has(workerId)),
      });
    }

    for (const p of personas) {
      if (seen.has(p.id)) continue;
      if (p.builtin && p.id !== DEFAULT_PERSONA_ID) continue;
      const teamRole = inferTeamRole(p.id, p.name, p.team);
      if (teamRole === "worker") continue;
      seen.add(p.id);
      const source = p.builtin ? "system" : "local";
      const workerId = teamRole === "solo" ? pairedWorkerId(p.id) : null;
      out.push({
        id: p.id,
        persona: p,
        categoryKey: source === "system" ? CAT_SYSTEM : CAT_LOCAL,
        categoryLabel:
          source === "system"
            ? t("coworker_kit.category_system")
            : t("coworker_kit.category_local_installed"),
        displayName: listPersonaName(p.name, p.id, t),
        displayTagline: (p.tagline || "").trim() || t("coworker_kit.no_tagline"),
        avatarUrl: null,
        tools: capabilityLabels(undefined, p.tools),
        enabled: !!p.enabled,
        accessible: true,
        source,
        teamRole,
        canTeam: !!(workerId && knownIds.has(workerId)),
      });
    }
    return out;
  }, [catalog, personas, personaById, knownIds, t]);

  const owned = useMemo(() => {
    if (owner === "created") return rows.filter((r) => r.source === "local");
    // Purchased / granted: admin catalog the user can use.
    return rows.filter((r) => r.source === "admin" && r.accessible);
  }, [rows, owner]);

  const soloCount = useMemo(() => owned.filter((r) => r.teamRole !== "lead").length, [owned]);
  const teamCount = useMemo(() => owned.filter((r) => r.teamRole === "lead").length, [owned]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return owned.filter((r) => {
      if (kind === "team" ? r.teamRole !== "lead" : r.teamRole === "lead") return false;
      if (!q) return true;
      return (
        r.displayName.toLowerCase().includes(q) ||
        r.displayTagline.toLowerCase().includes(q) ||
        r.id.includes(q)
      );
    });
  }, [owned, kind, query]);

  const detailRow = useMemo(
    () => (detailId ? owned.find((r) => r.id === detailId) ?? null : null),
    [detailId, owned],
  );

  const emptyTitle =
    owner === "purchased"
      ? t("coworker_kit.mine_empty_purchased_title")
      : t("coworker_kit.mine_empty_created_title");
  const emptySub =
    owner === "purchased"
      ? t("coworker_kit.mine_empty_purchased_sub")
      : t("coworker_kit.mine_empty_created_sub");

  return (
    <section data-testid="coworker-kit-mine-pane">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-5 text-body">
          <button
            type="button"
            className={
              "pb-1 border-b-2 transition-colors " +
              (kind === "solo"
                ? "border-ink text-ink font-semibold"
                : "border-transparent text-muted hover:text-ink")
            }
            data-testid="coworker-kit-mine-tab-solo"
            onClick={() => setKind("solo")}
          >
            {t("coworker_kit.mine_tab_solo", { count: soloCount })}
          </button>
          <button
            type="button"
            className={
              "pb-1 border-b-2 transition-colors " +
              (kind === "team"
                ? "border-ink text-ink font-semibold"
                : "border-transparent text-muted hover:text-ink")
            }
            data-testid="coworker-kit-mine-tab-team"
            onClick={() => setKind("team")}
          >
            {t("coworker_kit.mine_tab_team", { count: teamCount })}
          </button>
        </div>
        <div className="inline-flex items-center h-8 rounded-lg border border-line bg-panel p-0.5 text-ui shrink-0">
          {(
            [
              ["created", "coworker_kit.mine_owner_created"],
              ["purchased", "coworker_kit.mine_owner_purchased"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={
                "h-full inline-flex items-center px-3 rounded-md " +
                (owner === key ? "bg-chromeHover text-ink font-medium" : "text-muted hover:text-ink")
              }
              data-testid={`coworker-kit-mine-owner-${key}`}
              onClick={() => setOwner(key)}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <div className="text-ui text-muted py-10 text-center">{t("coworker_kit.loading")}</div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 px-4 text-center" data-testid="coworker-kit-mine-empty">
          <div
            className="w-16 h-16 rounded-full border border-line bg-paper grid place-items-center text-faint mb-4"
            aria-hidden
          >
            <IconUser size={28} stroke={1.4} />
          </div>
          <div className="text-heading font-semibold text-ink">{emptyTitle}</div>
          <p className="text-ui text-muted mt-1.5 max-w-sm">{emptySub}</p>
          <button
            type="button"
            className="mt-5 h-9 inline-flex items-center gap-1.5 px-4 rounded-full bg-ink text-white text-body hover:opacity-90"
            data-testid="coworker-kit-mine-discover"
            onClick={onDiscover}
          >
            <IconPlus size={16} stroke={1.8} aria-hidden />
            {t("coworker_kit.mine_discover")}
          </button>
        </div>
      ) : (
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((r) => {
            const p = r.persona;
            return (
              <article
                key={r.id}
                className="rounded-xl2 border border-line bg-panel px-4 py-4 flex gap-3.5 hover:border-lineStrong transition-colors cursor-pointer"
                data-testid={`coworker-kit-mine-card-${r.id}`}
                onClick={() => setDetailId(r.id)}
              >
                {r.avatarUrl ? (
                  <img
                    src={r.avatarUrl}
                    alt=""
                    className="w-14 h-14 rounded-xl shrink-0 object-cover border border-line"
                  />
                ) : (
                  <div
                    className="w-14 h-14 rounded-xl shrink-0 grid place-items-center text-white"
                    style={{ background: toneFor(r.id) }}
                    aria-hidden
                  >
                    <PersonaGlyph
                      icon={p?.icon || r.remote?.icon || "sparkle"}
                      folderScoped={p?.requires_folder}
                      size={26}
                    />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-body font-semibold text-ink truncate">{r.displayName}</div>
                  <p className="text-ui text-muted mt-0.5 line-clamp-2 leading-snug">{r.displayTagline}</p>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {r.teamRole === "lead" ? (
                      <span className="text-meta px-1.5 py-0.5 rounded bg-paper border border-line text-muted">
                        可带队
                      </span>
                    ) : null}
                    {r.canTeam ? (
                      <span className="text-meta px-1.5 py-0.5 rounded bg-ok/10 border border-ok/25 text-ok">
                        可组队
                      </span>
                    ) : null}
                    {r.categoryLabel ? (
                      <span className="text-meta px-1.5 py-0.5 rounded bg-paper border border-line text-muted">
                        {r.categoryLabel}
                      </span>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {detailRow ? (
        <CoworkerDetailModal
          row={detailRow}
          onClose={() => setDetailId(null)}
          onPersonasChange={(next) => setPersonas(next.filter((x) => x.ships !== false))}
          onOpenFull={() => {
            const id = detailRow.id;
            setDetailId(null);
            onOpenPersona?.(id);
          }}
          onAskCoworker={onAskCoworker}
          onReload={() => void reload({ silent: true })}
        />
      ) : null}
    </section>
  );
}

/** Admin-configured sample tasks only (max 5); empty when unset. */
function samplePromptsFor(row: ExpertRow): string[] {
  return (row.remote?.sampleTasks || [])
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .slice(0, 5);
}

function CoworkerDetailModal({
  row,
  onClose,
  onPersonasChange,
  onOpenFull,
  onAskCoworker,
  onReload,
}: {
  row: ExpertRow;
  onClose: () => void;
  onPersonasChange: (personas: Persona[]) => void;
  onOpenFull?: () => void;
  onAskCoworker?: (personaId: string, prompt: string) => void;
  onReload?: () => void;
}) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<PersonaDetail | null>(null);
  const [loading, setLoading] = useState(!!row.persona);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let live = true;
    if (!row.persona) {
      setDetail(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    getPersonaDetail(row.id)
      .then((d) => {
        if (live) setDetail(d);
      })
      .catch(() => {
        if (live) setDetail(null);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [row.id, row.persona]);

  const description =
    (detail?.description || row.remote?.description || "").trim() ||
    row.displayTagline;
  const caps = row.tools || [];
  const enabled = detail?.enabled ?? row.enabled;
  const version = row.remote?.version?.trim() || "1.0.0";
  const usage = metricFor(row.id);
  const developer =
    row.source === "system"
      ? "Opc WorkBench"
      : row.source === "admin"
        ? "管理端目录"
        : "本地安装";
  const tags = [
    ...new Set(
      [
        row.teamRole === "lead" ? "可带队" : "",
        row.canTeam ? "可组队" : "",
        row.categoryLabel,
        row.source === "system" ? t("coworker_kit.category_system") : "",
        ...caps,
      ].filter((x) => isUserFacingLabel(x)) as string[],
    ),
  ].slice(0, 5);
  const prompts = samplePromptsFor(row);
  // 对外编号：coworkerId → 可逆混淆序列号（如 CW0ZFVV38M），不暴露自增序与 personaKey。
  const publicId =
    row.remote?.coworkerId != null ? encodeCoworkerSerial(Number(row.remote.coworkerId)) : null;

  const hasAccess = row.accessible !== false;

  const summon = async (prompt?: string) => {
    if (!hasAccess) return;
    const text = (prompt ?? prompts[0] ?? `请「${row.displayName}」帮我`).trim();
    setBusy(true);
    try {
      if (!row.persona) {
        // Admin catalog card not installed yet — pull package first, then chat.
        await syncAccessibleCoworkerPackages();
        onReload?.();
      } else if (!enabled) {
        const res = await updatePersona(row.id, { enabled: true, surfaced: true });
        if (res.personas) onPersonasChange(res.personas);
        else onReload?.();
      }
      if (onAskCoworker) {
        onAskCoworker(row.id, text);
        onClose();
        return;
      }
      onOpenFull?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50" data-testid="coworker-detail-modal">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[1px]" onClick={onClose} />
      <div
        className="absolute left-1/2 top-[10%] -translate-x-1/2 w-[440px] max-w-[calc(100vw-2rem)] max-h-[80vh] rounded-2xl border border-line bg-panel shadow-2xl overflow-hidden flex flex-col"
        role="dialog"
        aria-labelledby="coworker-detail-title"
      >
        <div className="relative px-5 pt-5 pb-4 overflow-y-auto hairline-scroll flex-1 min-h-0">
          <button
            type="button"
            className="absolute right-4 top-4 text-faint hover:text-ink"
            onClick={onClose}
            aria-label={t("common.dismiss")}
          >
            <Icon name="x" size={16} />
          </button>

          {/* Header: avatar + name/tagline + 问一问 */}
          <div className="flex items-start gap-3.5 pr-6">
            {row.avatarUrl ? (
              <img
                src={row.avatarUrl}
                alt=""
                className="w-[72px] h-[72px] rounded-full object-cover border border-line shrink-0"
              />
            ) : (
              <div
                className="w-[72px] h-[72px] rounded-full shrink-0 grid place-items-center text-white"
                style={{ background: toneFor(row.id) }}
                aria-hidden
              >
                <PersonaGlyph
                  icon={row.persona?.icon || row.remote?.icon || "sparkle"}
                  folderScoped={row.persona?.requires_folder}
                  size={30}
                />
              </div>
            )}
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
                <h2
                  id="coworker-detail-title"
                  className="text-[17px] font-semibold text-ink leading-tight"
                >
                  {row.displayName}
                </h2>
                {row.displayTagline ? (
                  <span className="text-ui text-muted truncate max-w-[10rem]">
                    {row.displayTagline}
                  </span>
                ) : null}
              </div>
              {hasAccess ? (
                <button
                  type="button"
                  className="mt-2.5 h-8 px-4 rounded-lg bg-ink text-white text-ui font-medium hover:opacity-90 disabled:opacity-40"
                  disabled={busy || (!row.persona && !onAskCoworker && !onOpenFull)}
                  onClick={() => void summon()}
                >
                  问一问
                </button>
              ) : (
                <button
                  type="button"
                  className="mt-2.5 h-8 px-4 rounded-lg border border-line bg-paper text-muted text-ui font-medium cursor-not-allowed"
                  disabled
                  title="管理员尚未为该账号开通此同事"
                >
                  待订阅
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="text-ui text-muted py-8 text-center">{t("coworker_kit.loading")}</div>
          ) : (
            <>
              <p className="mt-4 text-ui text-ink leading-relaxed">{description}</p>

              {tags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {tags.map((tag) => (
                    <span
                      key={tag}
                      className="text-meta px-2.5 py-1 rounded-full bg-paper border border-line text-muted"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}

              {/* Stats */}
              <div className="mt-4 grid grid-cols-3 rounded-xl border border-line bg-paper/60 overflow-hidden">
                <div className="px-3 py-2.5 text-center">
                  <div className="text-body font-semibold text-ink">v{version.replace(/^v/i, "")}</div>
                  <div className="text-meta text-faint mt-0.5">版本</div>
                </div>
                <div className="px-3 py-2.5 text-center border-x border-line">
                  <div className="inline-flex items-center justify-center gap-1 text-body font-semibold text-ink">
                    <IconBolt size={15} stroke={1.8} className="text-warnInk" aria-hidden />
                    {usage}
                  </div>
                  <div className="text-meta text-faint mt-0.5">使用量</div>
                </div>
                <div className="px-3 py-2.5 text-center">
                  <div className="inline-flex items-center justify-center gap-1 text-body font-semibold text-ink min-w-0">
                    <IconUser size={14} stroke={1.8} className="text-muted shrink-0" aria-hidden />
                    <span className="truncate max-w-[6.5rem]">{developer}</span>
                    {onOpenFull && row.persona ? (
                      <button
                        type="button"
                        className="text-faint hover:text-ink shrink-0"
                        title="完整设置"
                        onClick={onOpenFull}
                      >
                        <IconExternalLink size={13} stroke={1.8} />
                      </button>
                    ) : null}
                  </div>
                  <div className="text-meta text-faint mt-0.5">开发者信息</div>
                </div>
              </div>

              {/* Sample prompts — admin-configured only；无权限时只展示不可点 */}
              {prompts.length > 0 ? (
                <section className="mt-5">
                  <h3 className="inline-flex items-center gap-1.5 text-body font-semibold text-ink mb-2.5">
                    <IconBulb size={16} stroke={1.7} className="text-warnInk" aria-hidden />
                    专家帮你做
                  </h3>
                  <ul className="space-y-2">
                    {prompts.map((p) => (
                      <li key={p}>
                        <button
                          type="button"
                          className="w-full text-left rounded-xl bg-paper border border-line px-3 py-2.5 flex items-start gap-2 hover:border-lineStrong hover:bg-chromeHover transition-colors disabled:opacity-40 disabled:hover:border-line disabled:hover:bg-paper"
                          disabled={busy || !hasAccess}
                          title={hasAccess ? undefined : "管理员尚未为该账号开通此同事"}
                          onClick={() => void summon(p)}
                        >
                          <span className="text-ui text-ink leading-snug flex-1 min-w-0">{p}</span>
                          <IconMessageCircle
                            size={16}
                            stroke={1.7}
                            className="text-faint shrink-0 mt-0.5"
                            aria-hidden
                          />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {/* More */}
              <section className="mt-5 pb-1">
                <h3 className="inline-flex items-center gap-1.5 text-body font-semibold text-ink mb-2.5">
                  <IconListDetails size={16} stroke={1.7} className="text-muted" aria-hidden />
                  更多
                </h3>
                {publicId ? (
                  <div className="rounded-xl bg-paper border border-line px-3 py-2.5 text-ui text-muted">
                    编号：{publicId}
                  </div>
                ) : (
                  <div className="rounded-xl bg-paper border border-line px-3 py-2.5 text-ui text-muted">
                    来源：{developer}
                  </div>
                )}
                {!row.persona && row.source === "admin" ? (
                  <p className="text-meta text-faint mt-2">
                    来自管理端目录
                    {row.remote?.hasPackage ? "，可访问时会自动同步同事包。" : "，尚未上传同事包。"}
                  </p>
                ) : null}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Guide strip (top shopping cards) ---------------- */

const GUIDE_VISIBLE = 4;

function CoworkerGuideStrip({
  cards,
  onOpenPersona,
}: {
  cards: CoworkerCarouselDto[];
  onOpenPersona?: (id: string) => void;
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
    // Jump roughly one viewport card (~1/4 strip).
    el.scrollBy({ left: dir * Math.max(180, Math.floor(el.clientWidth / GUIDE_VISIBLE)), behavior: "smooth" });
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
    <div className="relative mb-4 min-w-0" data-testid="coworker-guide-strip">
      <div ref={scrollRef} className="overflow-x-auto coworker-kit-chip-scroll">
        <div className="flex gap-3" style={{ width: trackWidth }}>
          {cards.map((card) => {
            const tone = card.themeColor?.trim() || toneFor(String(card.carouselId));
            // Hide worker personas from guide entries — solo/lead only.
            const items = (card.items || [])
              .filter((it) => inferTeamRole(it.personaKey || "", it.displayName) !== "worker")
              .slice(0, 3);
            const cover = resolveAdminAssetUrl(card.coverUrl);
            return (
              <article
                key={card.carouselId}
                className="coworker-guide-card min-w-0 flex-1 rounded-xl2 border border-line bg-panel overflow-hidden"
              >
                <div
                  className="relative h-[96px] bg-cover bg-center"
                  style={{
                    backgroundColor: tone,
                    backgroundImage: cover ? `url(${cover})` : undefined,
                  }}
                >
                  {/* Light bottom scrim only — keep cover bright, still readable for white title */}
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
                      const label = it.displayName?.trim() || it.personaKey;
                      return (
                        <li key={`${card.carouselId}-${it.personaKey}`}>
                          <button
                            type="button"
                            className="w-full text-left text-ui inline-flex items-center justify-between gap-2 rounded-md px-1 py-0.5 text-ink hover:bg-chromeHover"
                            disabled={!it.personaKey}
                            title={label}
                            onClick={() => {
                              if (it.personaKey) onOpenPersona?.(it.personaKey);
                            }}
                          >
                            <span className="truncate">{label}</span>
                            <IconChevronRight size={14} stroke={1.8} className="shrink-0 text-faint" />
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

/* ---------------- Skills ---------------- */

function SkillsPane({
  query,
  installedOnly,
  onManage,
  onCreateSkill,
}: {
  query: string;
  installedOnly: boolean;
  onManage: () => void;
  onCreateSkill?: (description: string) => void;
}) {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<SkillSort>("mixed");
  const [tag, setTag] = useState("all");
  const [featuredOffset, setFeaturedOffset] = useState(0);

  const reload = () =>
    listSkills()
      .then(setSkills)
      .catch(() => setSkills([]))
      .finally(() => setLoading(false));

  useEffect(() => {
    reload();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let rows = skills.filter((s) => {
      if (installedOnly && !s.enabled) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        (s.description || "").toLowerCase().includes(q)
      );
    });
    if (sort === "usage" || sort === "installs")
      rows = [...rows].sort((a, b) => metricFor(b.name).localeCompare(metricFor(a.name)));
    else if (sort === "new") rows = [...rows].reverse();
    return rows;
  }, [skills, query, installedOnly, sort]);

  const featured = useMemo(() => {
    if (filtered.length === 0) return [];
    const a = filtered[featuredOffset % filtered.length];
    const b = filtered[(featuredOffset + 1) % filtered.length];
    return a === b ? [a] : [a, b];
  }, [filtered, featuredOffset]);

  const tags = useMemo(() => {
    // Skills don't carry categories — offer All + scope chips.
    return ["all", "global", "project"] as const;
  }, []);

  const byTag = useMemo(() => {
    if (tag === "all") return filtered;
    return filtered.filter((s) => s.scope === tag);
  }, [filtered, tag]);

  const toggle = async (s: SkillRow) => {
    const r = await updateSkill(s.name, { enabled: !s.enabled });
    if (!r.ok) return;
    reload();
  };

  if (loading) {
    return <div className="text-ui text-muted py-10 text-center">{t("coworker_kit.loading")}</div>;
  }

  if (skills.length === 0) {
    return (
      <div className="rounded-xl2 border border-line bg-panel px-6 py-14 text-center">
        <div className="text-heading font-semibold text-ink">{t("coworker_kit.skills_empty_title")}</div>
        <p className="text-ui text-muted mt-1.5 max-w-md mx-auto">{t("coworker_kit.skills_empty_sub")}</p>
        <div className="mt-4 flex items-center justify-center gap-2">
          <button
            type="button"
            className="text-ui px-3 py-1.5 rounded-lg bg-ink text-white"
            onClick={onManage}
          >
            {t("skills.add_skill")}
          </button>
          {onCreateSkill && (
            <button
              type="button"
              className="text-ui px-3 py-1.5 rounded-lg border border-line bg-panel"
              onClick={() => onCreateSkill("")}
            >
              {t("skills.door_ai")}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section>
      {!installedOnly && featured.length > 0 && (
        <div className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-heading font-semibold">{t("coworker_kit.featured_skills")}</h2>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-meta text-muted hover:text-ink"
              onClick={() => setFeaturedOffset((n) => n + 2)}
            >
              <IconRefresh size={14} stroke={1.7} aria-hidden />
              {t("coworker_kit.shuffle")}
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {featured.map((s) => (
              <SkillCard key={`feat-${s.name}`} skill={s} onToggle={() => toggle(s)} featured />
            ))}
          </div>
        </div>
      )}

      <h2 className="text-heading font-semibold mb-3">{t("coworker_kit.recommended")}</h2>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-4">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {tags.map((id) => (
            <Chip
              key={id}
              active={tag === id}
              onClick={() => setTag(id)}
              label={
                id === "all"
                  ? t("coworker_kit.tag_all")
                  : id === "global"
                    ? t("coworker_kit.tag_global_scope")
                    : t("coworker_kit.tag_project_scope")
              }
            />
          ))}
        </div>
        <SortPills
          value={sort}
          options={[
            ["mixed", "coworker_kit.sort_mixed"],
            ["usage", "coworker_kit.sort_usage"],
            ["installs", "coworker_kit.sort_installs"],
            ["new", "coworker_kit.sort_new"],
          ]}
          onChange={setSort}
        />
      </div>

      {byTag.length === 0 ? (
        <div className="rounded-xl2 border border-line bg-panel px-5 py-10 text-center text-muted text-ui">
          {t("coworker_kit.empty_skills")}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {byTag.map((s) => (
            <SkillCard key={s.name} skill={s} onToggle={() => toggle(s)} />
          ))}
        </div>
      )}
    </section>
  );
}

function SkillCard({
  skill,
  onToggle,
  featured,
}: {
  skill: SkillRow;
  onToggle: () => void;
  featured?: boolean;
}) {
  return (
    <article
      className={
        "rounded-xl2 border border-line bg-panel px-4 py-4 flex gap-3.5 hover:border-lineStrong transition-colors " +
        (featured ? "min-h-[96px]" : "")
      }
      data-testid={`coworker-kit-skill-${skill.name}`}
    >
      <div
        className="w-14 h-14 rounded-xl shrink-0 grid place-items-center text-white"
        style={{ background: toneFor(skill.name) }}
        aria-hidden
      >
        <IconCategory2 size={26} stroke={1.6} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className="text-body font-semibold text-ink truncate">{skill.name}</div>
          <button
            type="button"
            className={
              "shrink-0 w-8 h-8 rounded-md grid place-items-center border " +
              (skill.enabled
                ? "bg-ok/15 border-ok/30 text-ok"
                : "bg-paper border-line text-muted hover:text-ink")
            }
            onClick={onToggle}
            aria-label={skill.enabled ? "disable" : "enable"}
          >
            {skill.enabled ? <IconCheck size={16} stroke={2} /> : <IconPlus size={16} stroke={2} />}
          </button>
        </div>
        <p className="text-ui text-muted mt-0.5 line-clamp-2 leading-snug">
          {skill.description || "—"}
        </p>
        <div className="mt-2 inline-flex items-center gap-3 text-ui text-faint">
          <span className="inline-flex items-center gap-1">
            <IconBolt size={15} stroke={1.7} className="text-warnInk" aria-hidden />
            {metricFor(skill.name, 1)}
          </span>
          <span className="inline-flex items-center gap-1">
            <IconDownload size={15} stroke={1.7} aria-hidden />
            {metricFor(skill.name + "-dl", 2)}
          </span>
        </div>
      </div>
    </article>
  );
}

/* ---------------- Connectors ---------------- */

function ConnectorsPane({
  query,
  onConfigureConnector,
}: {
  query: string;
  onConfigureConnector?: (name: string) => void;
}) {
  const { t } = useTranslation();
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [cloud, setCloud] = useState<CloudStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState<Connector | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  const refresh = () => {
    getConnectors()
      .then(setConnectors)
      .catch(() => setConnectors([]))
      .finally(() => setLoading(false));
    getCloudStatus().then(setCloud).catch(() => setCloud(null));
  };

  useEffect(() => {
    refresh();
    const tmr = setInterval(refresh, 5000);
    return () => clearInterval(tmr);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return connectors.filter((c) => {
      if (!c.available && !c.connected) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.name.includes(q) ||
        (c.blurb || "").toLowerCase().includes(q) ||
        (c.aliases || []).some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [connectors, query]);

  if (detail) {
    return (
      <div>
        <button type="button" className="text-ui text-accent mb-3" onClick={() => setDetail(null)}>
          ← {t("coworker_kit.back_marketplace")}
        </button>
        <ConnectorsSection
          key={detail}
          initialDetail={detail}
          onConfigure={(name) => {
            setDetail(null);
            onConfigureConnector?.(name);
          }}
        />
      </div>
    );
  }

  if (loading) {
    return <div className="text-ui text-muted py-10 text-center">{t("coworker_kit.loading")}</div>;
  }

  return (
    <section>
      {filtered.length === 0 ? (
        <div className="rounded-xl2 border border-line bg-panel px-5 py-10 text-center text-muted text-ui">
          {t("coworker_kit.empty_connectors")}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((c) => (
            <article
              key={c.name}
              className="rounded-xl2 border border-line bg-panel px-4 py-3.5 flex gap-3.5 items-start hover:border-lineStrong transition-colors"
              data-testid={`coworker-kit-connector-${c.name}`}
            >
              <ConnectorBadge connector={c} size={48} title={c.title} />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    className="text-left min-w-0"
                    onClick={() => setDetail(c.name)}
                  >
                    <div className="text-body font-semibold text-ink truncate inline-flex items-center gap-1.5">
                      {c.connected && <span className="w-1.5 h-1.5 rounded-full bg-ok shrink-0" />}
                      {c.title}
                    </div>
                    <p className="text-ui text-muted mt-0.5 line-clamp-2 leading-snug">
                      {c.blurb || c.about || "—"}
                    </p>
                  </button>
                  <button
                    type="button"
                    className={
                      "shrink-0 w-8 h-8 rounded-md grid place-items-center border " +
                      (c.connected
                        ? "bg-ok/15 border-ok/30 text-ok"
                        : "bg-paper border-line text-muted hover:text-ink")
                    }
                    title={c.connected ? t("connector.connected") : t("connector.connect")}
                    onClick={() => {
                      if (c.connected) setDetail(c.name);
                      else if (c.name === "slack" || c.name === "github") onConfigureConnector?.(c.name);
                      else setConnecting(c);
                    }}
                  >
                    {c.connected ? <IconCheck size={16} stroke={2} /> : <IconPlus size={16} stroke={2} />}
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {connecting && (
        <AddConnectionModal
          c={connecting}
          cloud={cloud}
          onClose={() => setConnecting(null)}
          onChanged={() => {
            setConnecting(null);
            refresh();
          }}
        />
      )}
    </section>
  );
}

/* ---------------- shared chrome ---------------- */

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
