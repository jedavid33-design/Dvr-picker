// Regression tests for v0.2.78: an isolated re-query (mandatory retry or
// daily-show verification) must not downgrade a stronger batch consensus.
// On 2026-12-03 Julie's check completed (after the v0.2.77 throttle fix)
// but Wheel of Fortune still arrived with TMDB's +5 numbering (Nov 30 as
// E61, Dec 2 as E63): the batch pass had the TVMaze+EpisoDate consensus
// (support 2), but the isolated WoF verification — run moments later while
// TVMaze was momentarily unreachable inside the Worker — returned TMDB's
// solo variant (support 1) and replaced the good data unconditionally.
// Run: node isolated-replace-regression.test.mjs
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

const from = src.indexOf("async function runSettledPool");
const to = src.indexOf("async function discoverDate");
if (from < 0 || to < from) throw new Error("helper region boundaries missing");
const { runSettledPool, isolatedShouldReplace } =
  new Function(`${src.slice(from, to)}; return { runSettledPool, isolatedShouldReplace };`)();

const ep = support => ({ _providerSupport: support });

// isolatedShouldReplace
check("degraded isolated (support 1) does not replace batch consensus (support 2)",
  isolatedShouldReplace([ep(2)], [ep(1)]) === false);
check("equal-support isolated still replaces (the correction path)",
  isolatedShouldReplace([ep(1)], [ep(1)]) === true);
check("stronger isolated replaces weaker batch",
  isolatedShouldReplace([ep(1)], [ep(2)]) === true);
check("isolated fills an empty batch result",
  isolatedShouldReplace([], [ep(1)]) === true);
check("empty isolated never replaces",
  isolatedShouldReplace([ep(2)], []) === false);
check("batch best support is the max across its episodes",
  isolatedShouldReplace([ep(1), ep(3)], [ep(2)]) === false);

// runSettledPool: concurrency cap, order, settled shape.
let inflight = 0, maxInflight = 0;
const items = [1, 2, 3, 4, 5, 6, 7];
const res = await runSettledPool(items, 2, async n => {
  inflight++; maxInflight = Math.max(maxInflight, inflight);
  await new Promise(r => setTimeout(r, 5 + (n % 3) * 5));
  inflight--;
  if (n === 4) throw new Error("boom");
  return n * 10;
});
check("pool caps concurrency at 2", maxInflight <= 2, `max=${maxInflight}`);
check("pool preserves order and settled shape",
  res.map(r => r.status).join() === "fulfilled,fulfilled,fulfilled,rejected,fulfilled,fulfilled,fulfilled" &&
  res[0].value === 10 && res[6].value === 70 && res[3].reason.message === "boom");
check("pool handles empty input", (await runSettledPool([], 2, async () => 1)).length === 0);

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exit(failures ? 1 : 0);
