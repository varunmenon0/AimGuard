import init, {
  parseHeader,
  parseTicks,
  parseEvent,
} from "../vendor/demoparser2/demoparser2.js";
import {
  FIELDS,
  GEOMETRY,
  rows,
  segment,
  engagements,
  geometryIndex,
  finishAnalysis,
} from "./analysis.js";
let initialized;
export async function initialize(source) {
  initialized ||= init({
    module_or_path:
      source ||
      new URL("../vendor/demoparser2/demoparser2_bg.wasm", import.meta.url),
  });
  await initialized;
}
export function readEvents(bytes, progress = () => {}) {
  const events = {};
  for (const name of [
    "round_start",
    "round_freeze_end",
    "round_end",
    "weapon_fire",
    "player_hurt",
    "player_death",
  ]) {
    progress(`Reading ${name.replaceAll("_", " ")} events…`, 0);
    // Missing required event types must not become a successful negative result.
    events[name] = parseEvent(bytes, name).map((e) => Object.fromEntries(e));
  }
  return events;
}
export function inspect(bytes, progress = () => {}) {
  if (String.fromCharCode(...bytes.slice(0, 8)) !== "PBDEMS2\0")
    throw Error("Choose a Source 2 CS2 .dem recording.");
  const header = parseHeader(bytes);
  progress("Reading recorded player identities…", 0);
  const columns = parseTicks(bytes, ["team_num"], null, null, true),
    ids = columns.get("steamid") || [],
    names = columns.get("name") || [],
    teams = columns.get("team_num") || [];
  const roster = new Map();
  for (let i = 0; i < ids.length; i++) {
    const id = String(ids[i]);
    if (!/^\d+$/.test(id)) throw Error("Parser returned an inexact identity.");
    const n = BigInt(id);
    if (n >> 32n !== 0x01100001n || (n & 0xffffffffn) === 0n) continue;
    roster.set(id, { steamid: id, name: names[i] || id, team: teams[i] });
  }
  if (!roster.size) throw Error("No supported human player identities found.");
  return {
    map: header.get("map_name") || "Unknown map",
    players: [...roster.values()],
  };
}
export function analyze(bytes, events, id, model, progress = () => {}) {
  progress("Reading live player telemetry…", 0);
  const telemetry = parseTicks(bytes, FIELDS, null, [id], true);
  for (const field of FIELDS)
    if (!telemetry.has(field))
      throw Error(`Required property unavailable: ${field}`);
  const seg = segment(rows(telemetry), events, id);
  progress("Building phase-checked combat windows…", 1);
  const { windows } = engagements(seg);
  const ticks = Int32Array.from(
    [...new Set(windows.flatMap((w) => w.part.map((r) => r.tick)))].sort(
      (a, b) => a - b,
    ),
  );
  progress("Following geometric opponents…", 2);
  const geometry = ticks.length
    ? geometryIndex(parseTicks(bytes, GEOMETRY, ticks, null, true))
    : new Map();
  progress("Scoring the frozen model…", 3);
  return finishAnalysis(seg, windows, geometry, events, id, model);
}
