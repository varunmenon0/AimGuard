const image = document.querySelector("#preview-image"),
  caption = document.querySelector("#preview-caption");
const previews = {
  "01-workspace.png": [
    "AimGuard replay library and player selection",
    "The local app’s replay library and player selection. Published examples use anonymized names and filenames.",
  ],
  "02-history.png": [
    "AimGuard saved analysis history",
    "Saved player reviews, including review flags and non-flags. A non-flag does not certify legitimate play.",
  ],
  "03-legitimate-review.png": [
    "AimGuard player evidence and trajectory curves",
    "A saved review showing trajectory measurements and signed model contributions. Scores are review priorities, not cheating probabilities.",
  ],
  "04-cheating-review.png": [
    "AimGuard flagged player review",
    "A review flag from a source-cheating-labeled example. The label does not establish that an aimbot was active in the displayed window.",
  ],
};
const tabs = [...document.querySelectorAll("[role=tab]")];
function selectTab(tab) {
  for (const t of tabs) t.setAttribute("aria-selected", String(t === tab));
  image.src = `./assets/${tab.dataset.image}`;
  image.alt = previews[tab.dataset.image][0];
  caption.textContent = previews[tab.dataset.image][1];
}
for (const tab of tabs) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const next =
      tabs[
        (tabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) %
          tabs.length
      ];
    next.focus();
    selectTab(next);
  });
}
const dialog = document.querySelector("#image-dialog");
document.querySelector("#expand-preview").addEventListener("click", () => {
  document.querySelector("#full-image").src = image.src;
  dialog.showModal();
});
document
  .querySelector("#close-image")
  .addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (e) => {
  if (e.target === dialog) dialog.close();
});
const input = document.querySelector("#demo-file"),
  drop = document.querySelector("#drop-zone"),
  status = document.querySelector("#status"),
  cancel = document.querySelector("#cancel");
let worker,
  generation = 0;
function message(text, error = false) {
  status.textContent = text;
  status.classList.toggle("error", error);
}
function stop() {
  generation++;
  worker?.terminate();
  worker = null;
  document.body.classList.remove("busy");
  cancel.hidden = true;
}
function stat(value, label) {
  const div = document.createElement("div"),
    number = document.createElement("strong"),
    text = document.createElement("span");
  number.textContent = value == null ? "—" : value.toLocaleString();
  text.textContent = label;
  div.append(number, text);
  return div;
}
async function inspect(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".dem"))
    return message("Choose a CS2 .dem file.", true);
  if (file.size > 512 * 1024 ** 2)
    return message(
      "Browser inspection is limited to 512 MiB. Use the local app for larger recordings.",
      true,
    );
  stop();
  const current = generation;
  document.querySelector("#demo-result").hidden = true;
  document.body.classList.add("busy");
  cancel.hidden = false;
  message("Opening the file on this device…");
  try {
    const buffer = await file.arrayBuffer();
    if (current !== generation) return;
    worker = new Worker(new URL("./parser-worker.js", import.meta.url), {
      type: "module",
    });
    worker.onerror = () => {
      if (current !== generation) return;
      stop();
      message(
        "The browser could not finish this recording. Try a smaller demo or use the local app.",
        true,
      );
    };
    worker.onmessage = ({ data }) => {
      if (current !== generation) return;
      if (data.type === "progress") {
        message(data.message);
        return;
      }
      stop();
      if (data.type === "error") {
        message(data.message, true);
        return;
      }
      document.querySelector("#demo-map").textContent = data.map
        .replace(/^de_/, "")
        .replaceAll("_", " ")
        .toUpperCase();
      document.querySelector("#demo-name").textContent = file.name;
      const counters = document.querySelector("#event-counts");
      counters.replaceChildren(
        stat(data.counts.round_start, "Round starts"),
        stat(data.counts.weapon_fire, "Weapon fires"),
        stat(data.counts.player_death, "Deaths"),
      );
      const players = document.querySelector("#demo-players");
      players.replaceChildren();
      for (const player of data.players) {
        const li = document.createElement("li"),
          copy = document.createElement("div"),
          name = document.createElement("span"),
          id = document.createElement("small"),
          team = document.createElement("span");
        name.textContent = player.name;
        id.textContent = player.id;
        team.textContent =
          player.team === 2 ? "T" : player.team === 3 ? "CT" : "—";
        team.className = "team";
        copy.append(name, id);
        li.append(copy, team);
        players.append(li);
      }
      document.querySelector("#demo-result").hidden = false;
      message(
        `Inspected locally · ${data.players.length} recorded human players. No file data was uploaded.`,
      );
    };
    worker.postMessage({ buffer }, [buffer]);
  } catch {
    if (current === generation) {
      stop();
      message("This file could not be read. Try selecting it again.", true);
    }
  }
}
input.addEventListener("change", () => {
  inspect(input.files?.[0]);
  input.value = "";
});
drop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    input.click();
  }
});
drop.addEventListener("dragover", (e) => {
  e.preventDefault();
  drop.classList.add("dragging");
});
drop.addEventListener("dragleave", () => drop.classList.remove("dragging"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("dragging");
  inspect(e.dataTransfer.files[0]);
});
cancel.addEventListener("click", () => {
  stop();
  message("Inspection cancelled. No files were uploaded.");
});
