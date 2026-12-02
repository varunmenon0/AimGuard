import { evidenceResult } from "./browser-store.js";
const escape = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
export function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function chart(curve, mode) {
  const first = curve.points[0] || {};
  const modes = {
    angles: {
      label: "View angle Δ (°)",
      points: curve.points.map((p) => ({
        ...p,
        yaw: p.yaw - first.yaw,
        pitch: p.pitch - first.pitch,
      })),
      keys: ["yaw", "pitch"],
    },
    speed: { label: "Angular speed (°/s)", points: curve.points, keys: ["speed"] },
    error: { label: "Horizontal alignment (°)", points: curve.tracking, keys: ["error"] },
    tracking: {
      label: "View yaw / opponent bearing (°/s)",
      points: curve.tracking,
      keys: ["yaw_rate", "bearing_rate"],
    },
  };
  const { label, points, keys } = modes[mode],
    values = points.flatMap((p) => keys.map((k) => p[k])).filter(Number.isFinite);
  if (!values.length) return `<p>${label}: no supported samples.</p>`;
  const min = Math.min(0, ...values),
    max = Math.max(min + 1, ...values),
    lo = curve.points[0]?.t || 0,
    hi = curve.points.at(-1)?.t || 1;
  const x = (t) => 40 + ((t - lo) / Math.max(0.01, hi - lo)) * 700,
    y = (v) => 150 - ((v - min) / (max - min)) * 120;
  const paths = keys
    .map((key, i) => {
      let drawing = false;
      const path = points
        .map((p) => {
          if (p.break_before || !Number.isFinite(p[key])) drawing = false;
          if (!Number.isFinite(p[key])) return "";
          const cmd = drawing ? "L" : "M";
          drawing = true;
          return `${cmd}${x(p.t).toFixed(2)},${y(p[key]).toFixed(2)}`;
        })
        .join(" ");
      return `<path d="${path}" fill="none" stroke="${i ? "#497aa1" : "#17745d"}" stroke-width="1.5"/>`;
    })
    .join("");
  return `<svg viewBox="0 0 780 195" role="img" aria-label="${label}">${paths}${curve.shots.map((t) => `<path d="M${x(t)} 20V160" stroke="#a57828" stroke-dasharray="3 4"/>`).join("")}<text x="40" y="15">${label} · ${min.toFixed(1)} to ${max.toFixed(1)}</text><text x="40" y="185">${lo.toFixed(2)}s to ${hi.toFixed(2)}s relative to first shot · gold: weapon fire</text></svg>`;
}
export function evidenceHtml(job, r) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AimGuard evidence</title><style>body{font:16px system-ui;line-height:1.6;max-width:1000px;margin:40px auto;padding:24px;color:#172725}h1,h2{line-height:1.2}section{border-top:1px solid #cad6d0;margin-top:24px;padding-top:20px}svg{width:100%;background:#f4f8f6}code{overflow-wrap:anywhere}td,th{text-align:left;padding:8px}pre{white-space:pre-wrap}</style><h1>AimGuard player review</h1><p>${escape(job.player)} · ${escape(job.replay_name)} · ${escape(job.map)}</p><h2>${escape(r.prediction.status.replaceAll("_", " "))} · ${r.prediction.score === null ? "Unavailable" : (r.prediction.score * 100).toFixed(2) + " / 100"}</h2><p>Threshold: 75/100. Uncalibrated review priority, not cheating probability. A non-flag does not certify legitimate play. Geometry does not establish visibility or intended target.</p><p>Windows: ${r.prediction.windows}; eligible tracking windows: ${r.prediction.coverage.eligible_windows}. Browser implementation of the frozen v0.6 recipe.</p><p>Model SHA-256: <code>${escape(r.prediction.model_sha256)}</code><br>Demo SHA-256: <code>${escape(r.prediction.demo_sha256)}</code></p><h2>Model measurements</h2><pre>${escape(JSON.stringify({ features: r.prediction.features, contributions: r.prediction.contributions, coverage: r.prediction.coverage }, null, 2))}</pre><h2>Data quality</h2><pre>${escape(JSON.stringify(r.quality, null, 2))}</pre>${Object.values(
    r.curves,
  )
    .map(
      (c) =>
        `<section><h2>Window ${c.window.engagement_id + 1} · Round ${c.window.round_id} · ${escape(c.window.weapon)}</h2><p>Ticks ${c.window.start_tick}–${c.window.end_tick} · ${c.window.shot_count} shots</p>${["angles", "speed", "error", "tracking"].map((mode) => chart(c, mode)).join("")}</section>`,
    )
    .join("")}</html>`;
}
// ZIP "store" format: standard CRC32 entries, no external library or service.
export function zip(entries) {
  const enc = new TextEncoder(),
    parts = [],
    central = [];
  let offset = 0;
  const crc = (bytes) => {
    let crc = 0xffffffff;
    for (const b of bytes) {
      crc ^= b;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  for (const [name, text] of entries) {
    const nameBytes = enc.encode(name),
      data = enc.encode(text),
      checksum = crc(data),
      local = new Uint8Array(30 + nameBytes.length),
      view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint32(14, checksum, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    parts.push(local, data);
    const header = new Uint8Array(46 + nameBytes.length),
      v = new DataView(header.buffer);
    v.setUint32(0, 0x02014b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 20, true);
    v.setUint32(16, checksum, true);
    v.setUint32(20, data.length, true);
    v.setUint32(24, data.length, true);
    v.setUint16(28, nameBytes.length, true);
    v.setUint32(42, offset, true);
    header.set(nameBytes, 46);
    central.push(header);
    offset += local.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0),
    end = new Uint8Array(22),
    v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, entries.length, true);
  v.setUint16(10, entries.length, true);
  v.setUint32(12, size, true);
  v.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}
export async function exportEvidence(job, htmlOnly = false) {
  const r = await evidenceResult(job.id);
  if (!r) throw Error("Evidence unavailable.");
  const page = evidenceHtml(job, r);
  if (htmlOnly) {
    download(
      new Blob([page], { type: "text/html" }),
      `AimGuard-${job.id.slice(0, 8)}.html`,
    );
    return;
  }
  download(
    zip([
      ["review.html", page],
      ["prediction.json", JSON.stringify(r.prediction, null, 2)],
      ["evidence.json", JSON.stringify(r, null, 2)],
      [
        "source.json",
        JSON.stringify(
          {
            file: job.replay_name,
            player: job.player,
            steamid: job.steamid,
            created: job.created,
          },
          null,
          2,
        ),
      ],
    ]),
    `AimGuard-${job.id.slice(0, 8)}-evidence.zip`,
  );
}
