// Prints how often each platform's build was downloaded, from the download counts GitHub keeps for
// every release file. GitHub counts anonymously: no IP, no user, nothing but a number per file, and
// the app sends nothing of its own, so this is the only analytics there is.
//
//   bun run downloads            totals per platform, then per version
//   bun run downloads --all      also every file of every release
//
// Fresh installs and updates share some files, so read the columns this way:
//   macOS    .dmg is a fresh install; .app.tar.gz is the updater fetching a new version.
//   Windows  the updater fetches the same .exe or .msi a fresh install does: both are counted together.
//   checks   latest.json is fetched each time the app looks for an update: a rough measure of use.
// Each file counts every download, retries and repeat downloads included, and bots that fetch it.

const REPO = "WaldoJoubert-GH/tri-code";

type Asset = { name: string; download_count: number };
type Release = { tag_name: string; published_at: string; draft: boolean; assets: Asset[] };

const COLUMNS = [
  { key: "win-exe", label: "Windows .exe", match: (n: string) => n.endsWith("-setup.exe") },
  { key: "win-msi", label: "Windows .msi", match: (n: string) => n.endsWith(".msi") },
  { key: "mac-arm", label: "macOS ARM", match: (n: string) => n.endsWith("_aarch64.dmg") },
  { key: "mac-intel", label: "macOS Intel", match: (n: string) => n.endsWith("_x64.dmg") },
  { key: "mac-upd", label: "macOS updates", match: (n: string) => n.endsWith(".app.tar.gz") },
  { key: "checks", label: "update checks", match: (n: string) => n === "latest.json" },
] as const;

async function releases(): Promise<Release[]> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  const all: Release[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}: ${await res.text()}`);
    const batch = (await res.json()) as Release[];
    all.push(...batch.filter((r) => !r.draft));
    if (batch.length < 100) return all;
  }
}

function count(r: Release): Record<string, number> {
  const row: Record<string, number> = {};
  for (const c of COLUMNS) row[c.key] = r.assets.filter((a) => c.match(a.name)).reduce((s, a) => s + a.download_count, 0);
  return row;
}

function table(head: string[], rows: (string | number)[][]) {
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells: (string | number)[]) =>
    cells.map((c, i) => (i === 0 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join("  ");
  console.log(line(head));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const r of rows) console.log(line(r));
}

const list = await releases();
const perRelease = list.map((r) => ({ r, row: count(r) }));
const total: Record<string, number> = Object.fromEntries(COLUMNS.map((c) => [c.key, 0]));
for (const { row } of perRelease) for (const c of COLUMNS) total[c.key] += row[c.key];

const windows = total["win-exe"] + total["win-msi"];
const macFresh = total["mac-arm"] + total["mac-intel"];
console.log(`${REPO}: ${list.length} releases\n`);
table(
  ["platform", "downloads"],
  [
    ["Windows (installs + updates)", windows],
    ["macOS fresh installs", macFresh],
    ["  Apple Silicon", total["mac-arm"]],
    ["  Intel", total["mac-intel"]],
    ["macOS updates", total["mac-upd"]],
    ["Update checks (latest.json)", total.checks],
  ],
);

console.log();
table(
  ["version", "date", ...COLUMNS.map((c) => c.label)],
  perRelease.map(({ r, row }) => [r.tag_name, r.published_at.slice(0, 10), ...COLUMNS.map((c) => row[c.key])]),
);

if (process.argv.includes("--all")) {
  for (const r of list) {
    console.log(`\n${r.tag_name}`);
    for (const a of r.assets) console.log(`  ${String(a.download_count).padStart(6)}  ${a.name}`);
  }
}
