import init, {
  parseHeader,
  parseTicks,
  parseEvent,
} from "./vendor/demoparser2/demoparser2.js";
let ready;
self.onmessage = async ({ data }) => {
  try {
    ready ||= init({
      module_or_path: new URL(
        "./vendor/demoparser2/demoparser2_bg.wasm",
        import.meta.url,
      ),
    });
    await ready;
    const bytes = new Uint8Array(data.buffer);
    if (String.fromCharCode(...bytes.slice(0, 7)) !== "PBDEMS2")
      throw new Error("Choose a Source 2 CS2 .dem recording.");
    self.postMessage({ type: "progress", message: "Reading the demo header…" });
    const header = parseHeader(bytes);
    self.postMessage({
      type: "progress",
      message: "Reading recorded player identities…",
    });
    const columns = parseTicks(bytes, ["team_num"], null, null, true);
    const ids = columns.get("steamid") || [],
      names = columns.get("name") || [],
      teams = columns.get("team_num") || [];
    const roster = new Map();
    for (let i = 0; i < ids.length; i++) {
      const id = String(ids[i]);
      if (!/^\d+$/.test(id)) continue;
      const n = BigInt(id);
      if (n >> 32n !== 0x01100001n || (n & 0xffffffffn) === 0n) continue;
      roster.set(id, { id, name: names[i] || id, team: teams[i] });
    }
    if (!roster.size)
      throw new Error("No supported human player identities were found.");
    self.postMessage({
      type: "progress",
      message: "Reading round and weapon events…",
    });
    const counts = {};
    for (const event of ["round_start", "weapon_fire", "player_death"]) {
      try {
        counts[event] = parseEvent(bytes, event).length;
      } catch {
        counts[event] = null;
      }
    }
    self.postMessage({
      type: "result",
      map: header.get("map_name") || "Unknown map",
      players: [...roster.values()],
      counts,
    });
  } catch (error) {
    ready = null;
    self.postMessage({
      type: "error",
      message: `This recording could not be inspected. ${error instanceof Error ? error.message : String(error)}`,
    });
  }
};
