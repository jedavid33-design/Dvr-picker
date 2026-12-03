// Regression tests for the reviewed-broadcast guard fix (v0.2.75):
// S/E is an episode identity only within one provider's numbering system.
// TMDB numbers Wheel of Fortune +5 vs TVMaze / the DVR, so TMDB's S44 E57 is
// the 2026-11-24 broadcast ("Gathered in Gratitude") while TVMaze's S44 E57
// is the different 2026-12-01 broadcast ("Disney Secret Santa"). Before the
// fix, a bare S/E match let the dismissed Nov 24 record suppress the Dec 1
// episode and even stole its id via the heal step. An S/E match now needs
// corroboration (same airdate, or matching / non-generic title); the genuine
// stale-airdate case (same episode, provider corrected the date) still
// suppresses because the title corroborates.
// Run: node reviewed-guard-regression.test.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "app.js"), "utf8");

let failures = 0;
function check(name, ok, details = "") {
  if (ok) console.log(`PASS  ${name}`);
  else { failures++; console.log(`FAIL  ${name} ${details}`); }
}

// Extract the identity + merge region and run it against a controllable store.
const from = src.indexOf("function normalizeTrackedName(");
const to = src.indexOf("function migrateOldCheckState");
if (from < 0 || to < from) throw new Error("merge region boundaries missing");
const region = src.slice(from, to);
const factory = new Function(`
  let discoveries = [];
  function saveDiscoveries() {}
  let trackedShows = [];
  let repairPayloads = {};
  async function workerFetch(path, opts) {
    const body = JSON.parse(opts.body);
    return { episodes: repairPayloads[body.date] || [] };
  }
  function getWorkerUrl() { return "https://example.invalid"; }
  function yesterdayString() { return "2026-12-02"; }
  function renderDiscoveries() {}
  const localStorage = {
    _m: {},
    getItem(k) { return k in this._m ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); }
  };
  ${region}
  return {
    get discoveries() { return discoveries; },
    set discoveries(v) { discoveries = v; },
    set trackedShows(v) { trackedShows = v; },
    set repairPayloads(v) { repairPayloads = v; },
    mergeDiscoveries, sameReviewedBroadcast, seMatchCorroborated, repairStoredNumbering
  };
`);
const M = factory();

const WOF = "Wheel of Fortune";
const dismissedNov24 = {
  id: "tmdb:2778:8152813:44:57:2026-11-24", show: WOF, trackedTitle: WOF,
  season: 44, number: 57, airdate: "2026-11-24",
  title: "Gathered in Gratitude", status: "dismissed", reviewedAt: "2026-11-25T02:00:00.000Z"
};
const addedDec1 = {
  id: "tmdb:2778:8187884:44:62:2026-12-01", show: WOF, trackedTitle: WOF,
  season: 44, number: 62, airdate: "2026-12-01",
  title: "Disney Secret Santa", status: "added", reviewedAt: "2026-12-01T20:00:00.000Z"
};
const incomingDec1Tvmaze = {
  id: "tvmaze:3816438", show: WOF, trackedTitle: WOF,
  season: 44, number: 57, airdate: "2026-12-01",
  title: "Disney Secret Santa", status: "pending", _providerSupport: 2
};

// 1. The dismissal must NOT claim the different Dec 1 episode.
check("guard: dismissed Nov 24 E57 does not match Dec 1 E57 (different episode)",
  M.sameReviewedBroadcast(dismissedNov24, incomingDec1Tvmaze) === false);
// 2. The added record DOES claim it (same date, same title, other numbering).
check("guard: added Dec 1 E62 matches Dec 1 E57 via broadcast + title",
  M.sameReviewedBroadcast(addedDec1, incomingDec1Tvmaze) === true);

// 3. Full merge of Julie's Dec 1 state: no pending card, no id theft.
M.discoveries = [structuredClone(dismissedNov24), structuredClone(addedDec1)];
M.mergeDiscoveries([structuredClone(incomingDec1Tvmaze)]);
const store3 = M.discoveries;
check("merge: Dec 1 TVMaze episode creates no pending card",
  !store3.some(r => r.status === "pending" && r.show === WOF),
  JSON.stringify(store3.map(r => [r.id, r.status])));
const dis3 = store3.find(r => r.status === "dismissed");
check("merge: dismissed record keeps its own id (no heal theft)",
  dis3 && dis3.id === "tmdb:2778:8152813:44:57:2026-11-24", dis3 && dis3.id);
const added3 = store3.find(r => r.status === "added" && r.airdate === "2026-12-01");
check("merge: added record survives (and adopts consensus E57; its id follows)",
  Boolean(added3) && Number(added3.number) === 57,
  JSON.stringify(store3.map(r => [r.id, r.status, r.number])));

// 4. A genuinely new episode whose S/E collides with an added record under
//    the other numbering system must still arrive as pending.
M.discoveries = [structuredClone(addedDec1)];
M.mergeDiscoveries([{
  id: "tmdb:9999999", show: WOF, trackedTitle: WOF, season: 44, number: 62,
  airdate: "2026-12-08", title: "A Brand New Episode", status: "pending", _providerSupport: 2
}]);
check("merge: new episode sharing an added S/E (other system) becomes pending",
  M.discoveries.some(r => r.status === "pending" && r.airdate === "2026-12-08"));

// 5. The September case still holds: same episode, provider corrected the
//    airdate by a day — title corroborates, still suppressed.
const dismissedShifted = {
  id: "tmdb:1:1:5:2026-09-20", show: "Example Show", trackedTitle: "Example Show",
  season: 1, number: 5, airdate: "2026-09-20", title: "Big Night",
  status: "dismissed", reviewedAt: "2026-09-21T02:00:00.000Z"
};
M.discoveries = [structuredClone(dismissedShifted)];
M.mergeDiscoveries([{
  id: "tvmaze:555", show: "Example Show", trackedTitle: "Example Show",
  season: 1, number: 5, airdate: "2026-09-21", title: "Big Night", status: "pending", _providerSupport: 2
}]);
check("merge: same episode with corrected airdate stays suppressed",
  !M.discoveries.some(r => r.status === "pending"));

// 6. Same-date generic-title stale numbering still suppresses (broadcast rule).
M.discoveries = [{
  id: "tmdb:2:1:5", show: "Example Show", trackedTitle: "Example Show",
  season: 1, number: 5, airdate: "2026-09-20", title: "Episode 5",
  status: "dismissed", reviewedAt: "2026-09-21T02:00:00.000Z"
}];
M.mergeDiscoveries([{
  id: "tvmaze:556", show: "Example Show", trackedTitle: "Example Show",
  season: 1, number: 9, airdate: "2026-09-20", title: "Episode 9", status: "pending", _providerSupport: 1
}]);
check("merge: same-date generic-title variant stays suppressed",
  !M.discoveries.some(r => r.status === "pending"));

// 7. A pending twin sharing an added record's id collapses to the reviewed one.
M.discoveries = [structuredClone(addedDec1), { ...structuredClone(addedDec1), status: "pending" }];
M.mergeDiscoveries([]);
const twins = M.discoveries.filter(r => r.id === addedDec1.id);
check("merge: same-id pending twin collapses to the added record",
  twins.length === 1 && twins[0].status === "added",
  JSON.stringify(twins.map(r => r.status)));

// 8. Numbering adoption: a reviewed record created under TMDB's lone +5
//    numbering adopts the consensus numbering when the agreed variant is
//    seen (same date, same title, stronger support).
M.discoveries = [{ ...structuredClone(addedDec1), _providerSupport: 1 }];
M.mergeDiscoveries([structuredClone(incomingDec1Tvmaze)]);
const adopted = M.discoveries.find(r => r.status === "added" && r.airdate === "2026-12-01");
check("merge: added E62 card adopts consensus E57 numbering",
  adopted && Number(adopted.number) === 57,
  adopted && `${adopted.status} E${adopted.number}`);

// 9. No adoption across generic titles on a shared date (multi-episode
//    nights must never renumber one episode into another).
M.discoveries = [{
  id: "tmdb:2:1:5", show: "Example Show", trackedTitle: "Example Show",
  season: 1, number: 5, airdate: "2026-09-20", title: "Episode 5",
  status: "dismissed", reviewedAt: "2026-09-21T02:00:00.000Z", _providerSupport: 1
}];
M.mergeDiscoveries([{
  id: "tvmaze:557", show: "Example Show", trackedTitle: "Example Show",
  season: 1, number: 9, airdate: "2026-09-20", title: "Episode 9", status: "pending", _providerSupport: 2
}]);
const notAdopted = M.discoveries.find(r => r.id === "tmdb:2:1:5");
check("merge: generic-title record keeps its own numbering",
  notAdopted && Number(notAdopted.number) === 5, notAdopted && `E${notAdopted.number}`);

// 10. One-time repair pass: Julie's stored records renumber to consensus.
M.trackedShows = [{ title: WOF }];
M.repairPayloads = {
  "2026-11-24": [{ id: "tvmaze:3815000", show: WOF, trackedTitle: WOF, season: 44, number: 52,
                   airdate: "2026-11-24", title: "Gathered in Gratitude", _providerSupport: 2 }],
  "2026-12-01": [{ id: "tvmaze:3816438", show: WOF, trackedTitle: WOF, season: 44, number: 57,
                   airdate: "2026-12-01", title: "Disney Secret Santa", _providerSupport: 2 }]
};
M.discoveries = [structuredClone(dismissedNov24), structuredClone(addedDec1)];
await M.repairStoredNumbering();
const repDis = M.discoveries.find(r => r.status === "dismissed");
const repAdd = M.discoveries.find(r => r.status === "added");
check("repair: dismissed Nov 24 record renumbered E57 -> E52",
  repDis && Number(repDis.number) === 52, repDis && `E${repDis.number}`);
check("repair: added Dec 1 record renumbered E62 -> E57",
  repAdd && Number(repAdd.number) === 57, repAdd && `E${repAdd.number}`);
check("repair: statuses untouched by the repair pass",
  repDis.status === "dismissed" && repAdd.status === "added");

// 11. A provisional card from a solo provider (TMDB published first with its
//     +5 numbering) is replaced in place when the two-provider consensus
//     (TVMaze + EpisoDate) for the same broadcast arrives in a later check.
//     _providerSupport is a provider COUNT (worker stamps matchingProviders).
M.discoveries = [{
  id: "tmdb:2778:8187900:44:63:2026-12-02", show: WOF, trackedTitle: WOF,
  season: 44, number: 63, airdate: "2026-12-02",
  title: "Disney Secret Santa Holiday Giveaway", status: "pending", _providerSupport: 1
}];
M.mergeDiscoveries([{
  id: "tvmaze:3818520", show: WOF, trackedTitle: WOF, season: 44, number: 58,
  airdate: "2026-12-02", title: "Disney Secret Santa", status: "pending", _providerSupport: 2
}]);
const flipped = M.discoveries.filter(r => r.show === WOF && r.status === "pending");
check("merge: solo-provider E63 card flips to consensus E58 in place",
  flipped.length === 1 && Number(flipped[0].number) === 58 && flipped[0].id === "tvmaze:3818520",
  JSON.stringify(flipped.map(r => [r.id, r.number])));

// 12. Julie's actual Nov 30 state (Dec 3 debug dump): the episode is already
//     added under the correct TVMaze numbering (E56), while a stale pending
//     twin under TMDB's +5 numbering (E61, lone-provider support) lingers.
//     When the consensus E56 arrives and is suppressed by the added record,
//     the twin must be dropped with it — the episode is already on the wheel.
M.discoveries = [
  {
    id: "tvmaze:3816437", show: WOF, trackedTitle: WOF,
    season: 44, number: 56, airdate: "2026-11-30",
    title: "Disney Secret Santa", status: "added", reviewedAt: "2026-12-01T02:00:00.000Z"
  },
  {
    id: "tmdb:2778:8187881:44:61:2026-11-30", show: WOF, trackedTitle: WOF,
    season: 44, number: 61, airdate: "2026-11-30",
    title: "Disney Secret Santa Holiday Giveaway", status: "pending", _providerSupport: 1
  }
];
M.mergeDiscoveries([{
  id: "tvmaze:3816437", show: WOF, trackedTitle: WOF, season: 44, number: 56,
  airdate: "2026-11-30", title: "Disney Secret Santa", status: "pending", _providerSupport: 2
}]);
const nov30 = M.discoveries.filter(r => r.show === WOF && r.airdate === "2026-11-30");
check("merge: lone-provider pending twin of an added episode is dropped",
  nov30.length === 1 && nov30[0].status === "added" && Number(nov30[0].number) === 56,
  JSON.stringify(nov30.map(r => [r.id, r.number, r.status])));

// 13. Guard: a genuinely distinct second episode the same night (different
//     S/E, multi-provider support) is NOT dropped by the twin cleanup.
M.discoveries = [
  {
    id: "tvmaze:3816437", show: WOF, trackedTitle: WOF,
    season: 44, number: 56, airdate: "2026-11-30",
    title: "Disney Secret Santa", status: "added", reviewedAt: "2026-12-01T02:00:00.000Z"
  },
  {
    id: "tvmaze:3816439", show: WOF, trackedTitle: WOF,
    season: 44, number: 59, airdate: "2026-11-30",
    title: "Disney Secret Santa Holiday Giveaway", status: "pending", _providerSupport: 2
  }
];
M.mergeDiscoveries([{
  id: "tvmaze:3816437", show: WOF, trackedTitle: WOF, season: 44, number: 56,
  airdate: "2026-11-30", title: "Disney Secret Santa", status: "pending", _providerSupport: 2
}]);
const nov30b = M.discoveries.filter(r => r.show === WOF && r.airdate === "2026-11-30");
check("merge: multi-provider second episode survives the twin cleanup",
  nov30b.length === 2 && nov30b.some(r => r.status === "pending" && Number(r.number) === 59),
  JSON.stringify(nov30b.map(r => [r.id, r.number, r.status])));

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exit(failures ? 1 : 0);
