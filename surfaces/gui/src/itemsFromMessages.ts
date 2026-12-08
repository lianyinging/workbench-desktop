// Maps the raw transcript from GET /v1/sessions/{id}/messages into the GUI's `Item[]` model.
// Extracted from App.tsx so it can be unit-tested without standing up the whole app.
//
// A connector-delivered user message carries a structured `source` sidecar (§3.1); when present it
// becomes a `connector` item (rendered as ConnectorMessageCard) instead of a plain user bubble. This
// generalizes to any connector via the registry — no Slack special-casing here.

import type { ConversationMessage } from "./api";
import { localizeServerNotice } from "./localizeServerNotice";
import type { Attachment, Item } from "./types";

export function itemsFromMessages(messages: ConversationMessage[]): Item[] {
  const items: Item[] = [];
  // Index tool results by tool_call_id so replayed tool rows can show their output
  // (the live view gets this from `tool_finished` events; on replay it's the `role:"tool"` msgs).
  const results: Record<string, string> = {};
  // `_display` sidecar on a tool message = user-facing metadata the agent never saw
  // (e.g. how many hits the privacy filters hid) — surfaces on the tool card.
  const hiddenCounts: Record<string, number> = {};
  // Approval provenance (owner ruling 2026-08-24): who cleared (or refused) the call —
  // "reviewer"/"bypass"/"user"/"reviewer_denied" — persisted in the same sidecar so the
  // quiet chips survive reload.
  const approvalMeta: Record<string, { origin: string; note?: string; grant?: string; effect?: string; tier?: string }> = {};
  // OPE-238: the call's outcome, persisted with the result so a reload shows what the live
  // view showed: a failed status, and a shell command's exit code / time-out / background start.
  const outcomes: Record<string, { status?: string; exitCode?: number | null; timedOut?: boolean; background?: boolean }> = {};
  for (const m of messages || []) {
    if (m.role === "tool" && m.tool_call_id) {
      results[m.tool_call_id] =
        typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      const hidden = Number(m._display?.hidden_by_filters || 0);
      if (hidden > 0) hiddenCounts[m.tool_call_id] = hidden;
      if (m._display?.approval_origin)
        approvalMeta[m.tool_call_id] = {
          origin: String(m._display.approval_origin),
          ...(m._display.approval_note ? { note: String(m._display.approval_note) } : {}),
          ...(m._display.approval_grant ? { grant: String(m._display.approval_grant) } : {}),
          ...(m._display.approval_effect ? { effect: String(m._display.approval_effect) } : {}),
          ...(m._display.approval_tier ? { tier: String(m._display.approval_tier) } : {}),
        };
      const d = m._display && typeof m._display === "object" ? (m._display as any) : null;
      if (d && (d.status || "exit_code" in d || d.timed_out || d.background))
        outcomes[m.tool_call_id] = {
          ...(d.status ? { status: String(d.status) } : {}),
          ...("exit_code" in d ? { exitCode: typeof d.exit_code === "number" ? d.exit_code : null } : {}),
          ...(d.timed_out ? { timedOut: true } : {}),
          ...(d.background ? { background: true } : {}),
        };
    }
  }
  for (const m of messages || []) {
    if (m.role === "user") {
      // Connector message → structured card; the framed `content` stays for the model, but display
      // renders from the source sidecar.
      if (m.source?.connector) {
        items.push({ kind: "connector", source: m.source });
        continue;
      }
      const user = userItemFromContent(m.content);
      // Force-run (`/skill …`): `_display` holds the user's literal line; `content` carries
      // the model-facing framing. Render what the user typed — one truthful bubble.
      if (typeof m._display === "string" && m._display) user.text = m._display;
      // `ts` (unix seconds) is the server's canonical-message stamp; older sessions have none.
      if (typeof m.ts === "number") user.ts = m.ts;
      // The server's message id: the trace index joins the message to its turn by it (UX-060).
      if (typeof (m as any).mid === "string") user.mid = (m as any).mid;
      if (user.text || user.attachments?.length) items.push(user);
    } else if (m.role === "assistant") {
      if (m.content || m.reasoning)
        items.push({
          kind: "assistant",
          text: m.content || "",
          ...(typeof m.ts === "number" ? { ts: m.ts } : {}),
          ...(m.reasoning ? { reasoning: m.reasoning } : {}),
          ...(typeof (m as any).mid === "string" ? { mid: (m as any).mid } : {}),
        });
      for (const tc of m.tool_calls || []) {
        let args: any = {};
        try {
          args = JSON.parse(tc.function?.arguments || "{}");
        } catch {
          args = {};
        }
        const preview = results[tc.id];
        const hidden = hiddenCounts[tc.id];
        const meta = approvalMeta[tc.id];
        const outcome = outcomes[tc.id] || {};
        // A denial (by the reviewer or the user) must not replay as a green step — and a
        // call that failed must not either (it changed nothing).
        const denied = meta && (meta.origin === "reviewer_denied" || meta.grant === "deny");
        items.push({
          kind: "tool",
          id: tc.id,
          ...(tc.id ? { callId: tc.id } : {}),
          name: tc.function?.name,
          args,
          status: denied ? "denied" : outcome.status || "ok",
          preview,
          ...("exitCode" in outcome ? { exitCode: outcome.exitCode } : {}),
          ...(outcome.timedOut ? { timedOut: true } : {}),
          ...(outcome.background ? { background: true } : {}),
          ...(hidden ? { hidden } : {}),
          ...(meta ? { approvalOrigin: meta.origin } : {}),
          ...(meta?.effect ? { effect: meta.effect } : {}),
          ...(meta?.tier ? { tier: meta.tier } : {}),
          ...(meta?.note
            ? meta.origin === "reviewer_denied"
              ? { reviewerReason: meta.note }
              : { approvalNote: meta.note }
            : {}),
          ...(meta?.grant ? { approvalGrant: meta.grant } : {}),
        });
      }
    } else if (m.role === "notice") {
      // Mode tips are composer chrome, not dialogue — skip on replay too.
      if (m.kind === "mode_notice" || m.kind === "mode_switch") {
        continue;
      }
      // Persisted markers (engine `_append_notice`): error/interrupted/model-switch survive
      // reload exactly like the live view rendered them. An error notice is retriable —
      // the Transcript only offers the button when it's the transcript tail.
      items.push(
        m.kind === "interrupted"
          ? { kind: "notice", tone: "warn", text: localizeServerNotice("Interrupted.") }
          : m.kind === "model_switch"
            ? { kind: "notice", tone: "info", text: localizeServerNotice(m.text || "Model switched") }
            : m.kind === "compacted"
              ? // The subtle "compacted here" divider (OPE-27) — the transcript itself is intact.
                {
                  kind: "notice",
                  tone: "info",
                  text: localizeServerNotice(m.text || "Context compacted", "app.notice.context_compacted"),
                }
              : m.kind === "mcp_error"
                ? // A configured MCP server failed to start for this session — informational,
                  // NOT retriable (retry re-runs the model turn, which can't fix a dead server).
                  // Renders as one quiet line + disclosure. Legacy notices (persisted before
                  // the `server` field existed) recover the name from their own text, so old
                  // transcripts collapse too instead of keeping the wall of stderr.
                  mcpNoticeItem(m)
                : m.kind === "project_presence" || m.kind === "export_notice"
                  ? // Grant-time pointer (pass 20): the granted folder already has
                    // memory/board — informational, one quiet line. The OB-6 notice (a
                    // company policy sends this session's content) reads the same way.
                    { kind: "notice", tone: "info", text: m.text || "" }
                  : m.kind === "reviewer_paused"
                    ? // §8.4 breaker: auto-approve paused itself for the rest of the turn.
                      {
                        kind: "notice",
                        tone: "info",
                        text: localizeServerNotice(
                          m.text || "Auto-approve paused for the rest of this turn.",
                        ),
                      }
                      : m.kind === "truncated"
                        ? // OPE-171: the turn stopped after repeated output-limit cut-offs with no
                          // action. Retriable like an error: a fresh attempt usually acts.
                          { kind: "notice", tone: "warn", text: m.text || "Stopped: reply cut off at the output-token limit.", retriable: true }
                        : { kind: "notice", tone: "warn", text: "Error: " + (m.text || "unknown"), retriable: true },
      );
    }
    if (m.role === "tool" && m._display?.team_created) {
      const c = m._display.team_created;
      if (c.team_id && Array.isArray(c.workers)) items.push({ kind: "teamcreated", teamId: c.team_id, workers: c.workers, ts: m.ts });
    }
    // system messages are omitted; tool-result messages are folded into the tool row above
  }
  return items;
}

function mcpNoticeItem(m: ConversationMessage): Item {
  const text = typeof m.text === "string" ? m.text : "";
  const server =
    (m.server && String(m.server)) || (text.match(/MCP server [“"]([^”"]+)[”"]/) || [])[1];
  if (!server)
    return { kind: "notice", tone: "warn", text: text || "An MCP server failed to start" };
  // The old format appended a plain-text Settings pointer — the button replaces it.
  const detail = text.replace(/\s*—\s*see Settings ▸ Connectors\s*$/u, "");
  return {
    kind: "notice",
    tone: "warn",
    text: `MCP server “${server}” didn’t start — its tools are unavailable here`,
    server,
    detail: detail || undefined,
  };
}

/** Mirrors coworker/attachments.py `ATTACHED_TEXT_PREFIX` — must stay in sync. */
const ATTACHED_FILE_PREFIX = "[Attached file: ";

/**
 * Reverse `build_user_content`: an attached-file text part becomes an Attachment
 * so Transcript can rehydrate inline `@name` chips after refresh.
 */
function attachmentFromAttachedFilePart(raw: string): Attachment | null {
  if (!raw.startsWith(ATTACHED_FILE_PREFIX)) return null;
  const rest = raw.slice(ATTACHED_FILE_PREFIX.length);
  const close = rest.indexOf("]");
  if (close < 0) return null;
  const name = rest.slice(0, close).trim() || "file";
  const body = rest.slice(close + 1).replace(/^\n/, "");
  // Path-only chip (`kind: "file"`): single-line absolute path after the marker.
  const trimmed = body.trim();
  if (trimmed && !body.includes("\n") && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed)) {
    return { kind: "file", name, path: trimmed };
  }
  return { kind: "text", name, text: body };
}

/** Older image_url parts had no filename — recover `@name` tokens from the typed text. */
function recoverAnonymousImageNames(text: string, attachments: Attachment[]): Attachment[] {
  const taken = new Set(
    attachments.filter((a) => !(a.kind === "image" && a.name === "image")).map((a) => a.name),
  );
  const candidates = [...text.matchAll(/@([^\s@]+)/g)]
    .map((m) => m[1])
    .filter((n) => n && !taken.has(n));
  let i = 0;
  return attachments.map((a) => {
    if (a.kind !== "image" || a.name !== "image") return a;
    const name = candidates[i++];
    return name ? { ...a, name } : a;
  });
}

export function userItemFromContent(content: any): Extract<Item, { kind: "user" }> {
  if (typeof content === "string") return { kind: "user", text: content };
  if (!Array.isArray(content)) return { kind: "user", text: "" };

  const text: string[] = [];
  const attachments: Attachment[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && part.text) {
      const raw = String(part.text);
      const att = attachmentFromAttachedFilePart(raw);
      if (att) {
        attachments.push(att);
        continue;
      }
      text.push(raw);
    } else if (part.type === "image_url") {
      const url = part.image_url?.url;
      if (typeof url === "string" && url.startsWith("data:image/")) {
        const named =
          (typeof part.name === "string" && part.name.trim()) ||
          (typeof part.image_url?.filename === "string" && part.image_url.filename.trim()) ||
          "image";
        const path = typeof part.path === "string" && part.path.trim() ? part.path.trim() : undefined;
        attachments.push({
          kind: "image",
          name: named,
          data_url: url,
          ...(path ? { path } : {}),
        });
      }
    } else if (part.type === "file") {
      // PDF part from build_user_content — keep a chip; data_url optional for replay size.
      const name = String(part.file?.filename || "attachment.pdf");
      const data = part.file?.file_data;
      if (typeof data === "string" && data.startsWith("data:application/pdf")) {
        attachments.push({ kind: "pdf", name, data_url: data });
      } else {
        attachments.push({ kind: "pdf", name });
      }
    }
  }
  const joined = text.join("\n\n");
  return {
    kind: "user",
    text: joined,
    attachments: recoverAnonymousImageNames(joined, attachments),
  };
}
