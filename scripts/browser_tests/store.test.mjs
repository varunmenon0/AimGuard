import "../../ui/node_modules/fake-indexeddb/auto/index.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
let behavior = "complete",
  live = 0,
  peak = 0;
const players = [
  { steamid: "76561198000000001", name: "Player A", team: 2 },
  { steamid: "76561198000000002", name: "Player B", team: 3 },
];
// The scheduler is tested independently of inference, which has real-replay parity checks.
class TestWorker {
  constructor() {
    this.ended = false;
    live++;
    peak = Math.max(peak, live);
  }
  postMessage(data) {
    setTimeout(() => {
      if (this.ended) return;
      if (data.command === "open")
        this.onmessage({
          data: { type: "result", result: { map: "de_test", players } },
        });
      else if (behavior === "error")
        this.onmessage({
          data: { type: "error", message: "Missing server phase property" },
        });
      else if (behavior !== "hold") {
        const missing = data.steamid === players[1].steamid;
        this.onmessage({
          data: {
            type: "result",
            result: {
              prediction: {
                status: missing ? "insufficient_evidence" : "not_flagged",
                flagged: missing ? null : false,
                score: missing ? null : 0.2,
                coverage: { eligible_windows: missing ? 0 : 8 },
              },
              windows: [],
              curves: {},
              tickrate: 64,
            },
          },
        });
      }
    }, 5);
  }
  terminate() {
    if (!this.ended) {
      this.ended = true;
      live--;
    }
  }
}
globalThis.Worker = TestWorker;
const store = await import("../../ui/src/browser-store.js");
const file = new File(["synthetic demo bytes"], "sample.dem");
async function until(fn) {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("Scheduler did not finish");
}
test("browser storage, match queue, cancellation and restart", async (t) => {
  let replay, completed;
  await t.test("validates files before constructing a worker", async () => {
    await assert.rejects(
      store.importReplay(new File(["x"], "bad.txt")),
      /\.dem/,
    );
    assert.equal(live, 0);
  });
  await t.test("imports locally and deduplicates exact file hash", async () => {
    replay = await store.importReplay(file);
    assert.equal(replay.id.length, 64);
    await store.importReplay(file);
    assert.equal((await store.api("/api/replays")).length, 1);
    assert.equal(live, 0);
  });
  await t.test(
    "scores all players serially and counts insufficient evidence separately",
    async () => {
      const m = await store.api("/api/matches", {
        method: "POST",
        body: JSON.stringify({ replay_id: replay.id }),
      });
      const done = await until(async () => {
        const m = (await store.api("/api/matches"))[0];
        return m.status === "completed" && m;
      });
      assert.equal(done.id, m.id);
      assert.equal(done.counts.completed, 2);
      assert.equal(done.counts.not_flagged, 1);
      assert.equal(done.counts.insufficient, 1);
      assert.equal(done.counts.flagged, 0);
      assert.equal(peak, 1);
      completed = done.jobs[0];
      assert.equal(
        (await store.evidenceResult(completed.id)).prediction.demo_sha256,
        replay.id,
      );
    },
  );
  await t.test(
    "cancels running and queued match players without publishing scores",
    async () => {
      behavior = "hold";
      const m = await store.api("/api/matches", {
        method: "POST",
        body: JSON.stringify({ replay_id: replay.id }),
      });
      await until(async () => live > 0);
      await store.api(`/api/matches/${m.id}/cancel`, { method: "POST" });
      await until(async () => live === 0);
      const done = (await store.api("/api/matches")).find((x) => x.id === m.id);
      assert.equal(done.status, "cancelled");
      assert.equal(done.counts.cancelled, 2);
      assert.ok(done.jobs.every((j) => !j.prediction));
    },
  );
  await t.test(
    "parser errors remain failures rather than negative decisions",
    async () => {
      behavior = "error";
      const j = await store.api("/api/analyses", {
        method: "POST",
        body: JSON.stringify({
          replay_id: replay.id,
          steamid: players[0].steamid,
        }),
      });
      const done = await until(async () => {
        const status = await store.api(`/api/jobs/${j.id}`);
        return status.status === "failed" && status;
      });
      assert.equal(done.prediction, undefined);
      assert.match(done.detail, /phase/);
    },
  );
  await t.test(
    "saved evidence survives reload; new scoring requires replay reselection",
    async () => {
      const restarted = await import("../../ui/src/browser-store.js?restart");
      await restarted.api("/api/bootstrap");
      assert.equal((await restarted.api("/api/replays")).length, 1);
      assert.ok(await restarted.evidenceResult(completed.id));
      await assert.rejects(
        restarted.api("/api/analyses", {
          method: "POST",
          body: JSON.stringify({
            replay_id: replay.id,
            steamid: players[0].steamid,
          }),
        }),
        /again/,
      );
    },
  );
});

test("shared review components use the browser adapter without backend requests", async () => {
  const client = await import("../../ui/src/client.js");
  client.setApiTransport(store.api);
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw Error("Unexpected network request");
  };
  try {
    assert.ok(Array.isArray(await client.api("/api/jobs")));
  } finally {
    globalThis.fetch = original;
    client.setApiTransport(null);
  }
});

import { zip, evidenceHtml } from "../../ui/src/browser-export.js";
test("exports standard ZIP local and central records", async () => {
  const blob = zip([["prediction.json", '{"score":null}']]);
  const v = new DataView(await blob.arrayBuffer());
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint32(v.byteLength - 22, true), 0x06054b50);
});

test("HTML evidence escapes replay identities and includes every trajectory view", () => {
  const curve = {
    window: {
      engagement_id: 0,
      round_id: 1,
      weapon: "ak47",
      start_tick: 1,
      end_tick: 2,
      shot_count: 1,
    },
    points: [
      { t: -0.1, yaw: 1, pitch: 2, speed: null },
      { t: 0, yaw: 2, pitch: 3, speed: 64 },
    ],
    tracking: [
      { t: -0.1, error: 1, yaw_rate: null, bearing_rate: null },
      { t: 0, error: 2, yaw_rate: 3, bearing_rate: 4 },
    ],
    shots: [0],
  };
  const html = evidenceHtml(
    {
      player: "<script>bad()</script>",
      replay_name: "<img src=x>",
      map: "test",
    },
    {
      prediction: {
        status: "not_flagged",
        score: 0.2,
        windows: 1,
        coverage: { eligible_windows: 1 },
      },
      quality: {},
      curves: { 0: curve },
    },
  );
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img src=x>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.equal((html.match(/<svg /g) || []).length, 4);
  assert.ok(!html.includes("NaN"));
});

test("clear history removes saved evidence atomically, preserves replays, and refuses active jobs", async () => {
  const replays = await store.api("/api/replays");
  const previous = (await store.api("/api/jobs")).find(
    (j) => j.status === "completed",
  );
  assert.ok(await store.evidenceResult(previous.id));
  behavior = "hold";
  const pending = await store.api("/api/analyses", {
    method: "POST",
    body: JSON.stringify({
      replay_id: replays[0].id,
      steamid: players[0].steamid,
    }),
  });
  await assert.rejects(
    store.api("/api/history/clear", { method: "POST" }),
    /running/,
  );
  await store.api(`/api/jobs/${pending.id}/cancel`, { method: "POST" });
  await until(async () => live === 0);
  await store.api("/api/history/clear", { method: "POST" });
  assert.deepEqual(await store.api("/api/jobs"), []);
  assert.deepEqual(await store.api("/api/matches"), []);
  assert.equal((await store.api("/api/replays")).length, replays.length);
  assert.equal(await store.evidenceResult(previous.id), undefined);
  const reopened = await import("../../ui/src/browser-store.js?after-clear");
  assert.deepEqual(await reopened.api("/api/jobs"), []);
  assert.equal(await reopened.evidenceResult(previous.id), undefined);
  assert.equal((await reopened.api("/api/replays")).length, replays.length);
});
