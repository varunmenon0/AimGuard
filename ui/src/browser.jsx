import React, { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Crosshair,
  History,
  Plus,
  HardDrive,
  Settings2,
  X,
  FilePlus2,
  Play,
  Info,
} from "lucide-react";
import { api, importReplay } from "./browser-store.js";
import { SAMPLE, sampleFile } from "./browser-sample.js";
import { exportEvidence } from "./browser-export.js";
import { bytes, setApiTransport } from "./client.js";
import { Spinner, Empty } from "./components.jsx";
import { HistoryPage, JobTable } from "./LibraryPages.jsx";
import Review from "./Review.jsx";
import MatchReview from "./MatchReview.jsx";
import "./style.css";
import "./browser.css";
setApiTransport(api);
function App() {
  const [clearing, setClearing] = useState(false);
  const importController = useRef(null);
  const sampleLoaded = useRef(false);
  const [boot, setBoot] = useState(null),
    [error, setError] = useState(""),
    [toast, setToast] = useState(""),
    [page, setPage] = useState("workspace");
  const [replays, setReplays] = useState([]),
    [jobs, setJobs] = useState([]),
    [matches, setMatches] = useState([]),
    [selected, setSelected] = useState(null),
    [player, setPlayer] = useState(""),
    [activeId, setActiveId] = useState(null);
  const [importing, setImporting] = useState(false),
    [reading, setReading] = useState(""),
    [starting, setStarting] = useState(false),
    [query, setQuery] = useState("");
  const refresh = async () => {
    const [r, j, m] = await Promise.all([
      api("/api/replays"),
      api("/api/jobs"),
      api("/api/matches"),
    ]);
    setReplays(r.some((x) => x.id === SAMPLE.id) ? [...r] : [SAMPLE, ...r]);
    setJobs([...j]);
    setMatches(m);
  };
  useEffect(() => {
    api("/api/bootstrap")
      .then(async (b) => {
        setBoot(b);
        await refresh();
      })
      .catch((e) => setError(e.message));
    const t = setInterval(() => refresh().catch((e) => setToast(e.message)), 900);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(""), 7000);
      return () => clearTimeout(t);
    }
  }, [toast]);
  const replay = replays.find((r) => r.id === selected),
    roster = replay?.metadata;
  const items = [...matches, ...jobs.filter((j) => !j.match_id)].sort((a, b) =>
    b.created.localeCompare(a.created),
  );
  const current =
    jobs.find((j) => j.id === activeId) || matches.find((m) => m.id === activeId);
  const open = (job) => {
    setActiveId(job.id);
    setPage("workspace");
  };
  const newReview = () => {
    setActiveId(null);
    setPage("workspace");
  };
  const choose = (r) => {
    if (r.id === SAMPLE.id && !sampleLoaded.current) {
      void loadSample();
      return;
    }
    setSelected(r.id);
    setPlayer(r.metadata.players[0]?.steamid || "");
    setActiveId(null);
  };
  const importFile = async (file) => {
    if (!file) return;
    setReading("Opening recording on this device…");
    try {
      importController.current = new AbortController();
      const r = await importReplay(
        file,
        (p) => setReading(p.message),
        importController.current.signal,
      );
      await refresh();
      choose(r);
      setImporting(false);
      setPage("workspace");
      return true;
    } catch (e) {
      if (e.name !== "AbortError") setToast(e.message);
      return false;
    } finally {
      setReading("");
    }
  };
  const loadSample = async () => {
    const controller = new AbortController();
    importController.current = controller;
    setImporting(true);
    setReading("Opening the included sample… First load downloads 109 MiB.");
    try {
      const file = await sampleFile(controller.signal);
      if (controller.signal.aborted) return;
      sampleLoaded.current = true;
      if (!(await importFile(file))) sampleLoaded.current = false;
    } catch (e) {
      if (e.name !== "AbortError") setToast(e.message);
    } finally {
      setReading("");
      setImporting(false);
    }
  };
  const clearHistory = async () => {
    if (
      !window.confirm(
        "Clear all analysis history and saved evidence in this browser? This cannot be undone. Your replay library and included sample will stay available.",
      )
    )
      return;
    setClearing(true);
    try {
      await api("/api/history/clear", { method: "POST" });
      setActiveId(null);
      await refresh();
      setToast("Analysis history cleared.");
    } catch (e) {
      setToast(e.message);
    } finally {
      setClearing(false);
    }
  };
  const start = async (all = false) => {
    setStarting(true);
    try {
      const job = await api(all ? "/api/matches" : "/api/analyses", {
        method: "POST",
        body: JSON.stringify({ replay_id: selected, steamid: player }),
      });
      await refresh();
      open(job);
    } catch (e) {
      setToast(e.message);
    } finally {
      setStarting(false);
    }
  };
  const cancel = async (kind, id) => {
    try {
      await api(`/api/${kind}/${id}/cancel`, { method: "POST" });
      await refresh();
    } catch (e) {
      setToast(e.message);
    }
  };
  const exportJob = (job, html = false) =>
    exportEvidence(job, html).catch((e) => setToast(e.message));
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a href="/" className="brand browser-brand">
          <Crosshair size={30} />
          <div>
            aimguard<span>BROWSER WORKSPACE</span>
          </div>
        </a>
        <div className="nav-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {[
            ["workspace", Crosshair, "Replay analysis"],
            ["history", History, "Analysis history"],
            ["settings", Settings2, "Settings"],
          ].map(([key, Icon, label]) => (
            <button
              key={key}
              className={`nav-item ${page === key ? "active" : ""}`}
              onClick={() => setPage(key)}
              aria-label={label}
              aria-current={page === key ? "page" : undefined}
            >
              <Icon size={17} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <h4>A closer look at the aim.</h4>
          <p>The full review workflow. Inside your browser.</p>
        </div>
        <div className="sidebar-bottom">
          <div className="engine-line">
            <span className="status-dot" />
            Browser engine <small>v0.6</small>
          </div>
          <div className="privacy-line">
            <HardDrive size={12} />
            Files stay on this device
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumbs">
            WORKSPACE <span>/</span>
            <strong>
              {page === "history"
                ? "HISTORY"
                : page === "settings"
                  ? "SETTINGS"
                  : current
                    ? "REVIEW"
                    : "REPLAY ANALYSIS"}
            </strong>
          </div>
          <div className="connection">
            <span className="status-dot" />
            On this device
          </div>
        </header>
        <main>
          {!boot ? (
            <div className="boot-state">
              {error ? (
                <p role="alert">{error}</p>
              ) : (
                <>
                  <Spinner />
                  Opening your browser workspace…
                </>
              )}
            </div>
          ) : page === "history" ? (
            <HistoryPage
              jobs={items}
              onOpen={open}
              onNew={newReview}
              onClear={clearHistory}
              clearing={clearing}
              clearDisabled={jobs.some((j) => ["queued", "running"].includes(j.status))}
            />
          ) : page === "settings" ? (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">WORKSPACE DETAILS</div>
                  <h1>On this device.</h1>
                  <p>Browser analysis and local evidence storage.</p>
                </div>
              </div>
              <div className="settings-grid">
                <section className="panel settings-card">
                  <h2>Frozen analysis engine</h2>
                  <dl>
                    <div>
                      <dt>Version</dt>
                      <dd>0.6.0 · browser JavaScript</dd>
                    </div>
                    <div>
                      <dt>Review threshold</dt>
                      <dd>75 / 100</dd>
                    </div>
                    <div>
                      <dt>Configured tick rate</dt>
                      <dd>64 Hz</dd>
                    </div>
                  </dl>
                  <p>
                    The same four measurements, weights and threshold as the local app.
                    Scores are review priorities, not cheating probabilities.
                  </p>
                  <details className="technical">
                    <summary>Model identity</summary>
                    <code>{boot.model.model_sha256}</code>
                  </details>
                </section>
                <section className="panel settings-card">
                  <h2>Browser storage</h2>
                  <p>
                    Saved reviews and their curves stay in this browser on this device.
                    They are never shared with other visitors.
                  </p>
                  <p>
                    Keep this page open during analysis. Add the same replay again after
                    reopening; saved evidence can be viewed without it.
                  </p>
                  <p>
                    Clearing site data or private browsing can remove history. Export
                    evidence you want to keep. Desktop browsers support .dem files up to
                    512 MiB.
                  </p>
                </section>
              </div>
            </>
          ) : current?.kind === "match" ? (
            <MatchReview
              match={current}
              onBack={newReview}
              onOpen={open}
              onCancel={() => cancel("matches", current.id)}
            />
          ) : current ? (
            <Review
              job={current}
              onBack={() =>
                current.match_id
                  ? open(matches.find((m) => m.id === current.match_id))
                  : newReview()
              }
              backLabel={current.match_id ? "Match review" : "Replay workspace"}
              onCancel={() => cancel("jobs", current.id)}
              onExport={() => exportJob(current)}
              onReport={() => exportJob(current, true)}
            />
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <div className="eyebrow">THE REVIEW DESK</div>
                  <h1>
                    Replay analysis<span className="title-period">.</span>
                  </h1>
                  <p>Open a recording. Review a player or the complete match.</p>
                </div>
                <button className="button primary" onClick={() => setImporting(true)}>
                  <Plus size={16} />
                  Add replay
                </button>
              </div>
              <div className="notice">
                <HardDrive size={17} />
                <div>
                  Analysis runs entirely on this device. Keep this tab open while a review
                  is running.
                </div>
              </div>
              <section className="panel sample-panel">
                <div>
                  <strong>Try the included flagged replay</strong>
                  <p>
                    Select the sample in the library, then Analyze all players to explore
                    its review flags and aim curves. No file selection needed.
                  </p>
                  <small>
                    First load: 109 MiB · Previously inspected XGuardian example selected
                    because it flags. A review flag is not proof of active aimbot use.
                  </small>
                </div>
                <a
                  className="text-button"
                  href="/samples/ATTRIBUTION.txt"
                  target="_blank"
                  rel="noreferrer"
                >
                  Sample source and license
                </a>
              </section>
              <div className="work-grid">
                <section className="panel library-panel">
                  <div className="panel-heading">
                    <h2>
                      Replay library <span className="count">{replays.length}</span>
                    </h2>
                  </div>
                  <div className="library-controls">
                    <div className="search-box">
                      <input
                        aria-label="Search replay library"
                        placeholder="Find a replay…"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="replay-list">
                    {replays
                      .filter((r) =>
                        `${r.name} ${r.map}`.toLowerCase().includes(query.toLowerCase()),
                      )
                      .map((r) => (
                        <button
                          key={r.id}
                          className={`replay-row ${selected === r.id ? "selected" : ""}`}
                          onClick={() => choose(r)}
                        >
                          <div className="map-tile">CS</div>
                          <div className="replay-copy">
                            <div>{r.name}</div>
                            <span>
                              {r.map}
                              <i />
                              This browser
                            </span>
                          </div>
                          <span className="file-size">{bytes(r.size)}</span>
                        </button>
                      ))}
                    {!replays.length && (
                      <Empty icon={FilePlus2} title="Your library starts here">
                        Add a .dem recording from your computer. No installation or upload
                        required.
                      </Empty>
                    )}
                  </div>
                  <button className="library-add" onClick={() => setImporting(true)}>
                    <Plus size={16} />
                    Add a recording
                  </button>
                </section>
                <section className="panel player-panel">
                  <div className="panel-heading">
                    <h2>Set up your review</h2>
                  </div>
                  {!replay ? (
                    <Empty title="Choose a replay">
                      Select a recording to see its players.
                    </Empty>
                  ) : (
                    <>
                      <div className="replay-detail">
                        <div className="replay-detail-label">
                          {replay.map.toUpperCase()}
                        </div>
                        <h3>{replay.name}</h3>
                        <span>{roster.players.length} recorded human players</span>
                      </div>
                      <div className="roster-heading">
                        <span>SELECT A PLAYER</span>
                      </div>
                      <div className="player-list">
                        {roster.players.map((p) => (
                          <button
                            key={p.steamid}
                            className={`player-row ${player === p.steamid ? "selected" : ""}`}
                            onClick={() => setPlayer(p.steamid)}
                          >
                            <span className="avatar">
                              {p.name.slice(0, 2).toUpperCase()}
                            </span>
                            <span className="browser-player-name">
                              <strong>{p.name}</strong>
                              <small>{p.steamid}</small>
                            </span>
                            <span className="team-badge">
                              {p.team === 2 ? "T" : p.team === 3 ? "CT" : "—"}
                            </span>
                          </button>
                        ))}
                      </div>
                      <div className="player-actions">
                        <button
                          className="button primary full"
                          disabled={!player || starting}
                          onClick={() => start()}
                        >
                          {starting ? <Spinner /> : <Play size={14} />}Analyze player
                        </button>
                        <button
                          className="button secondary full match-start"
                          disabled={starting}
                          onClick={() => start(true)}
                        >
                          Analyze all players <span>{roster.players.length}</span>
                        </button>
                        <p>Frozen detector · 64 Hz analysis</p>
                      </div>
                    </>
                  )}
                </section>
              </div>
              <section className="recent-section">
                <div className="section-heading">
                  <h2>Recent analyses</h2>
                  <button className="text-button" onClick={() => setPage("history")}>
                    View history
                  </button>
                </div>
                <JobTable jobs={items.slice(0, 4)} onOpen={open} />
              </section>
            </>
          )}
        </main>
        <footer className="app-footer">
          <a href="/">AIMGUARD · BROWSER WORKSPACE</a>
          <span>Evidence before conclusions.</span>
        </footer>
      </div>
      {importing && (
        <div className="modal-overlay">
          <section
            className="import-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="browser-import-title"
          >
            <div className="modal-heading">
              <div>
                <div className="eyebrow">ADD TO YOUR WORKSPACE</div>
                <h2 id="browser-import-title">Open a replay.</h2>
              </div>
              <button
                className="icon-button"
                aria-label="Close import dialog"
                onClick={() => {
                  importController.current?.abort();
                  setImporting(false);
                }}
              >
                <X size={20} />
              </button>
            </div>
            <label
              className="drop-zone browser-drop"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!reading) importFile(e.dataTransfer.files[0]);
              }}
            >
              <FilePlus2 size={32} />
              <strong>
                {reading ? "Reading your recording…" : "Drop a replay here"}
              </strong>
              <span>or choose a .dem file</span>
              <small>Desktop browsers · up to 512 MiB</small>
              <input
                type="file"
                accept=".dem"
                aria-label="Choose a CS2 demo file"
                disabled={Boolean(reading)}
                onChange={(e) => importFile(e.target.files[0])}
              />
            </label>
            {reading && (
              <p className="modal-description" role="status">
                <Spinner />
                {reading}
              </p>
            )}
            <p className="modal-description">
              Your file is processed locally. Saved evidence stays in this browser.
            </p>
          </section>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          <Info size={16} />
          <span>{toast}</span>
          <button
            className="icon-button"
            onClick={() => setToast("")}
            aria-label="Dismiss message"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
