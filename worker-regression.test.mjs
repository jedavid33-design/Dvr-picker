// Regression test for the 20/20 2026-09-25 fix:
//  - TVDB's "TBA" stub title must not clobber TMDB's real title during reconcile.
//  - The 20/20 season offset (-1) must correct S50 -> S49 for normal seasons
//    while leaving TVmaze's year-based season (2026) untouched.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "worker.js"), "utf8");
// Strip the `export default { ... };` block (lines ~21-109) so the pure
// functions load in node. Find its end by brace matching.
const start = src.indexOf("export default {");
if (start < 0) throw new Error("export default not found");
let depth = 0, end = -1;
for (let i = src.indexOf("{", start); i < src.length; i++) {
  const ch = src[i];
  if (ch === "{") depth++;
  else if (ch === "}") { depth--; if (depth === 0) { end = i; break; } }
}
if (end < 0) throw new Error("export block end not found");
// Skip the trailing semicolon after the closing brace.
const body = src.slice(0, start) + src.slice(end + 1).replace(/^;/, "");
// Provide fetch-free stubs for anything the top-level scope might touch.
const sandbox = { fetch: async () => { throw new Error("no network in test"); } };
const factory = new Function("fetch", `${body}\nreturn { normalize, normalizeMazeEpisode, normalizeTmdbEpisode, normalizeTvdbEpisode, normalizeEpisodateEpisode, episodeSignature, reconcileProviderEpisodes, dedupeEpisodes, dedupeBackfillEpisodeDates, isPlaceholderEpisodeTitle, applyShowSeasonOffset, cachedProviderJson };`);
const F = factory(sandbox.fetch);

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`PASS  ${name}`); }
  else { failures++; console.log(`FAIL  ${name}${detail ? "  -> " + detail : ""}`); }
}

// --- Scenario 1: the exact 20/20 2026-09-25 provider mix from the debug output
const maze = F.normalizeMazeEpisode(
  { id: 1, season: 2026, number: 22, name: "The Salem Strangler", airdate: "2026-09-25" },
  { id: 1401, name: "20/20" }, "20/20");
const tmdb = F.normalizeTmdbEpisode(
  { id: 999, season_number: 50, episode_number: 1, name: "The Salem Strangler", air_date: "2026-09-25" },
  "20/20", "20/20", 2035);
const tvdb = F.normalizeTvdbEpisode(
  { id: 11900628, seasonNumber: 50, number: 1, name: "TBA", aired: "2026-09-25" },
  "20/20", "20/20", 72289);

check("tvmaze year-season untouched by offset", maze.season === 2026, JSON.stringify(maze.season));
check("tmdb season corrected 50 -> 49", tmdb.season === 49, JSON.stringify(tmdb.season));
check("tmdb id embeds corrected season", tmdb.id.includes(":49:1:"), tmdb.id);
check("tvdb season corrected 50 -> 49", tvdb.season === 49, JSON.stringify(tvdb.season));
check("tvdb id embeds corrected season", tvdb.id.includes(":49:1:"), tvdb.id);

const reconciled = F.reconcileProviderEpisodes({ tvmaze: [maze], episodate: [], tmdb: [tmdb], tvdb: [tvdb] });
check("exactly one episode reconciled", reconciled.length === 1, JSON.stringify(reconciled.length));
const ep = reconciled[0] || {};
check("reconciled season is 49", ep.season === 49, JSON.stringify(ep));
check("reconciled number is 1", ep.number === 1, JSON.stringify(ep));
check("reconciled title is The Salem Strangler (not TBA)", ep.title === "The Salem Strangler", JSON.stringify(ep));
check("reconciled airdate preserved", ep.airdate === "2026-09-25", JSON.stringify(ep));

// --- Scenario 2: placeholder detection
for (const t of ["TBA", "tba", "T.B.A.", "TBD", "To Be Announced", "Untitled", "Episode 5", "Ep 12", "", null]) {
  check(`placeholder: ${JSON.stringify(t)}`, F.isPlaceholderEpisodeTitle(t) === true, "");
}
for (const t of ["The Salem Strangler", "Semifinals", "Episode Five", "TBA Special: Live"]) {
  check(`not placeholder: ${JSON.stringify(t)}`, F.isPlaceholderEpisodeTitle(t) === false, "");
}

// --- Scenario 3: winner keeps its own title when it is real (no regression)
const tvdbReal = F.normalizeTvdbEpisode(
  { id: 5, seasonNumber: 3, number: 2, name: "Real Title", aired: "2026-09-25" },
  "Some Show", "Some Show", 1);
const tmdbOther = F.normalizeTmdbEpisode(
  { id: 6, season_number: 3, episode_number: 2, name: "Other Title", air_date: "2026-09-25" },
  "Some Show", "Some Show", 2);
const r3 = F.reconcileProviderEpisodes({ tvmaze: [], episodate: [], tmdb: [tmdbOther], tvdb: [tvdbReal] });
check("higher-weight real title wins unchanged", r3.length === 1 && r3[0].title === "Real Title", JSON.stringify(r3));

// --- Scenario 4: single-provider stub stays as-is (nothing to coalesce from)
const r4 = F.reconcileProviderEpisodes({ tvmaze: [], episodate: [], tmdb: [], tvdb: [tvdb] });
check("single provider path unchanged", r4.length === 1 && r4[0].title === "TBA" && r4[0].season === 49, JSON.stringify(r4));

// --- Scenario 5: offset does not leak to other shows
const other = F.normalizeTmdbEpisode(
  { id: 7, season_number: 50, episode_number: 1, name: "X", air_date: "2026-09-25" },
  "Some Other Show", "Some Other Show", 3);
check("no offset for other shows", other.season === 50, JSON.stringify(other.season));

// --- Scenario 6: null/undefined seasons survive the offset helper
check("null season stays null", F.applyShowSeasonOffset(null, "20/20") === null, "");
check("undefined season stays undefined", F.applyShowSeasonOffset(undefined, "20/20") === undefined, "");

// --- Scenario 7: Coven Academy prefers finest numbering (21 Disney+ segments
// over the 10 combined TV episodes), other shows keep the old behavior.
const covenTvTitles = [
  "Hex Education / Blood, Sweat, and Fears / Mother of All Secrets",
  "Dead Ends / Power Trip",
  "Roses Are Red / Pick Your Poison",
  "The Scrying Game / Trial by Fire",
  "Time Warp / The Night It Happened",
  "Between Worlds / What She Saw",
  "Witchgiving / Cold Turkey",
  "1998 / Thicker Than Water",
  "Winter Solstice / The Covening",
  "Bloodlines / After the Ashes"
];
const covenSegTitles = [
  "A Hex Education", "Blood, Sweat, and Fears", "Mother of All Secrets",
  "Dead Ends", "Power Trip", "Roses Are Red", "Pick Your Poison",
  "The Scrying Game", "Trial by Fire", "Time Warp", "The Night It Happened",
  "Between Worlds", "What She Saw", "Witchgiving", "Cold Turkey",
  "1998", "Thicker Than Water", "Winter Solstice", "The Covening",
  "Bloodlines", "After the Ashes"
];
const covenTvdb = covenTvTitles.map((t, i) => F.normalizeTvdbEpisode(
  { id: 100 + i, seasonNumber: 1, number: i + 1, name: t, aired: "2026-10-02" },
  "Coven Academy", "Coven Academy", 999));
const covenTmdb = covenTvTitles.map((t, i) => F.normalizeTmdbEpisode(
  { id: 200 + i, season_number: 1, episode_number: i + 1, name: t, air_date: "2026-10-02" },
  "Coven Academy", "Coven Academy", 888));
const covenMaze = covenSegTitles.map((t, i) => F.normalizeMazeEpisode(
  { id: 300 + i, season: 1, number: i + 1, name: t, airdate: "2026-10-02" },
  { id: 83159, name: "Coven Academy" }, "Coven Academy"));
const covenGroups = { tvmaze: covenMaze, episodate: [], tmdb: covenTmdb, tvdb: covenTvdb };

const r7 = F.reconcileProviderEpisodes(covenGroups, "Coven Academy");
check("coven academy prefers finest: 21 segments",
  r7.length === 21 && r7.every((e, i) => e.number === i + 1),
  JSON.stringify(r7.map(e => e.number)));
check("coven academy segment titles are individual (not combined)",
  r7[3] && r7[3].title === "Dead Ends" && r7[4] && r7[4].title === "Power Trip",
  JSON.stringify(r7.slice(3, 5).map(e => e.title)));

const r7b = F.reconcileProviderEpisodes(covenGroups, "Some Other Show");
check("other shows keep provider-weight behavior: 10 episodes",
  r7b.length === 10, JSON.stringify(r7b.length));

// --- Scenario 8: initial backfill dedupes provider date drift across days.
// A show's premiere and next episode must each appear once, even if different
// databases list broadcast Thursday and streaming Friday as air dates.
const kitchenHistory = [
  { show: "Hell's Kitchen", trackedTitle: "Hell's Kitchen", season: 25, number: 1, title: "25th Premiere Party", airdate: "2026-09-24" },
  { show: "Hell's Kitchen", trackedTitle: "Hell's Kitchen", season: 25, number: 1, title: "25th Premiere Party", airdate: "2026-09-25" },
  { show: "Hell's Kitchen", trackedTitle: "Hell's Kitchen", season: 25, number: 2, title: "A Tale of Two Kitchens", airdate: "2026-10-01" },
  { show: "Hell's Kitchen", trackedTitle: "Hell's Kitchen", season: 25, number: 2, title: "A Tale of Two Kitchens", airdate: "2026-10-02" }
];
const kitchenUnique = F.dedupeBackfillEpisodeDates(kitchenHistory);
check("initial backfill cross-day variants produce just two episodes", kitchenUnique.length === 2, JSON.stringify(kitchenUnique));
check("initial backfill prefers earlier broadcast dates", kitchenUnique[0]?.airdate === "2026-09-24" && kitchenUnique[1]?.airdate === "2026-10-01", JSON.stringify(kitchenUnique));
check("initial backfill keeps genuine different episodes", F.dedupeBackfillEpisodeDates([
  { show: "Test", season: 1, number: 1, airdate: "2026-10-01" },
  { show: "Test", season: 1, number: 2, airdate: "2026-10-01" }
]).length === 2, "");

// --- Scenario: Wheel of Fortune 2026-11-24 support tie (v0.2.62)
// TVmaze + EpisoDate agree on S44 E52; TMDB alone says E57. Weighted support
// ties 3-3 (tvmaze 2 + episodate 1 vs tmdb 3), and the old tie-break by
// single-source rank let TMDB outvote two agreeing providers. The numbering
// with more providers agreeing must win.
const wofMaze = F.normalizeMazeEpisode(
  { id: 4001, season: 44, number: 52, name: "Gathered in Gratitude", airdate: "2026-11-24" },
  { id: 157, name: "Wheel of Fortune" }, "Wheel of Fortune");
const wofEpi = F.normalizeEpisodateEpisode(
  { season: 44, episode: 52, name: "Gathered in Gratitude", air_date: "2026-11-24" },
  "Wheel of Fortune", "Wheel of Fortune", "wheel-of-fortune");
const wofTmdb = F.normalizeTmdbEpisode(
  { id: 4002, season_number: 44, episode_number: 57, name: "Gathered in Gratitude", air_date: "2026-11-24" },
  "Wheel of Fortune", "Wheel of Fortune", 2778);
const rWof = F.reconcileProviderEpisodes(
  { tvmaze: [wofMaze], episodate: [wofEpi], tmdb: [wofTmdb], tvdb: [] }, "Wheel of Fortune");
check("wheel of fortune tie: exactly one episode", rWof.length === 1, JSON.stringify(rWof.length));
check("wheel of fortune tie: agreed numbering E52 wins over TMDB-only E57",
  rWof[0] && Number(rWof[0].number) === 52, JSON.stringify(rWof[0] && rWof[0].number));
check("wheel of fortune tie: title preserved",
  rWof[0] && rWof[0].title === "Gathered in Gratitude", JSON.stringify(rWof[0] && rWof[0].title));

// Sanity: a lone high-weight provider still wins when nobody else reports
// the date (no agreement to outvote it).
const rWofSolo = F.reconcileProviderEpisodes(
  { tvmaze: [], episodate: [], tmdb: [wofTmdb], tvdb: [] }, "Wheel of Fortune");
check("wheel of fortune solo TMDB still surfaces E57",
  rWofSolo.length === 1 && Number(rWofSolo[0].number) === 57, JSON.stringify(rWofSolo.map(e => e.number)));

// --- Scenario: Wheel of Fortune 2026-12-02 partial-provider mixes (v0.2.63)
// In busy batches one consensus leg drops out (EpisoDate downloads the full
// episode list under the provider timeout). Weighted support filtered first
// meant a lone TMDB (3) eliminated a lone TVMaze (2) before agreement was
// consulted, so Dec 2 came back E63 instead of E58 whenever either leg was
// missing. A broadcast-backed bucket must win an agreement tie.
const wofMaze58 = F.normalizeMazeEpisode(
  { id: 3818520, season: 44, number: 58, name: "Disney Secret Santa", airdate: "2026-12-02" },
  { id: 2199, name: "Wheel of Fortune" }, "Wheel of Fortune");
const wofEpi58 = F.normalizeEpisodateEpisode(
  { season: 44, episode: 58, name: "Disney Secret Santa", air_date: "2026-12-02" },
  "Wheel of Fortune", "Wheel of Fortune", "wheel-of-fortune");
const wofTmdb63 = F.normalizeTmdbEpisode(
  { id: 8187885, season_number: 44, episode_number: 63, name: "Disney Secret Santa Holiday Giveaway", air_date: "2026-12-02" },
  "Wheel of Fortune", "Wheel of Fortune", 2778);
const rWofNoEpi = F.reconcileProviderEpisodes(
  { tvmaze: [wofMaze58], episodate: [], tmdb: [wofTmdb63], tvdb: [] }, "Wheel of Fortune");
check("wheel of fortune without episodate: TVMaze E58 beats lone TMDB E63",
  rWofNoEpi.length === 1 && Number(rWofNoEpi[0].number) === 58, JSON.stringify(rWofNoEpi.map(e => e.number)));
const rWofNoMaze = F.reconcileProviderEpisodes(
  { tvmaze: [], episodate: [wofEpi58], tmdb: [wofTmdb63], tvdb: [] }, "Wheel of Fortune");
check("wheel of fortune without tvmaze: EpisoDate E58 beats lone TMDB E63",
  rWofNoMaze.length === 1 && Number(rWofNoMaze[0].number) === 58, JSON.stringify(rWofNoMaze.map(e => e.number)));

// --- Scenario 9: brief provider cache (v0.2.64)
// One check re-asks the same provider questions across batch, retry and
// verification waves; identical reads must share one upstream load, settled
// nulls (a 404) are reused too, and a rejection must NOT be cached — the
// next caller retries the provider for real.
{
  let loads = 0;
  const load = async () => { loads++; return { n: loads }; };
  const [a, b] = await Promise.all([
    F.cachedProviderJson("test:shared", load),
    F.cachedProviderJson("test:shared", load)
  ]);
  check("cache: concurrent callers share one load", loads === 1 && a === b && a.n === 1, `loads=${loads}`);
  const c = await F.cachedProviderJson("test:shared", load);
  check("cache: settled value reused within TTL", loads === 1 && c.n === 1, `loads=${loads}`);

  let nullLoads = 0;
  const nullLoad = async () => { nullLoads++; return null; };
  await F.cachedProviderJson("test:null", nullLoad);
  await F.cachedProviderJson("test:null", nullLoad);
  check("cache: settled null (404) reused within TTL", nullLoads === 1, `nullLoads=${nullLoads}`);

  let failLoads = 0;
  const failLoad = async () => { failLoads++; throw new Error("provider down"); };
  await F.cachedProviderJson("test:fail", failLoad).then(
    () => check("cache: rejection propagates", false, "resolved unexpectedly"),
    () => check("cache: rejection propagates", true, ""));
  await F.cachedProviderJson("test:fail", failLoad).then(
    () => check("cache: rejection not cached, provider retried", false, "resolved unexpectedly"),
    () => check("cache: rejection not cached, provider retried", failLoads === 2, `failLoads=${failLoads}`));
}

if (failures) { console.log(`\n${failures} FAILURE(S)`); process.exit(1); }
console.log("\nAll tests passed.");
