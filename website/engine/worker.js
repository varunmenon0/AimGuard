import { initialize, inspect, readEvents, analyze } from "./parser.js";
let bytes, events, model;
const MODEL_SHA =
  "ff9b7d1a35b2b8281864180d7cf3831a232eb88b0f85cdf9c584efafd33917bd";
self.onmessage = async ({ data }) => {
  const progress = (message, stage) =>
    self.postMessage({ type: "progress", message, stage });
  try {
    await initialize();
    if (!model) {
      const response = await fetch(new URL("./model.json", import.meta.url));
      if (!response.ok) throw Error("Model unavailable.");
      const buffer = await response.arrayBuffer();
      const hash = [
        ...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer)),
      ]
        .map((v) => v.toString(16).padStart(2, "0"))
        .join("");
      if (hash !== MODEL_SHA) throw Error("Frozen model checksum differs.");
      model = JSON.parse(new TextDecoder().decode(buffer));
    }
    if (data.command === "open") {
      bytes = new Uint8Array(data.buffer);
      events = null;
      const meta = inspect(bytes, progress);
      self.postMessage({ type: "result", result: meta });
    } else if (data.command === "analyze") {
      if (!bytes) throw Error("Select the replay file again.");
      events ||= readEvents(bytes, progress);
      const result = analyze(bytes, events, data.steamid, model, progress);
      self.postMessage({ type: "result", result });
    } else throw Error("Unknown analysis request.");
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
