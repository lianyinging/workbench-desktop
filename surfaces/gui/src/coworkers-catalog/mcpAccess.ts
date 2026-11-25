/**
 * OPC desktop MCP proxy metadata — registers the admin-backed gateway in the local engine.
 */
import { getAdminBaseUrl } from "../adminPresence";
import { loggedFetch } from "../appRequestLog";
import { addMcpServer, getMcpServers, patchMcpServer } from "../api";
import { getAccessToken } from "../localAuth";
import type { OpcMcpAccessDto } from "./types";

const CACHE_KEY = "opc:mcp-access:cache";
const OPC_GATEWAY_NAME = "opc-gateway";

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

/** Register or refresh the opc-gateway MCP server in the local engine. */
export async function ensureOpcMcpProxy(): Promise<void> {
  const token = getAccessToken();
  if (!token) return;
  const access = getCachedMcpAccess();
  const rawUrl = access?.proxyUrl?.trim();
  if (!rawUrl) return;

  const url = resolveProxyUrl(rawUrl);
  const config = {
    type: "http",
    url,
    headers: { Authorization: `Bearer ${token}` },
  };

  try {
    const servers = await getMcpServers();
    const existing = servers.find((s) => s.name === OPC_GATEWAY_NAME);
    const authHeader = `Bearer ${token}`;
    if (existing) {
      const prev = existing.config ?? {};
      const urlSame = prev.url === url;
      const authSame = prev.headers?.Authorization === authHeader;
      if (!urlSame || !authSame) {
        await patchMcpServer(OPC_GATEWAY_NAME, { config: { ...prev, ...config } });
      }
    } else {
      await addMcpServer(OPC_GATEWAY_NAME, config);
    }
  } catch (err) {
    if (import.meta.env.DEV) {
      console.debug("[coworkers] opc-gateway MCP setup failed", err);
    }
  }
}