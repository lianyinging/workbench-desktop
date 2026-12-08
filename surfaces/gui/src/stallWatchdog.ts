/** Stall watchdog prefs: quiet-turn warn → ask card → optional auto-stop. */

export type StallWatchdogSettings = {
  enabled: boolean;
  /** Quiet seconds before the soft "still waiting" hint. */
  warn_sec: number;
  /** Quiet seconds before the in-transcript ask card (no interrupt yet). */
  ask_sec: number;
  /** When true, interrupt after auto_stop_sec of total quiet. */
  auto_stop: boolean;
  /** Quiet seconds before hard interrupt (only if auto_stop). */
  auto_stop_sec: number;
};

export const STALL_WATCHDOG_DEFAULTS: StallWatchdogSettings = {
  enabled: true,
  warn_sec: 90,
  ask_sec: 300,
  auto_stop: false,
  auto_stop_sec: 900,
};

const SEC_MIN = 15;
const SEC_MAX = 3600;

function clampSec(n: unknown, fallback: number): number {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.max(SEC_MIN, Math.min(Math.round(v), SEC_MAX));
}

/** Normalize a partial/raw prefs object into a consistent StallWatchdogSettings. */
export function normalizeStallWatchdog(raw?: Partial<StallWatchdogSettings> | null): StallWatchdogSettings {
  const d = STALL_WATCHDOG_DEFAULTS;
  if (!raw || typeof raw !== "object") return { ...d };
  let warn = clampSec(raw.warn_sec, d.warn_sec);
  let ask = clampSec(raw.ask_sec, d.ask_sec);
  let stop = clampSec(raw.auto_stop_sec, d.auto_stop_sec);
  if (ask < warn) ask = warn;
  if (stop < ask) stop = ask;
  return {
    enabled: raw.enabled !== false,
    warn_sec: warn,
    ask_sec: ask,
    auto_stop: raw.auto_stop === true,
    auto_stop_sec: stop,
  };
}
