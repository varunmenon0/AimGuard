// Browser implementation of the frozen v0.6 recipe. No fitting or threshold search.
export const WARMUP = "is_warmup_period";
export const STARTED = "CCSGameRulesProxy.CCSGameRules.m_bHasMatchStarted";
export const FIELDS = [
  "yaw",
  "pitch",
  "health",
  "life_state",
  "team_num",
  "X",
  "Y",
  WARMUP,
  STARTED,
];
export const GEOMETRY = ["X", "Y", "yaw", "health", "life_state", "team_num"];
const FIREARMS = new Set(
  "ak47 aug awp bizon cz75a deagle elite famas fiveseven g3sg1 galilar glock hkp2000 m249 m4a1 m4a1_silencer mac10 mag7 mp5sd mp7 mp9 negev nova p250 p90 revolver sawedoff scar20 sg556 ssg08 tec9 ump45 usp_silencer xm1014".split(
    " ",
  ),
);
export const angle = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
export const finite = (x) => typeof x === "number" && Number.isFinite(x);
export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
export function quantile(xs, q = 0.5) {
  if (!xs.length) return null;
  const a = [...xs].sort((a, b) => a - b),
    p = (a.length - 1) * q,
    i = Math.floor(p);
  return a[i] + (a[Math.min(i + 1, a.length - 1)] - a[i]) * (p - i);
}
export function rows(columns) {
  const entries = [...columns],
    n = columns.get("tick")?.length || 0;
  if (entries.some(([, v]) => v.length !== n))
    throw Error("Parser columns do not align.");
  return Array.from({ length: n }, (_, i) =>
    Object.fromEntries(entries.map(([k, v]) => [k, v[i]])),
  );
}
const weapon = (e) =>
  String(e.weapon || "unknown")
    .toLowerCase()
    .replace(/^weapon_/, "");
const tickCheck = (t) => {
  if (!Number.isSafeInteger(t) || t < 0) throw Error("Invalid recorded tick.");
};
export function rounds(events, stop) {
  const order = ["round_end", "round_start", "round_freeze_end"];
  const transitions = order
    .flatMap((name, priority) =>
      (events[name] || []).map((e) => {
        tickCheck(e.tick);
        return { ...e, name, priority };
      }),
    )
    .sort((a, b) => a.tick - b.tick || a.priority - b.priority);
  let phase = "idle",
    rid = 0,
    start = null;
  const intervals = [],
    warnings = [];
  const note = (kind, tick) => warnings.push({ kind, tick });
  const close = (t) => {
    if (start !== null && t > start)
      intervals.push({
        round_id: rid,
        start_tick: start,
        end_tick_exclusive: t,
      });
  };
  for (const e of transitions) {
    const t = e.tick;
    if (e.name === "round_start") {
      if (phase === "active") {
        close(t);
        note("round_start_without_round_end", t);
      } else if (phase === "frozen") note("round_start_without_freeze_end", t);
      rid++;
      phase = "frozen";
      start = null;
    } else if (e.name === "round_freeze_end") {
      if (phase === "active") {
        note("duplicate_freeze_end", t);
        continue;
      }
      if (phase === "idle") {
        rid++;
        note("freeze_end_without_round_start", t);
      }
      phase = "active";
      start = t;
    } else {
      if (phase === "active") close(t);
      else note("round_end_without_active_round", t);
      if (phase === "frozen") note("round_missing_freeze_end", t);
      phase = "idle";
      start = null;
    }
  }
  if (phase === "active") {
    close(stop);
    note("active_round_without_end", stop);
  } else if (phase === "frozen") note("round_missing_freeze_end", stop);
  return { intervals, warnings };
}
function count(items, key) {
  return items.reduce((a, x) => {
    const k = key(x);
    a[k] = (a[k] || 0) + 1;
    return a;
  }, {});
}
export function segment(frame, events, id) {
  if (!frame.length) throw Error("No gameplay telemetry for this player.");
  const indexed = new Map();
  for (const row of frame) {
    tickCheck(row.tick);
    if (String(row.steamid) !== id)
      throw Error("Parser returned a different player.");
    indexed.set(row.tick, { ...row });
  }
  const player = [...indexed.values()].sort((a, b) => a.tick - b.tick);
  const { intervals, warnings } = rounds(events, player.at(-1).tick + 1);
  const matched = ["weapon_fire", "player_hurt", "player_death"]
    .flatMap((event_type) =>
      (events[event_type] || [])
        .filter(
          (e) =>
            String(e.user_steamid) === id ||
            (event_type !== "weapon_fire" && String(e.attacker_steamid) === id),
        )
        .map((e) => {
          tickCheck(e.tick);
          const victim = String(e.user_steamid) === id,
            attacker = String(e.attacker_steamid) === id;
          return {
            ...e,
            event_type,
            player_role:
              event_type === "weapon_fire"
                ? "shooter"
                : victim && attacker
                  ? "attacker_and_victim"
                  : attacker
                    ? "attacker"
                    : "victim",
          };
        }),
    )
    .sort((a, b) => a.tick - b.tick);
  const deaths = matched
    .filter(
      (e) =>
        e.event_type === "player_death" &&
        ["victim", "attacker_and_victim"].includes(e.player_role),
    )
    .map((e) => e.tick);
  let interval = 0,
    di = 0,
    latched = false,
    sawDead = false,
    previousRound = -1,
    previousCount = 0,
    legacySegment = -1,
    segmentId = -1;
  let previous = null,
    legacyActive = 0;
  const phaseExcluded = {};
  for (const r of player) {
    while (
      interval < intervals.length &&
      intervals[interval].end_tick_exclusive <= r.tick
    )
      interval++;
    const it = intervals[interval],
      inside = it && r.tick >= it.start_tick && r.tick < it.end_tick_exclusive;
    const rid = inside ? it.round_id : -1;
    const playing = [2, 3].includes(r.team_num),
      alive = r.health > 0 && r.life_state === 0;
    const state = [0, 1, 2].includes(r.life_state),
      valid =
        ["yaw", "pitch", "health", "life_state", "team_num"].every((k) =>
          finite(r[k]),
        ) &&
        state &&
        r.pitch >= -90 &&
        r.pitch <= 90;
    if (playing && r.health > 0 && finite(r.life_state) && !state)
      throw Error("Life-state verification failed.");
    while (di < deaths.length && deaths[di] <= r.tick) di++;
    if (rid !== previousRound) {
      latched = false;
      sawDead = false;
      previousCount = inside
        ? deaths.filter((t) => t < it.start_tick).length
        : di;
    }
    const deathNow = rid >= 0 && di > previousCount;
    if (deathNow) {
      latched = true;
      sawDead = false;
    }
    if (latched) {
      if (valid && !alive) sawDead = true;
      else if (valid && alive && sawDead && !deathNow) latched = false;
    }
    const oldActive =
      valid && alive && playing && inside && !latched && !deathNow;
    const oldBoundary =
      oldActive &&
      (!previous ||
        !previous.oldActive ||
        (r.tick - previous.tick) / 64 > 0.25 ||
        rid !== previousRound);
    if (oldBoundary) legacySegment++;
    const phase =
      r[WARMUP] === true
        ? "warmup"
        : r[STARTED] === false
          ? "match_not_started"
          : r[WARMUP] === false && r[STARTED] === true
            ? "live"
            : "unknown";
    const live = r[WARMUP] === false && r[STARTED] === true;
    r.oldActive = Boolean(oldActive);
    r.oldSegment = oldActive ? legacySegment : -1;
    r.round_id = rid;
    r.phase_status = phase;
    r.active = Boolean(oldActive && live);
    const boundary =
      r.active &&
      (!previous || !previous.active || r.oldSegment !== previous.oldSegment);
    if (boundary) segmentId++;
    r.segment_id = r.active ? segmentId : -1;
    r.exclusion_reason = !valid
      ? "invalid_sample"
      : !inside
        ? "outside_active_round"
        : !playing
          ? "not_playing_team"
          : !alive
            ? "not_alive"
            : latched || deathNow
              ? "death_event_latch"
              : !live
                ? "phase_" + phase
                : "active";
    if (oldActive) {
      legacyActive++;
      if (!live) phaseExcluded[phase] = (phaseExcluded[phase] || 0) + 1;
    }
    previous = r;
    previousRound = rid;
    previousCount = di;
  }
  const segments = [];
  for (const r of player) {
    if (r.active) {
      let s = segments.at(-1);
      if (!s || s.id !== r.segment_id) {
        s = { id: r.segment_id, rows: [] };
        segments.push(s);
      }
      s.rows.push(r);
    }
  }
  let si = 0;
  for (const e of matched) {
    while (si < segments.length && segments[si].rows.at(-1).tick < e.tick) si++;
    const s = segments[si];
    e.segment_id = s && e.tick >= s.rows[0].tick ? s.id : -1;
  }
  const quality = {
    input_samples: frame.length,
    normalized_samples: player.length,
    duplicate_samples_removed: frame.length - player.length,
    active_samples: player.filter((r) => r.active).length,
    legacy_active_samples: legacyActive,
    segments: segments.length,
    round_event_anomalies: warnings,
    phase_excluded_previously_active: phaseExcluded,
    sample_counts_by_reason: count(player, (r) => r.exclusion_reason),
    phase_status_counts: count(player, (r) => r.phase_status),
  };
  return { player, matched, segments, quality };
}
function motion(part, shots) {
  const dt = [],
    dy = [],
    dp = [],
    speed = [],
    offset = [];
  for (let i = 1; i < part.length; i++) {
    const a = part[i - 1],
      b = part[i],
      d = (b.tick - a.tick) / 64;
    dt.push(d);
    dy.push(angle(b.yaw - a.yaw));
    dp.push(b.pitch - a.pitch);
    speed.push(Math.hypot(dy.at(-1), dp.at(-1)) / d);
    let nearest = shots[0];
    for (const t of shots)
      if (Math.abs(b.tick - t) < Math.abs(b.tick - nearest)) nearest = t;
    offset.push((b.tick - nearest) / 64);
  }
  const accel = speed
    .slice(1)
    .map((s, i) => (s - speed[i]) / ((dt[i] + dt[i + 1]) / 2));
  const near = speed.map((_, i) => Math.abs(offset[i]) <= 0.1);
  const speeds = speed.filter((_, i) => near[i]),
    accelerations = accel
      .filter((_, i) => near[i] && near[i + 1])
      .map(Math.abs);
  return {
    speed,
    dy,
    dp,
    near_shot: {
      speed_intervals: speeds.length,
      covered_seconds: dt.filter((_, i) => near[i]).reduce((a, b) => a + b, 0),
      p95_speed: quantile(speeds, 0.95),
      mean_accel: accelerations.length ? mean(accelerations) : null,
    },
    features: {
      mean_speed: mean(speed),
      p95_speed: quantile(speed, 0.95),
      mean_accel: mean(accel.map(Math.abs)),
    },
  };
}
export function engagements(seg) {
  const windows = [],
    skipped = [];
  for (const s of seg.segments) {
    const shots = seg.matched.filter(
      (e) =>
        e.event_type === "weapon_fire" &&
        e.segment_id === s.id &&
        FIREARMS.has(weapon(e)),
    );
    const groups = [];
    for (const e of shots) {
      const g = groups.at(-1);
      if (!g || e.tick - g.at(-1).tick > 32 || weapon(e) !== weapon(g.at(-1)))
        groups.push([e]);
      else g.push(e);
    }
    for (const group of groups) {
      const shot_ticks = group.map((e) => e.tick),
        lo = Math.max(s.rows[0].tick, shot_ticks[0] - 32),
        hi = Math.min(s.rows.at(-1).tick, shot_ticks.at(-1) + 32);
      const part = s.rows.filter((r) => r.tick >= lo && r.tick <= hi);
      if (
        part.length < 8 ||
        part[0].tick > shot_ticks[0] ||
        part.at(-1).tick < shot_ticks.at(-1)
      ) {
        skipped.push({
          reason:
            part.length < 8
              ? "fewer_than_8_samples"
              : "shot_not_bracketed_by_samples",
        });
        continue;
      }
      const relevant = seg.matched.filter(
        (e) =>
          e.segment_id === s.id &&
          e.tick >= part[0].tick &&
          e.tick <= part.at(-1).tick,
      );
      const motionData = motion(part, shot_ticks);
      windows.push({
        engagement_id: windows.length,
        segment_id: s.id,
        round_id: part[0].round_id,
        weapon: weapon(group[0]),
        shot_ticks,
        shot_count: group.length,
        start_tick: part[0].tick,
        end_tick: part.at(-1).tick,
        samples: part.length,
        duration_seconds: (part.at(-1).tick - part[0].tick) / 64,
        damage_dealt_events: relevant.filter(
          (e) =>
            e.event_type === "player_hurt" &&
            e.player_role.includes("attacker"),
        ).length,
        features: motionData.features,
        movement_context: { near_shot: motionData.near_shot },
        part,
      });
    }
  }
  return { windows, skipped };
}
function valid(r) {
  return (
    r &&
    GEOMETRY.every((k) => finite(r[k])) &&
    r.life_state === 0 &&
    r.health > 0 &&
    [2, 3].includes(r.team_num)
  );
}
function bearing(a, b) {
  return (Math.atan2(b.Y - a.Y, b.X - a.X) * 180) / Math.PI;
}
export function geometryIndex(columns) {
  const index = new Map();
  const ticks = columns.get("tick") || [],
    ids = columns.get("steamid") || [];
  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i],
      id = String(ids[i]);
    tickCheck(tick);
    if (!index.has(tick)) index.set(tick, new Map());
    const snap = index.get(tick);
    if (snap.has(id)) throw Error("Duplicate player/tick geometry.");
    snap.set(
      id,
      Object.fromEntries(GEOMETRY.map((k) => [k, columns.get(k)?.[i]])),
    );
  }
  return index;
}
export function fixedTrack(index, id, opponent, part, deaths) {
  const ticks = part.map((r) => r.tick),
    signed_error_degrees = [],
    yaw_rate_dps = [],
    bearing_rate_dps = [],
    segment_ids = [];
  let previous = null,
    segmentId = -1;
  const deathTicks = deaths
    .filter(
      (e) =>
        [id, opponent].includes(String(e.user_steamid)) &&
        e.tick >= ticks[0] &&
        e.tick <= ticks.at(-1),
    )
    .map((e) => e.tick);
  const death = deathTicks.length ? Math.min(...deathTicks) : Infinity;
  for (const tick of ticks) {
    const a = index.get(tick)?.get(id),
      b = index.get(tick)?.get(opponent);
    const ok = Boolean(
      valid(a) &&
      valid(b) &&
      a.team_num !== b.team_num &&
      Math.hypot(b.X - a.X, b.Y - a.Y) > 1e-9 &&
      tick < death,
    );
    // Native parser coordinates are float32; NumPy preserves that dtype through
    // subtraction, atan2 and degrees before subtracting the float64 view yaw.
    const br = ok
      ? Math.fround(
          Math.fround(
            Math.atan2(Math.fround(b.Y - a.Y), Math.fround(b.X - a.X)),
          ) * Math.fround(180 / Math.PI),
        )
      : null;
    const consecutive = Boolean(
      ok &&
      previous?.ok &&
      tick - previous.tick === 1 &&
      a.team_num === previous.a.team_num &&
      b.team_num === previous.b.team_num,
    );
    if (ok && !consecutive) segmentId++;
    signed_error_degrees.push(ok ? angle(br - a.yaw) : null);
    yaw_rate_dps.push(consecutive ? angle(a.yaw - previous.a.yaw) * 64 : null);
    // NumPy's diff and wrapped bearing delta also retain float32 precision.
    const bearingDelta = consecutive ? Math.fround(br - previous.br) : null;
    const shifted = consecutive ? Math.fround(bearingDelta + 180) : null;
    bearing_rate_dps.push(
      consecutive
        ? Math.fround(Math.fround(((shifted % 360) + 360) % 360) - 180) * 64
        : null,
    );
    segment_ids.push(ok ? segmentId : -1);
    previous = { tick, a, b, br, ok };
  }
  return {
    opponent_id: opponent,
    ticks,
    segment_ids,
    signed_error_degrees,
    yaw_rate_dps,
    bearing_rate_dps,
  };
}
function candidate(index, id, tick, deaths) {
  const snap = index.get(tick);
  const a = snap?.get(id);
  const dead = new Set(
    deaths.filter((e) => e.tick <= tick).map((e) => String(e.user_steamid)),
  );
  if (dead.has(id) || !valid(a)) return null;
  const candidates = [];
  for (const [oid, b] of snap) {
    if (
      oid === id ||
      dead.has(oid) ||
      !valid(b) ||
      b.team_num === a.team_num ||
      Math.hypot(b.X - a.X, b.Y - a.Y) <= 1e-9
    )
      continue;
    candidates.push({ id: oid, error: Math.abs(angle(bearing(a, b) - a.yaw)) });
  }
  candidates.sort(
    (a, b) => a.error - b.error || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return candidates[0]?.id ?? null;
}
export function trackingFeatures(track, first) {
  if (!track) return { reason: "no_pre_shot_candidate" };
  const end = track.ticks.indexOf(first - 1);
  if (
    end < 0 ||
    track.segment_ids[end] < 0 ||
    !finite(track.signed_error_degrees[end])
  )
    return { reason: "invalid_pre_shot_endpoint" };
  let start = end;
  while (
    start > 0 &&
    track.ticks[start - 1] >= first - 0.2 * 64 &&
    track.ticks[start] - track.ticks[start - 1] === 1 &&
    track.segment_ids[start - 1] === track.segment_ids[end] &&
    finite(track.signed_error_degrees[start - 1])
  )
    start--;
  if (end - start < 8)
    return { reason: "insufficient_contiguous_pre_shot_intervals" };
  const error = track.signed_error_degrees.slice(start, end + 1),
    rate = track.yaw_rate_dps
      .slice(start + 1, end + 1)
      .map((v, i) => v - track.bearing_rate_dps[start + 1 + i]);
  if (!error.every(finite) || !rate.every(finite))
    throw Error("Invalid tracking support.");
  return {
    values: [quantile(error.map(Math.abs)), quantile(rate.map(Math.abs))],
  };
}
export function score(model, features) {
  if (features.length !== 4 || !features.every((v) => finite(v) && v >= 0))
    throw Error("Four finite nonnegative features required.");
  const contributions = Object.fromEntries(
    model.feature_names.map((k, i) => [
      k,
      ((Math.log1p(features[i]) - model.scaler_mean[i]) /
        model.scaler_scale[i]) *
        model.coefficients[i],
    ]),
  );
  const z =
    model.intercept + Object.values(contributions).reduce((a, b) => a + b, 0);
  return {
    score: z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)),
    contributions,
    intercept: model.intercept,
  };
}
export function finishAnalysis(seg, windows, index, events, id, model) {
  const eligible = [],
    excluded = {},
    curves = {};
  for (const w of windows) {
    const deaths = (events.player_death || []).filter(
      (e) => e.tick >= w.start_tick && e.tick <= w.end_tick,
    );
    const opponent = candidate(index, id, w.shot_ticks[0] - 1, deaths);
    const track = opponent
      ? fixedTrack(index, id, opponent, w.part, deaths)
      : null;
    const tf = trackingFeatures(track, w.shot_ticks[0]);
    if (tf.values) eligible.push(tf.values);
    else excluded[tf.reason] = (excluded[tf.reason] || 0) + 1;
    // Require geometry to reproduce the shooter inputs used by segmentation.
    for (const r of w.part) {
      const a = index.get(r.tick)?.get(id);
      if (
        !a ||
        GEOMETRY.some(
          (k) =>
            !Object.is(a[k], r[k]) &&
            !(Number.isNaN(a[k]) && Number.isNaN(r[k])),
        )
      )
        throw Error("Re-extracted shooter geometry differs.");
    }
    let unwrapped = w.part[0].yaw;
    const points = w.part.map((r, i) => {
      const before = w.part[i - 1];
      const dy = before ? angle(r.yaw - before.yaw) : 0;
      if (before) unwrapped += dy;
      return {
        t: (r.tick - w.shot_ticks[0]) / 64,
        yaw: unwrapped,
        pitch: r.pitch,
        speed: before
          ? Math.hypot(dy, r.pitch - before.pitch) /
            ((r.tick - before.tick) / 64)
          : null,
        break_before: false,
      };
    });
    const tracking = track
      ? track.ticks.map((t, i) => ({
          t: (t - w.shot_ticks[0]) / 64,
          error: track.signed_error_degrees[i],
          yaw_rate: track.yaw_rate_dps[i],
          bearing_rate: track.bearing_rate_dps[i],
          break_before: Boolean(
            i &&
            (track.segment_ids[i] !== track.segment_ids[i - 1] ||
              t - track.ticks[i - 1] > 1),
          ),
        }))
      : [];
    const { part, ...window } = w;
    curves[w.engagement_id] = {
      window,
      points,
      tracking,
      shots: w.shot_ticks.map((t) => (t - w.shot_ticks[0]) / 64),
      opponent_id: opponent,
    };
  }
  const speed = ["p95_speed", "mean_accel"].map((k) =>
    quantile(
      windows
        .map((w) => w.movement_context.near_shot[k])
        .filter((v) => finite(v) && v >= 0),
    ),
  );
  const features =
    eligible.length >= 5 && speed.every(finite)
      ? [...speed, ...[0, 1].map((i) => quantile(eligible.map((v) => v[i])))]
      : null;
  const prediction = {
    model_sha256:
      "ff9b7d1a35b2b8281864180d7cf3831a232eb88b0f85cdf9c584efafd33917bd",
    steamid: id,
    threshold: model.threshold,
    feature_version: model.feature_version,
    coverage: { eligible_windows: eligible.length, excluded_windows: excluded },
    windows: windows.length,
    round_event_warnings: seg.quality.round_event_anomalies,
    features,
    status: "insufficient_evidence",
    score: null,
    flagged: null,
    note: "Uncalibrated review priority, not cheating probability. Insufficient evidence is unresolved.",
    runtime: "browser-js-v1",
  };
  if (features) {
    Object.assign(prediction, score(model, features));
    prediction.flagged = prediction.score >= model.threshold;
    prediction.status = prediction.flagged ? "flag_for_review" : "not_flagged";
  }
  return {
    prediction,
    quality: seg.quality,
    windows: windows.map((w) => ({
      id: w.engagement_id,
      round: w.round_id,
      weapon: w.weapon,
      shots: w.shot_count,
      duration: w.duration_seconds,
      damage: w.damage_dealt_events,
      start_tick: w.start_tick,
      end_tick: w.end_tick,
    })),
    curves,
    tickrate: 64,
  };
}
