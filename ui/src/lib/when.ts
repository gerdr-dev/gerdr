import { t } from "./i18n";

/**
 * When something last happened, the one way every list writes it: just now, minutes ago within the hour, then the
 * clock time today (16:53), yesterday, the date this year (12/11), the date with its year before that (2025/12/11).
 *
 * Each list used to write its own (eight copies: "3 天前", "3d", "5 分"…), and once past a day they all became counts
 * of days: a list of conversations left a week read 8d 8d 9d 13d, harder to place than dates (the person, 2026-12-19:
 * 「应该是所有列表的时间都应该一样的吧，大家都公用的」). `short`: "3m" for a column a few dozen pixels wide (the phone's
 * rows, the file tree). `now`: the clock a ticking list goes by.
 * `clock`: the hour and minute after a day too (昨天 16:53, 12/11 16:53), where there is room for it: ⌘K, whose rows
 * from one day all read the same date (the person, 2026-12-24); the lists beside it keep the date alone.
 */
export function when(at: string | number | undefined, opts?: { short?: boolean; now?: number; clock?: boolean }): string {
  if (at == null || at === "") return "";
  const ms = typeof at === "number" ? at : Date.parse(at);
  if (!ms || Number.isNaN(ms)) return "";
  const now = opts?.now ?? Date.now();
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 45) return t("nav.justNow");
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return opts?.short ? `${m}m` : t("nav.minutesAgo", { n: m });
  const d = new Date(ms);
  const today = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === today.toDateString()) return hm;
  const tail = opts?.clock ? ` ${hm}` : "";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return t("nav.yesterday") + tail;
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return (d.getFullYear() === today.getFullYear() ? md : `${d.getFullYear()}/${md}`) + tail;
}
