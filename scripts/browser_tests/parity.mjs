// Private replay verification: reads only explicitly supplied development inputs.
import fs from "node:fs";
import assert from "node:assert/strict";
import {
  initialize,
  readEvents,
  analyze,
} from "../../website/engine/parser.js";
const [demo, steamid, reference] = process.argv.slice(2);
if (!reference)
  throw Error(
    "Usage: node scripts/browser_tests/parity.mjs DEMO STEAMID REFERENCE_DIRECTORY",
  );
await initialize(
  fs.readFileSync(
    new URL(
      "../../website/vendor/demoparser2/demoparser2_bg.wasm",
      import.meta.url,
    ),
  ),
);
const bytes = fs.readFileSync(demo),
  model = JSON.parse(
    fs.readFileSync(
      new URL("../../website/engine/model.json", import.meta.url),
    ),
  );
const expected = JSON.parse(fs.readFileSync(reference + "/prediction.json"));
const report = JSON.parse(fs.readFileSync(reference + "/analysis/report.json"));
const result = analyze(bytes, readEvents(bytes), steamid, model, (s) =>
  console.log(s),
);
const actual = result.prediction;
assert.equal(actual.windows, expected.windows, "combat windows");
assert.deepEqual(actual.coverage, expected.coverage, "tracking eligibility");
assert.equal(actual.status, expected.status, "decision");
// NumPy's platform atan2f and JS's double atan2 rounded to float32 can differ
// by a few float32 ULPs. Bound angle/rate error explicitly; never fit the model.
const angleTolerance = 4 * 2 ** -23 * 180,
  rateTolerance = 2 * angleTolerance * 64;
if (expected.features) {
  for (let i = 0; i < 4; i++)
    assert.ok(
      Math.abs(actual.features[i] - expected.features[i]) <=
        [1e-7, 1e-7, angleTolerance, rateTolerance][i] *
          Math.max(i < 2 ? 1 : 0, i < 2 ? Math.abs(expected.features[i]) : 1),
      `feature ${i}: ${actual.features[i]} vs ${expected.features[i]}`,
    );
  assert.ok(
    Math.abs(actual.score - expected.score) < 1e-4,
    `score ${actual.score} vs ${expected.score}`,
  );
  console.log(
    "Feature absolute deltas:",
    actual.features.map((v, i) => Math.abs(v - expected.features[i])),
    "score delta:",
    Math.abs(actual.score - expected.score),
  );
}
for (const [i, w] of report.engagements.entries()) {
  const c = result.curves[i];
  for (const key of [
    "start_tick",
    "end_tick",
    "shot_count",
    "weapon",
    "segment_id",
    "round_id",
    "samples",
  ])
    assert.equal(c.window[key], w[key], `window ${i} ${key}`);
  assert.deepEqual(c.window.shot_ticks, w.shot_ticks);
  for (const key of ["p95_speed", "mean_accel"]) {
    const a = c.window.movement_context.near_shot[key],
      b = w.movement_context.near_shot[key];
    assert.ok(
      a === b || Math.abs(a - b) < 1e-7 * Math.max(1, Math.abs(b)),
      `window ${i} ${key}: ${a} vs ${b}`,
    );
  }
}
const tracking = JSON.parse(fs.readFileSync(reference + "/tracking.json"));
for (const [i, w] of tracking.windows.entries()) {
  const actual = result.curves[i],
    candidate = w.tracks.find(
      (t) => t.opponent_id === w.nearest_before_first_shot,
    );
  assert.equal(
    actual.opponent_id,
    w.nearest_before_first_shot,
    `candidate ${i}`,
  );
  if (!candidate) continue;
  for (let j = 0; j < candidate.ticks.length; j++)
    for (const [a, b] of [
      ["error", "signed_error_degrees"],
      ["yaw_rate", "yaw_rate_dps"],
      ["bearing_rate", "bearing_rate_dps"],
    ]) {
      const x = actual.tracking[j][a],
        y = candidate[b][j];
      assert.ok(
        x === y ||
          (x !== null &&
            y !== null &&
            Math.abs(x - y) < (a === "error" ? angleTolerance : rateTolerance)),
        `track ${i}/${j} ${a}: ${x} vs ${y}`,
      );
    }
}
console.log(
  "PASS: windows, per-window features, candidates, trajectories, eligibility, model features and score match native v0.6.",
);
