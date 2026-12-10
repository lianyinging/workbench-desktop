import { getCachedSkills } from "./skills-catalog";

/** Model-facing trigger prose — not suitable as a human list subtitle / tip. */
export function isSkillTriggerProse(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    /^use this skill\b/i.test(t) ||
    /^whenever the user\b/i.test(t) ||
    /^use this skill any time\b/i.test(t) ||
    (t.length > 90 && /\b(whenever|any time|manipulate|involved in any way)\b/i.test(t))
  );
}

function truncateSkillLine(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, " ");
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** Pick the better human blurb: prefer fuller description over one-line tagline. */
export function pickHumanSkillBlurb(...candidates: Array<string | undefined | null>): string {
  const usable = candidates
    .map((c) => (c || "").trim())
    .filter((c) => c && !isSkillTriggerProse(c));
  if (!usable.length) return "";
  return usable.sort((a, b) => b.length - a.length)[0];
}

function catalogFor(name: string) {
  try {
    const n = name.trim();
    return getCachedSkills()?.find((s) => s.skillKey === n || s.name === n) ?? null;
  } catch {
    return null;
  }
}

/** Chip / slash-list title: market display name when available. */
export function skillDisplayTitle(name: string, description?: string): string {
  const n = (name || "").trim();
  const cat = catalogFor(n);
  const market = (cat?.name || "").trim();
  if (market && !isSkillTriggerProse(market)) {
    if (market !== n || !/\s/.test(market)) return market;
  }
  if (n && !isSkillTriggerProse(n) && (n.length <= 48 || !/\s/.test(n))) return n;
  const blob = `${n} ${description || ""}`;
  const ext = blob.match(/\.(docx|pptx|potx|xlsx|xls|pdf|csv|md|json)\b/i);
  if (ext) return ext[1].toLowerCase();
  if (n) return truncateSkillLine(n.split(/\s+/).slice(0, 4).join(" "), 40);
  return "skill";
}

/** Slash-list one-line summary (shorter). */
export function skillSlashSummary(name: string, description?: string): string {
  const n = (name || "").trim();
  const cat = catalogFor(n);
  const blurb = pickHumanSkillBlurb(cat?.description, description, cat?.tagline);
  return blurb ? truncateSkillLine(blurb, 120) : "";
}

/** Hover tip on skill chips — fuller human description. */
export function skillChipTip(name: string, description?: string): string {
  const n = (name || "").trim();
  const cat = catalogFor(n);
  const blurb = pickHumanSkillBlurb(cat?.description, description, cat?.tagline);
  if (blurb) return truncateSkillLine(blurb, 220);
  const title = skillDisplayTitle(n, description);
  return title && title !== n ? `${title} · /${n}` : `/${n}`;
}
