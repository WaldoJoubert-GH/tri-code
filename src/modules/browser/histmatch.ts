// Browser history without the app: what a visit is, keeping the list short, and the suggestions the
// address field makes from history and Favourites. history.ts stores it; address.tsx draws it.

/** One address in a Browser Profile's history, with its last visit. */
export type Visit = {
  url: string;
  title: string;
  icon?: string;
  /** How many times it was opened. */ n: number;
  /** The last time, in ms. */ at: number;
  /** The projects it was opened in. */ projects: string[];
  /** For `localhost` and `file:` addresses, whose they are: the same address is another page on another host. */
  host?: string;
};

export type FavLike = { url: string; name: string; icon?: string };

/** A row under the address field. `go` and `search` rows have no page of their own yet. */
export type Suggestion = { kind: "go" | "search" | "fav" | "hist"; url: string; title: string; icon?: string; at?: number; visit?: Visit };

export const KEEP_MS = 90 * 86_400_000;
export const MAX_VISITS = 5000;
const MAX_URL = 2000;
const MAX_ICON = 500;

/** The address to keep, or "" for one history leaves out: not a page, or too long. Sign-ins in it are dropped. */
export function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!/^(https?|file):$/.test(u.protocol)) return "";
    u.username = u.password = "";
    const s = u.toString();
    return s.length > MAX_URL ? "" : s;
  } catch {
    return "";
  }
}

const same = (v: Visit, url: string, host?: string) => v.url === url && v.host === host;
/** Drop what is too old or too many. `list` is newest first. */
export const prune = (list: Visit[], now: number) => list.filter((v) => now - v.at < KEEP_MS).slice(0, MAX_VISITS);

/** The list with a visit added at the top; an address already there moves up. */
export function addVisit(list: Visit[], v: { url: string; title: string; icon?: string; host?: string; project: string }, now: number): Visit[] {
  const old = list.find((x) => same(x, v.url, v.host));
  const icon = v.icon && v.icon.length <= MAX_ICON ? v.icon : old?.icon;
  const next: Visit = {
    url: v.url, title: v.title || old?.title || "", n: (old?.n ?? 0) + 1, at: now,
    projects: [...new Set([...(old?.projects ?? []), v.project])],
    ...(icon ? { icon } : {}), ...(v.host ? { host: v.host } : {}),
  };
  return prune([next, ...list.filter((x) => x !== old)], now);
}

/** The list with a later title or icon for an address it has. */
export function patchVisit(list: Visit[], url: string, host: string | undefined, patch: { title?: string; icon?: string }): Visit[] {
  if (patch.icon && patch.icon.length > MAX_ICON) return list;
  return list.map((v) => (same(v, url, host) ? { ...v, ...patch } : v));
}

export const removeVisit = (list: Visit[], gone: Visit) => list.filter((v) => !same(v, gone.url, gone.host));
/** Only what can be opened from a project on `host`. */
export const openableOn = (list: Visit[], host: string) => list.filter((v) => !v.host || v.host === host);

/** An address as it is shown and matched: no scheme, `www.` or last slash. */
export const bareUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
export const words = (q: string) => q.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").split(/\s+/).filter(Boolean);

const DAY = 86_400_000;

/** How well an entry fits the words typed; 0 when one of them isn't in it. */
function score(e: Entry, ws: string[], now: number): number {
  const u = bareUrl(e.url).toLowerCase(), t = e.title.toLowerCase();
  const titleWords = t.split(/[^\p{L}\p{N}]+/u);
  let s = 0;
  for (const w of ws) {
    if (u.startsWith(w)) s += 60;
    else if (titleWords.some((x) => x.startsWith(w))) s += 40;
    else if (u.includes(w) || t.includes(w)) s += 15;
    else return 0;
  }
  return s + (e.fav ? 25 : 0) + (e.here ? 10 : 0) + 8 * Math.log2(1 + e.n) + 20 * Math.exp(-(now - e.at) / (7 * DAY));
}

type Entry = { url: string; title: string; icon?: string; n: number; at: number; here: boolean; fav: boolean; visit?: Visit };

/** What to finish a typed address with: the rest of the site, then one path step at a time, so a
 *  whole address typed is never made longer. */
export function completion(q: string, url: string): { text: string; url: string } | null {
  if (!q || /\s|^https?:|\/$/i.test(q) || !/^https?:/i.test(url)) return null;
  const b = bareUrl(url);
  if (!b.toLowerCase().startsWith(q.toLowerCase())) return null;
  const rest = b.slice(q.length);
  const end = rest.search(/[/?#]/);
  const text = b.slice(0, end < 0 ? b.length : q.length + end);
  if (text.length <= q.length) return null;
  return { text, url: new URL(url.match(/^https?:\/\/(www\.)?/i)![0] + text).toString() };
}

export type SuggestInput = {
  /** What is typed. */ q: string;
  visits: Visit[]; favs: FavLike[]; project: string; now: number;
  /** Where the typed text goes by itself: an address, or a search. */ target: string; isSearch: boolean;
  /** Finish the text in the field (not while deleting). */ complete: boolean;
};

/** The rows for what is typed and the text the field is finished with. The first row is what Enter opens. */
export function suggest(i: SuggestInput): { rows: Suggestion[]; text?: string } {
  const favUrls = new Set(i.favs.map((f) => f.url));
  if (!i.q) {
    const recent = i.visits.filter((v) => !favUrls.has(v.url)).slice(0, 5);
    return { rows: [...i.favs.map((f): Suggestion => ({ kind: "fav", url: f.url, title: f.name, icon: f.icon })), ...recent.map(visitRow)] };
  }
  const byUrl = new Map(i.visits.map((v) => [v.url, v]));
  const entries: Entry[] = i.favs.map((f) => {
    const v = byUrl.get(f.url);
    return { url: f.url, title: f.name, icon: f.icon ?? v?.icon, n: v?.n ?? 0, at: v?.at ?? 0, here: true, fav: true };
  });
  for (const v of i.visits) if (!favUrls.has(v.url)) entries.push({ url: v.url, title: v.title, icon: v.icon, n: v.n, at: v.at, here: v.projects.includes(i.project), fav: false, visit: v });
  const ws = words(i.q);
  const hits = (ws.length ? entries : [])
    .map((e) => [score(e, ws, i.now), e] as const)
    .filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0])
    .map(([, e]) => e);
  const row = (e: Entry): Suggestion => (e.visit ? visitRow(e.visit) : { kind: "fav", url: e.url, title: e.title, icon: e.icon });

  let done: { text: string; url: string } | null = null;
  if (i.complete) for (const e of hits) if ((done = completion(i.q, e.url))) break;
  const known = done && hits.find((e) => bareUrl(e.url) === done!.text);
  const top: Suggestion[] = !done ? [] : known ? [row(known)] : [{ kind: "go", url: done.url, title: done.text }];
  const typed: Suggestion = { kind: i.isSearch ? "search" : "go", url: i.target, title: i.q };
  return { rows: [...top, typed, ...hits.filter((e) => e !== known).slice(0, 6).map(row)], ...(done ? { text: i.q + done.text.slice(i.q.length) } : {}) };
}

const visitRow = (v: Visit): Suggestion => ({ kind: "hist", url: v.url, title: v.title, icon: v.icon, at: v.at, visit: v });
