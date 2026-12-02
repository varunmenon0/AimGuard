// Browser-only adapter. No replay bytes or results leave this origin.
const MODEL_SHA = "ff9b7d1a35b2b8281864180d7cf3831a232eb88b0f85cdf9c584efafd33917bd";
let db,
  state = { replays: [], jobs: [], matches: [] },
  loaded;
const files = new Map(),
  reports = new Map();
let active = null,
  processing = false,
  clearingHistory = false;
const terminal = ["completed", "failed", "cancelled", "interrupted"];
function transaction(mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("workspace", mode),
      store = tx.objectStore("workspace");
    let value;
    fn(store, (v) => {
      value = v;
    });
    tx.oncomplete = () => resolve(value);
    tx.onerror = () => reject(tx.error || Error("Browser storage failed."));
    tx.onabort = () =>
      reject(
        tx.error || Error("Browser storage is full. Export results and free storage."),
      );
  });
}
const read = (key) =>
  transaction("readonly", (s, set) => {
    const req = s.get(key);
    req.onsuccess = () => set(req.result);
  });
const write = (key, value) => transaction("readwrite", (s) => s.put(value, key));
const save = () => write("state", state);
async function load() {
  if (!loaded)
    loaded = (async () => {
      db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("aimguard-browser-v1", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("workspace");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () =>
          reject(
            Error(
              "Browser storage is unavailable. Enable site storage to use this workspace.",
            ),
          );
      });
      state = (await read("state")) || state;
      for (const j of state.jobs)
        if (!terminal.includes(j.status)) {
          j.status = "interrupted";
          j.message =
            "The page closed before analysis finished. Add the replay again to retry.";
        }
      await save();
    })();
  await loaded;
}
function runWorker(file, steamid, onProgress) {
  let worker,
    timeout,
    rejectRun,
    cancelled = false;
  const promise = (async () => {
    const buffer = await file.arrayBuffer();
    if (cancelled) throw new DOMException("Analysis cancelled.", "AbortError");
    return new Promise((resolve, reject) => {
      rejectRun = reject;
      worker = new Worker(new URL("../../website/engine/worker.js", import.meta.url), {
        type: "module",
      });
      let opened = false;
      timeout = setTimeout(
        () => {
          worker.terminate();
          reject(
            Error(
              "This recording exceeded the browser processing limit. Try a smaller replay.",
            ),
          );
        },
        10 * 60 * 1000,
      );
      worker.onerror = () => {
        clearTimeout(timeout);
        worker.terminate();
        reject(
          Error(
            "The browser could not finish this recording. It may exceed available memory or use an unsupported demo version.",
          ),
        );
      };
      worker.onmessage = ({ data }) => {
        if (data.type === "progress") {
          onProgress?.(data);
          return;
        }
        if (data.type === "error") {
          clearTimeout(timeout);
          worker.terminate();
          reject(Error(data.message));
          return;
        }
        if (steamid && !opened) {
          opened = true;
          worker.postMessage({ command: "analyze", steamid });
          return;
        }
        clearTimeout(timeout);
        worker.terminate();
        resolve(data.result);
      };
      worker.postMessage({ command: "open", buffer }, [buffer]);
    });
  })();
  return {
    promise,
    cancel: () => {
      cancelled = true;
      clearTimeout(timeout);
      worker?.terminate();
      rejectRun?.(new DOMException("Analysis cancelled.", "AbortError"));
    },
  };
}
export async function importReplay(file, onProgress, signal) {
  await load();
  if (signal?.aborted) throw new DOMException("Import cancelled.", "AbortError");
  if (!file?.name.toLowerCase().endsWith(".dem"))
    throw Error("Choose a CS2 .dem recording.");
  if (file.size > 512 * 1024 ** 2)
    throw Error("Browser analysis supports recordings up to 512 MiB.");
  // Hash locally to associate results with exact file contents, including after reload.
  let digestBuffer = await file.arrayBuffer();
  const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", digestBuffer))]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  digestBuffer = null;
  const task = runWorker(file, null, onProgress);
  if (signal?.aborted) task.cancel();
  signal?.addEventListener("abort", task.cancel, { once: true });
  let meta;
  try {
    meta = await task.promise;
  } finally {
    signal?.removeEventListener("abort", task.cancel);
  }
  const replay = {
    id,
    name: file.name,
    size: file.size,
    map: meta.map.replace(/^de_/, ""),
    folder: "This browser",
    path: file.name,
    modified_ns: Date.now(),
    metadata: { status: "ready", ...meta },
  };
  files.set(id, file);
  state.replays = state.replays.filter((r) => r.id !== id);
  state.replays.unshift(replay);
  await save();
  return replay;
}
function matchView(m) {
  const jobs = m.jobs.map((id) => state.jobs.find((j) => j.id === id));
  const counts = {
    total: jobs.length,
    completed: 0,
    failed: 0,
    cancelled: 0,
    interrupted: 0,
    queued: 0,
    running: 0,
    flagged: 0,
    not_flagged: 0,
    insufficient: 0,
  };
  for (const j of jobs) {
    counts[j.status]++;
    if (j.status === "completed") {
      if (j.prediction.flagged === true) counts.flagged++;
      else if (j.prediction.flagged === false) counts.not_flagged++;
      else counts.insufficient++;
    }
  }
  const pending = counts.queued + counts.running;
  const status = pending
    ? "running"
    : counts.cancelled
      ? "cancelled"
      : counts.failed || counts.interrupted
        ? "partial"
        : "completed";
  return { ...m, jobs, counts, status };
}
function newJob(replay, steamid, match_id) {
  const player = replay.metadata.players.find((p) => p.steamid === steamid);
  if (!player) throw Error("Player not in this recording.");
  const job = {
    id: crypto.randomUUID(),
    kind: "analysis",
    origin: "local",
    created: new Date().toISOString(),
    status: "queued",
    stage: 0,
    message: "Waiting for browser analysis…",
    replay_id: replay.id,
    replay_name: replay.name,
    map: replay.map,
    steamid,
    player: player.name,
    match_id,
  };
  state.jobs.unshift(job);
  return job;
}
async function processQueue() {
  if (processing) return;
  processing = true;
  try {
    for (;;) {
      const job = state.jobs
        .slice()
        .reverse()
        .find((j) => j.status === "queued");
      if (!job) break;
      job.status = "running";
      job.message = "Opening the recording on this device…";
      await save();
      if (job.status !== "running") continue;
      const task = runWorker(
        files.get(job.replay_id),
        job.steamid,
        ({ message, stage }) => {
          job.message = message;
          job.stage = stage;
        },
      );
      active = { id: job.id, ...task };
      try {
        const result = await task.promise;
        if (job.status === "cancelled") continue;
        result.prediction.demo_sha256 = job.replay_id;
        reports.set(job.id, result);
        await write("report:" + job.id, result);
        job.prediction = result.prediction;
        job.status = "completed";
        job.message = "Review complete.";
        job.finished = new Date().toISOString();
      } catch (e) {
        if (job.status !== "cancelled") {
          job.status = "failed";
          job.detail = e.message;
          job.message = e.message;
        }
      } finally {
        active = null;
        await save();
      }
    }
  } finally {
    processing = false;
  }
}
export async function api(path, options = {}) {
  await load();
  if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const body = options.body ? JSON.parse(options.body) : {};
  if (path === "/api/bootstrap")
    return {
      model: {
        ready: true,
        version: "0.6.0",
        threshold: 0.75,
        tickrate: 64,
        model_sha256: MODEL_SHA,
      },
      storage: "Only this browser on this device",
      max_file_bytes: 512 * 1024 ** 2,
    };
  if (path === "/api/history/clear" && options.method === "POST") {
    if (
      processing ||
      clearingHistory ||
      state.jobs.some((j) => !terminal.includes(j.status))
    )
      throw Error(
        "Wait for running analyses to finish or cancel them before clearing history.",
      );
    clearingHistory = true;
    try {
      const next = { ...state, jobs: [], matches: [] };
      await transaction("readwrite", (store) => {
        const request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if (String(cursor.key).startsWith("report:")) cursor.delete();
          cursor.continue();
        };
        store.put(next, "state");
      });
      state = next;
      reports.clear();
      return { cleared: true };
    } finally {
      clearingHistory = false;
    }
  }
  if (path === "/api/replays") return state.replays;
  if (path === "/api/replays/refresh") return { count: state.replays.length };
  if (path === "/api/jobs") return [...state.jobs];
  if (path === "/api/matches" && options.method !== "POST")
    return state.matches.map(matchView);
  const playerPath = path.match(/^\/api\/replays\/([^/]+)\/players$/);
  if (playerPath) {
    const replay = state.replays.find((r) => r.id === playerPath[1]);
    if (!replay) throw Error("Replay not found.");
    return replay.metadata;
  }
  if (
    path === "/api/analyses" ||
    (path === "/api/matches" && options.method === "POST")
  ) {
    if (clearingHistory) throw Error("History is being cleared. Please try again.");
    const replay = state.replays.find((r) => r.id === body.replay_id);
    if (!replay || !files.has(replay.id))
      throw Error(
        "Add this replay file again to analyze it. Saved evidence is still available in History.",
      );
    if (path === "/api/analyses") {
      const job = newJob(replay, body.steamid);
      await save();
      void processQueue();
      return { ...job };
    }
    const m = {
      id: crypto.randomUUID(),
      kind: "match",
      created: new Date().toISOString(),
      replay_name: replay.name,
      map: replay.map,
      player: "Complete match",
      jobs: [],
    };
    m.jobs = replay.metadata.players.map((p) => newJob(replay, p.steamid, m.id).id);
    state.matches.unshift(m);
    await save();
    void processQueue();
    return matchView(m);
  }
  const cancelMatch = path.match(/^\/api\/matches\/([^/]+)\/cancel$/);
  if (cancelMatch) {
    const m = state.matches.find((m) => m.id === cancelMatch[1]);
    if (!m) throw Error("Match not found.");
    for (const id of m.jobs) cancelJob(id);
    await save();
    return matchView(m);
  }
  const jobPath = path.match(/^\/api\/jobs\/([^/]+)(?:\/(.*))?$/);
  if (jobPath) {
    const [, id, tail] = jobPath,
      job = state.jobs.find((j) => j.id === id);
    if (!job) throw Error("Review not found.");
    if (tail === "cancel") {
      cancelJob(id);
      await save();
      return { ...job };
    }
    if (!tail) return { ...job };
    const result = reports.get(id) || (await read("report:" + id));
    if (!result) throw Error("Evidence not available.");
    if (tail === "evidence")
      return {
        prediction: result.prediction,
        windows: result.windows,
        tickrate: result.tickrate,
      };
    if (tail.startsWith("windows/")) {
      const c = result.curves[tail.split("/")[1]];
      if (!c) throw Error("Window not found.");
      return c;
    }
  }
  throw Error("Unsupported workspace operation.");
}
function cancelJob(id) {
  const j = state.jobs.find((j) => j.id === id);
  if (j && ["queued", "running"].includes(j.status)) {
    j.status = "cancelled";
    j.message = "Analysis cancelled.";
    if (active?.id === id) active.cancel();
  }
}
export async function evidenceResult(id) {
  await load();
  return reports.get(id) || (await read("report:" + id));
}
