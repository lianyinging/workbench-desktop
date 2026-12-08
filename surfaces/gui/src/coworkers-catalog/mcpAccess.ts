/**
 * OPC desktop MCP proxy metadata — registers the admin-backed gateway in the local engine.
 *
 * Product rule: admin configures coworker MCP tools → authorized desktop users get those
 * tools when chatting with that coworker. Packages often declare logical names like
 * `mcp: [股票]`, while the OPC proxy server is registered as `opc-gateway`. We register
 * both the canonical name and aliases from allowTools.mcpName / catalog logicalMcp so
 * persona `mcp:` scope matches.
 */
import { getAdminBaseUrl } from "../adminPresence";
import { loggedFetch } from "../appRequestLog";
import { addMcpServer, connectMcp, getMcpServers, patchMcpServer, reloadMcp } from "../api";
import { getAccessToken } from "../localAuth";
import { getCachedCoworkers } from "./catalog";
import type { OpcMcpAccessDto } from "./types";

const CACHE_KEY = "opc:mcp-access:cache";
export const OPC_GATEWAY_NAME = "opc-gateway";

let remoteCache: OpcMcpAccessDto | null = null;
let loading: Promise<OpcMcpAccessDto | null> | null = null;

export function getCachedMcpAccess(): OpcMcpAccessDto | null {
  if (remoteCache) return remoteCache;
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as OpcMcpAccessDto;
    if (parsed && typeof parsed === "object") {
      remoteCache = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function persist(data: OpcMcpAccessDto) {
  remoteCache = data;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

function resolveProxyUrl(proxyUrl: string): string {
  if (/^https?:\/\//i.test(proxyUrl)) return proxyUrl;
  const base = getAdminBaseUrl().replace(/\/$/, "");
  const path = proxyUrl.startsWith("/") ? proxyUrl : `/${proxyUrl}`;
  return `${base}${path}`;
}

/** Requires desktop login. Soft-fails to cache/null. */
export function loadMcpAccess(opts?: { force?: boolean }): Promise<OpcMcpAccessDto | null> {
  const token = getAccessToken();
  if (!token) return Promise.resolve(getCachedMcpAccess());
  if (loading && !opts?.force) return loading;
  loading = (async () => {
    try {
      const res = await loggedFetch(`${getAdminBaseUrl()}/opc/desktop/mcp-access`, {
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || (json && typeof json.code === "number" && json.code !== 200)) {
        throw new Error((json && (json.msg || json.message)) || `HTTP ${res.status}`);
      }
      const data = (json?.data ?? json) as OpcMcpAccessDto;
      if (data && typeof data === "object") {
        persist(data);
        return data;
      }
      return null;
    } catch (err) {
      if (import.meta.env.DEV) {
        console.debug("[coworkers] mcp-access fetch failed", err);
      }
      return getCachedMcpAccess();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

/** Logical MCP alias → coworkerId (for scoped proxy URL). */
function logicalAliasToCoworkerId(access: OpcMcpAccessDto | null): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of access?.allowTools || []) {
    const n = (t.mcpName || "").trim();
    if (!n || n === OPC_GATEWAY_NAME) continue;
    if (typeof t.coworkerId === "number" && !map.has(n)) {
      map.set(n, t.coworkerId);
    }
  }
  // Catalog tool rows (admin coworker MCP ceiling) often carry logicalMcp even when
  // allowTools.mcpName was blank historically — still need the persona-scoped alias.
  for (const c of getCachedCoworkers() || []) {
    const cid = typeof c.coworkerId === "number" ? c.coworkerId : Number(c.coworkerId);
    for (const t of c.tools || []) {
      const n = (t.logicalMcp || "").trim();
      if (!n || n === OPC_GATEWAY_NAME) continue;
      if (Number.isFinite(cid) && !map.has(n)) {
        map.set(n, cid);
      }
    }
  }
  return map;
}

function withCoworkerScope(proxyUrl: string, coworkerId: number): string {
  const join = proxyUrl.includes("?") ? "&" : "?";
  return `${proxyUrl}${join}coworkerId=${encodeURIComponent(String(coworkerId))}`;
}

type McpServerRow = Awaited<ReturnType<typeof getMcpServers>>[number];
type HttpMcpConfig = { type: string; url: string; headers: Record<string, string> };

/** Unwrap accidental `{ config: { … } }` nesting from older buggy patches. */
function flatHttpConfig(raw: Record<string, unknown> | undefined): Partial<HttpMcpConfig> {
  let cur: Record<string, unknown> | undefined = raw;
  for (let i = 0; i < 8 && cur && typeof cur.config === "object" && cur.config; i++) {
    cur = cur.config as Record<string, unknown>;
  }
  if (!cur) return {};
  const headers =
    cur.headers && typeof cur.headers === "object"
      ? (cur.headers as Record<string, string>)
      : undefined;
  return {
    type: typeof cur.type === "string" ? cur.type : undefined,
    url: typeof cur.url === "string" ? cur.url : undefined,
    headers,
  };
}

async function upsertHttpMcpServer(
  name: string,
  config: HttpMcpConfig,
  servers: McpServerRow[],
): Promise<McpServerRow[]> {
  const existing = servers.find((s) => s.name === name);
  const authHeader = config.headers.Authorization;
  if (existing) {
    const prev = flatHttpConfig(existing.config);
    const nested = !!(existing.config && typeof existing.config.config === "object");
    const urlSame = prev.url === config.url;
    const authSame = prev.headers?.Authorization === authHeader;
    if (urlSame && authSame && !nested) {
      return servers;
    }
    // Flat top-level PATCH — keeps last_test / trust. Do NOT wrap in `{ config }`
    // (that nested forever and corrupted mcp.json). `config: null` drops a bad nest.
    await patchMcpServer(name, {
      type: config.type,
      url: config.url,
      headers: config.headers,
      ...(nested ? { config: null } : {}),
    });
    return servers.map((s) => (s.name === name ? { ...s, config } : s));
  }
  await addMcpServer(name, config);
  return [...servers, { name, config } as McpServerRow];
}

/** Kick connect for OPC-managed servers that are not live yet (restart-safe). */
async function reconnectOpcMcpServers(names: string[]): Promise<void> {
  if (!names.length) return;
  let listed: McpServerRow[] = [];
  try {
    listed = await getMcpServers();
  } catch {
    return;
  }
  const want = new Set(names);
  await Promise.all(
    listed
      .filter((s) => want.has(s.name) && s.enabled !== false)
      .filter((s) => s.status !== "connected" && s.status !== "authorizing")
      .map((s) => connectMcp(s.name).catch(() => undefined)),
  );
}

/**
 * Register or refresh the opc-gateway MCP server, plus aliases for each logical
 * MCP name declared on the user's allowlist (e.g. 「股票」).
 * After sync, auto-tests any that are not already connected so a desktop restart
 * does not leave the Connectors page stuck on「未测试」.
 */
export async function ensureOpcMcpProxy(): Promise<void> {
  const token = getAccessToken();
  if (!token) return;
  const access = getCachedMcpAccess();
  const rawUrl = access?.proxyUrl?.trim();
  if (!rawUrl) return;

  const url = resolveProxyUrl(rawUrl);
  const baseConfig = {
    type: "http",
    url,
    headers: { Authorization: `Bearer ${token}` },
  };

  try {
    let servers = await getMcpServers();
    // Full merge endpoint for generic opc-gateway
    servers = await upsertHttpMcpServer(OPC_GATEWAY_NAME, baseConfig, servers);
    // Persona aliases (e.g. 股票) → scoped URL so tools/list hits one gateway only
    const aliasMap = logicalAliasToCoworkerId(access);
    const managed = [OPC_GATEWAY_NAME, ...aliasMap.keys()];
    for (const [alias, coworkerId] of aliasMap) {
      const scoped = {
        type: "http",
        url: withCoworkerScope(url, coworkerId),
        headers: { Authorization: `Bearer ${token}` },
      };
      servers = await upsertHttpMcpServer(alias, scoped, servers);
    }
    // Force the engine to re-read mcp.json so the next prepare_mcp_tools sees aliases.
    await reloadMcp().catch(() => undefined);
    await reconnectOpcMcpServers(managed);
  } catch (err) {
    if (import.meta.env.DEV) {
      console.debug("[coworkers] opc-gateway MCP setup failed", err);
    }
  }
}
