/** Message / turn clock labels from epoch seconds (local calendar day). */

function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** HH:mm in 24h local time. */
export function formatClockHm(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Relative day + clock for transcript / turn footers.
 * - today → HH:mm
 * - yesterday → 昨天 HH:mm (or "Yesterday …")
 * - day before → 前天 HH:mm
 * - older same year → M月D日 HH:mm
 * - older other year → YY年M月D日 HH:mm
 */
export function formatMessageTime(
  epochSeconds: number,
  opts?: { now?: Date; locale?: string },
): string {
  if (!Number.isFinite(epochSeconds)) return "";
  const when = new Date(epochSeconds * 1000);
  if (Number.isNaN(when.getTime())) return "";
  const now = opts?.now ?? new Date();
  const locale = opts?.locale ?? (typeof navigator !== "undefined" ? navigator.language : "zh");
  const zh = locale.toLowerCase().startsWith("zh");

  const dayDiff = Math.round(
    (startOfLocalDay(now) - startOfLocalDay(when)) / 86_400_000,
  );
  const hm = formatClockHm(when);

  if (dayDiff === 0) return hm;
  if (dayDiff === 1) return zh ? `昨天 ${hm}` : `Yesterday ${hm}`;
  if (dayDiff === 2) return zh ? `前天 ${hm}` : `2 days ago ${hm}`;

  const m = when.getMonth() + 1;
  const d = when.getDate();
  if (when.getFullYear() === now.getFullYear()) {
    return zh ? `${m}月${d}日 ${hm}` : `${m}/${d} ${hm}`;
  }
  const yy = String(when.getFullYear()).slice(-2);
  return zh ? `${yy}年${m}月${d}日 ${hm}` : `${yy}/${m}/${d} ${hm}`;
}
