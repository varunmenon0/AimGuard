import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import {
  angle,
  quantile,
  rounds,
  segment,
  engagements,
  score,
  trackingFeatures,
  fixedTrack,
  WARMUP,
  STARTED,
} from "../../website/engine/analysis.js";
const model = JSON.parse(
  fs.readFileSync(new URL("../../website/engine/model.json", import.meta.url)),
);
const events = {
  round_start: [{ tick: 0 }],
  round_freeze_end: [{ tick: 10 }],
  round_end: [{ tick: 100 }],
  weapon_fire: [],
  player_hurt: [],
  player_death: [],
};
const row = (tick, extra = {}) => ({
  tick,
  steamid: "1",
  yaw: tick * 0.1,
  pitch: 0,
  X: 0,
  Y: 0,
  health: 100,
  life_state: 0,
  team_num: 2,
  [WARMUP]: false,
  [STARTED]: true,
  ...extra,
});
test("public model is byte-identical and carries no research identities", () => {
  const bytes = fs.readFileSync(
    new URL("../../website/engine/model.json", import.meta.url),
  );
  assert.equal(
    crypto.createHash("sha256").update(bytes).digest("hex"),
    "ff9b7d1a35b2b8281864180d7cf3831a232eb88b0f85cdf9c584efafd33917bd",
  );
  assert.deepEqual(
    bytes,
    fs.readFileSync(
      new URL("../../artifacts/aimguard-v0.6/model.json", import.meta.url),
    ),
  );
  assert.equal(model.threshold, 0.75);
  assert.ok(!("training" in model));
});
test("wraps yaw and uses NumPy linear percentile", () => {
  assert.equal(angle(359), -1);
  assert.equal(angle(-359), 1);
  assert.equal(angle(180), -180);
  assert.equal(quantile([0, 10], 0.95), 9.5);
});
test("rounds require freeze end and exclude end tick", () => {
  assert.deepEqual(rounds(events, 101).intervals, [
    { round_id: 1, start_tick: 10, end_tick_exclusive: 100 },
  ]);
  const s = segment(
    Array.from({ length: 102 }, (_, t) => row(t)),
    events,
    "1",
  );
  assert.equal(s.player[9].active, false);
  assert.equal(s.player[10].active, true);
  assert.equal(s.player[100].active, false);
});
test("phase missing or warmup is excluded and splits segments", () => {
  const p = [
    row(20),
    row(21, { [WARMUP]: null }),
    row(22),
    row(23, { [WARMUP]: true }),
  ];
  const s = segment(p, events, "1");
  assert.deepEqual(
    s.player.map((r) => r.active),
    [true, false, true, false],
  );
  assert.deepEqual(
    s.player.map((r) => r.segment_id),
    [0, -1, 1, -1],
  );
});
test("death tick is latched even when health lags; actual dead/alive transition releases", () => {
  const e = {
    ...events,
    player_death: [{ tick: 21, user_steamid: "1", attacker_steamid: "2" }],
  };
  const s = segment(
    [row(20), row(21), row(22), row(23, { health: 0, life_state: 2 }), row(24)],
    e,
    "1",
  );
  assert.deepEqual(
    s.player.map((r) => r.active),
    [true, false, false, false, true],
  );
});
test("unknown positive-health life state refuses scoring", () =>
  assert.throws(
    () => segment([row(20, { life_state: 9 })], events, "1"),
    /Life-state/,
  ));
test("filters grenades and rebuilds windows around weapon changes", () => {
  const e = {
    ...events,
    weapon_fire: [
      { tick: 30, weapon: "weapon_ak47", user_steamid: "1" },
      { tick: 35, weapon: "weapon_hegrenade", user_steamid: "1" },
      { tick: 40, weapon: "weapon_deagle", user_steamid: "1" },
    ],
  };
  const s = segment(
    Array.from({ length: 80 }, (_, i) => row(i + 10)),
    e,
    "1",
  );
  const w = engagements(s).windows;
  assert.equal(w.length, 2);
  assert.deepEqual(
    w.map((x) => x.weapon),
    ["ak47", "deagle"],
  );
  assert.deepEqual(
    w.map((x) => x.shot_ticks),
    [[30], [40]],
  );
});
test("tracking must end exactly before first shot with eight contiguous intervals", () => {
  const track = {
    ticks: Array.from({ length: 12 }, (_, i) => i + 8),
    segment_ids: Array(12).fill(0),
    signed_error_degrees: Array(12).fill(2),
    yaw_rate_dps: Array(12).fill(5),
    bearing_rate_dps: Array(12).fill(3),
  };
  assert.deepEqual(trackingFeatures(track, 20).values, [2, 2]);
  track.segment_ids[9] = 1;
  assert.equal(
    trackingFeatures(track, 20).reason,
    "insufficient_contiguous_pre_shot_intervals",
  );
  assert.equal(trackingFeatures(track, 21).reason, "invalid_pre_shot_endpoint");
});
test("tracking never bridges missing geometry, team changes, or deaths", () => {
  const index = new Map();
  for (let t = 10; t < 22; t++)
    index.set(
      t,
      new Map([
        ["1", row(t)],
        ["2", row(t, { X: 20, Y: 1, team_num: 3 })],
      ]),
    );
  index.get(13).delete("2");
  const part = Array.from({ length: 12 }, (_, i) => row(i + 10));
  const t = fixedTrack(index, "1", "2", part, [
    { tick: 19, user_steamid: "2" },
  ]);
  assert.equal(t.segment_ids[3], -1);
  assert.equal(t.yaw_rate_dps[4], null);
  assert.equal(t.signed_error_degrees[9], null);
});
test("frozen score uses log1p and signed contributions, rejects invalid features", () => {
  const r = score(model, [12, 500, 3, 20]);
  const z =
    model.intercept + Object.values(r.contributions).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(r.score - 1 / (1 + Math.exp(-z))) < 1e-14);
  assert.throws(() => score(model, [1, 2, -1, 4]));
  assert.throws(() => score(model, [1, 2, 3, NaN]));
});

test("insufficient live evidence never becomes a negative score", async () => {
  const { finishAnalysis } = await import("../../website/engine/analysis.js");
  const r = finishAnalysis(
    { quality: { round_event_anomalies: [] } },
    [],
    new Map(),
    {},
    "1",
    model,
  );
  assert.equal(r.prediction.status, "insufficient_evidence");
  assert.equal(r.prediction.score, null);
  assert.equal(r.prediction.flagged, null);
});
