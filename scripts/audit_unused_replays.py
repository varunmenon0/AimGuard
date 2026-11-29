"""Audit freshness using replay hashes, identity metadata and source labels only.

No trajectory properties, predictions, fitting, scoring or reservation writes.
The optional cached-prefix pass reads existing bytes only; it never downloads.
"""

import argparse
import hashlib
import json
import shutil
import tarfile
import tempfile
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from scripts.acquire_fresh_cases import metadata_labels, unique_exact_id
from scripts.audit_replay_identities import CONTROLLER_ID, account_id, identity_evidence


def digest(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(8 * 1024**2), b""):
            h.update(chunk)
    return h.hexdigest()


def write(path, value):
    Path(path).write_text(
        json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def records(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from records(child)
    elif isinstance(value, list):
        for child in value:
            yield from records(child)


def identities(path):
    from demoparser2 import DemoParser

    from aimguard.gameplay import identity_strings

    parser = DemoParser(str(path))
    info = parser.parse_player_info()
    ticks = parser.parse_ticks([CONTROLLER_ID])
    raw = identity_strings(ticks[CONTROLLER_ID])
    if not raw.equals(identity_strings(ticks["steamid"])):
        raise ValueError("Controller and exported identity streams disagree")
    snapshot = set(identity_strings(info["steamid"])) - {""}
    streamed = set(raw) - {""}
    team = parser.parse_event("player_team")
    bot_events = (
        int(team["isbot"].eq(True).sum())
        if hasattr(team, "columns") and "isbot" in team
        else 0
    )
    proof = identity_evidence(snapshot, streamed, bot_events)
    return dict(
        proof,
        snapshot=sorted(snapshot),
        controller=sorted(streamed),
        bot_events=bot_events,
    )


def resolve_labels(rows, humans):
    targets = {}
    for row in rows:
        exact = unique_exact_id(row["steamid"], humans)
        if exact is None or not account_id(exact):
            continue
        label = "cheating" if row["isCheater"] == "1" else "legitimate"
        if exact in targets and targets[exact]["label"] != label:
            raise ValueError("Conflicting source labels for one exact player")
        targets[exact] = {
            "steamid": exact,
            "label": label,
            "source_player_id": row["steamid"],
            "source_label_file": row["source_label_file"],
            "source_label_sha256": row["source_label_sha256"],
        }
    return sorted(targets.values(), key=lambda t: t["steamid"])


def status_for(sha, humans, used, reserved, blocked, targets):
    overlap = sorted(set(humans) & set(blocked))
    if sha in used:
        return "previously_inspected_or_started", overlap
    if sha in reserved:
        return "previously_reserved", overlap
    if overlap:
        return "participant_overlap", overlap
    if not targets:
        return "no_unique_source_label", []
    return "metadata_eligible_not_reserved", []


def identity_list(row, field):
    value = row.get(field, [])
    return value if isinstance(value, list) else []


def history(root):
    used = defaultdict(list)
    reserved = defaultdict(list)
    cached = defaultdict(set)
    blocked = set()
    receipts = {}
    attempted_paths = set()
    model_paths = [
        root / "outputs/xguardian/offline-v06/frozen/model.json",
        root / "outputs/xguardian/tracking-baseline-v2/frozen/model.json",
    ]
    paths = set((root / "data").rglob("*.json"))
    paths.update((root / "outputs").rglob("*inventory*.json"))
    paths.update((root / "outputs").rglob("*manifest*.json"))
    paths.update(model_paths)
    paths.update((root / "outputs").rglob("*.reservation.json"))
    paths.update((root / "outputs").rglob("reservation.json"))
    for path in sorted(paths):
        value = json.loads(path.read_text(encoding="utf-8"))
        receipts[str(path)] = digest(path)
        is_model = path in model_paths
        is_reservation = path.name.endswith(".reservation.json") or path.name in (
            "reservation.json",
            "registration.json",
        )
        for row in records(value):
            for field in ("excluded_participants", "excluded_account_participants"):
                blocked.update(s for s in identity_list(row, field) if account_id(s))
            sha = row.get("demo_sha256")
            people = set(identity_list(row, "participants")) | set(
                identity_list(row, "account_participants")
            )
            if isinstance(sha, str) and len(sha) == 64:
                cached[sha].update(s for s in people if account_id(s))
                if is_model or is_reservation:
                    reserved[sha].append(str(path))
                    blocked.update(s for s in people if account_id(s))
    for model in model_paths:
        if digest(model) != model.with_suffix(".sha256").read_text().strip():
            raise ValueError("Research model checksum differs: " + str(model))
        bundle = json.loads(model.read_text())
        for case in bundle.get("training", bundle.get("development", [])):
            used[case["demo_sha256"]].append(str(model))
    # Read source identity fields only; no feature or prediction values influence admission.
    for path in sorted(
        set((root / "outputs").rglob("report.json"))
        | set((root / "outputs").rglob("start.json"))
    ):
        value = json.loads(path.read_text(encoding="utf-8"))
        sha = (
            value.get("source_sha256")
            if value.get("source")
            else value.get("demo_sha256")
        )
        if isinstance(sha, str) and len(sha) == 64:
            used[sha].append(str(path))
            receipts[str(path)] = digest(path)
    for path in (root / "outputs/local-ui").rglob("workspace.json"):
        value = json.loads(path.read_text())
        receipts[str(path)] = digest(path)
        for job in value.get("jobs", {}).values():
            if job.get("kind") == "analysis":
                replay = value.get("replays", {}).get(job.get("replay_id"), {})
                if replay.get("path"):
                    attempted_paths.add(str(Path(replay["path"]).resolve()))
    return used, reserved, cached, blocked, receipts, attempted_paths


def audit(root, output, cached_prefix=None, extraction_gib=4):
    root, output = Path(root).resolve(), Path(output).resolve()
    output.mkdir(parents=True, exist_ok=False)
    used, reserved, cached, blocked, receipts, attempted = history(root)
    plan = json.loads(
        (root / "data/external/xguardian/expansion-candidates-v3/plan.json").read_text()
    )
    for path, sha in plan["label_sources"].items():
        if digest(path) != sha:
            raise ValueError("Source label table changed: " + path)
    labels = metadata_labels(list(plan["label_sources"]))
    files = sorted((root / "data").rglob("*.dem"))
    by_hash = defaultdict(list)
    for i, path in enumerate(files, 1):
        sha = digest(path)
        by_hash[sha].append(path)
        if str(path.resolve()) in attempted:
            used[sha].append("local interface attempted/reserved job")
        if i % 25 == 0:
            print(f"Hashed {i}/{len(files)} local replays", flush=True)
    # All participants of previously used/reserved matches are excluded, not just targets.
    missing = []
    for sha in set(used) | set(reserved):
        humans = cached.get(sha, set())
        if not humans and sha in by_hash:
            humans = set(identities(by_hash[sha][0])["account_participants"])
            cached[sha] = humans
        if not humans:
            missing.append(sha)
        blocked.update(humans)
    rows = []
    for sha, paths in sorted(by_hash.items()):
        matches = {
            p.name.split("_", 1)[0] for p in paths if p.name.split("_", 1)[0] in labels
        }
        match = (
            next(iter(matches)) if len(matches) == 1 else paths[0].name.split("_", 1)[0]
        )
        row = {
            "demo_sha256": sha,
            "match_id": match,
            "paths": list(map(str, paths)),
            "size_bytes": paths[0].stat().st_size,
            "source": "extracted",
        }
        try:
            proof = None
            humans = cached.get(sha, set())
            # A surviving candidate always gets fresh controller/snapshot verification.
            if not humans or (
                sha not in used and sha not in reserved and not set(humans) & blocked
            ):
                proof = identities(paths[0])
                humans = set(proof["account_participants"])
            targets = resolve_labels(labels.get(match, []), humans)
            status, overlap = status_for(sha, humans, used, reserved, blocked, targets)
            if status == "metadata_eligible_not_reserved" and missing:
                status = "incomplete_prior_identity_coverage"
            row.update(
                status=status,
                account_participants=sorted(humans),
                overlap=overlap,
                labeled_targets=targets,
                identity_proof=proof,
                prior_use=used.get(sha, []),
                prior_reservations=reserved.get(sha, []),
            )
        except (ValueError, OSError, KeyError) as error:
            row.update(status="metadata_error", error=str(error))
        rows.append(row)
    # ZIP central directories can reveal local recordings not extracted next to them.
    zip_entries = []
    for path in sorted((root / "data").rglob("*.zip")):
        try:
            with ZipFile(path) as z:
                for member in z.infolist():
                    if member.filename.lower().endswith(".dem"):
                        adjacent = path.parent / Path(member.filename).name
                        zip_entries.append(
                            {
                                "zip": str(path),
                                "member": member.filename,
                                "size_bytes": member.file_size,
                                "adjacent_extracted": adjacent.is_file(),
                            }
                        )
        except (ValueError, OSError, BadZipFile) as error:
            zip_entries.append({"zip": str(path), "error": str(error)})
    # Existing archive-order scan receipts are metadata only; they don't certify full raw bytes.
    raw_entries = {}
    for path in sorted((root / "data/external/xguardian").glob("*/acquisition.json")):
        for entry in json.loads(path.read_text()).get("scanned", []):
            if isinstance(entry, dict) and str(entry.get("name", "")).endswith(".zip"):
                raw_entries[entry["name"]] = entry
    local_matches = {r["match_id"] for r in rows}
    raw_leads = []
    for name, entry in sorted(raw_entries.items()):
        match = Path(name).name.split("_", 1)[0]
        if match not in local_matches:
            raw_leads.append(
                dict(
                    entry,
                    match_id=match,
                    source_label_rows=len(labels.get(match, [])),
                    label_counts=dict(
                        Counter(r["isCheater"] for r in labels.get(match, []))
                    ),
                )
            )
    write(output / "cached-archive-leads.json", raw_leads)
    archive_summary = None
    if cached_prefix:
        archive_summary = inspect_cached(
            root,
            Path(cached_prefix),
            output,
            raw_leads,
            labels,
            blocked,
            used,
            reserved,
            rows,
            extraction_gib,
            missing,
        )
    eligible = [r for r in rows if r["status"] == "metadata_eligible_not_reserved"]
    edges = []
    for i, a in enumerate(eligible):
        for b in eligible[i + 1 :]:
            common = set(a["account_participants"]) & set(b["account_participants"])
            if common:
                edges.append(
                    {
                        "first": a["demo_sha256"],
                        "second": b["demo_sha256"],
                        "overlap": sorted(common),
                    }
                )
    summary = {
        "local_file_copies": len(files),
        "unique_extracted_replays": len(by_hash),
        "duplicate_copies": len(files) - len(by_hash),
        "extracted_status_counts": dict(
            Counter(r["status"] for r in rows if r["source"] == "extracted")
        ),
        "cached_status_counts": dict(
            Counter(r["status"] for r in rows if r["source"] == "cached_prefix")
        ),
        "excluded_human_accounts": len(blocked),
        "missing_prior_identity_receipts": len(missing),
        "eligible_matches": len(eligible),
        "eligible_labeled_targets": dict(
            Counter(t["label"] for r in eligible for t in r["labeled_targets"])
        ),
        "eligible_overlap_pairs": len(edges),
        "local_zip_files": len({r["zip"] for r in zip_entries}),
        "zip_demo_entries_without_adjacent_extraction": sum(
            not r.get("adjacent_extracted", True) for r in zip_entries
        ),
        "cached_archive_unextracted_leads": len(raw_leads),
        "cached_archive_labeled_leads": sum(
            bool(r["source_label_rows"]) for r in raw_leads
        ),
    }
    result = {
        "recorded_at_utc": datetime.now(UTC).isoformat(),
        "protocol": "Identity and label metadata only; no new features, scoring, training, reservation or network transfer.",
        "summary": summary,
        "label_sources": plan["label_sources"],
        "prior_receipts": receipts,
        "excluded_account_participants": sorted(blocked),
        "missing_prior_identity_receipts": missing,
        "replays": rows,
        "eligible_overlap_pairs": edges,
        "zip_entries": zip_entries,
        "cached_archive": archive_summary,
        "script_sha256": digest(__file__),
    }
    write(output / "inventory.json", result)
    lines = [
        "# Fresh evaluation metadata audit",
        "",
        result["protocol"],
        "",
        "```json",
        json.dumps(summary, indent=2),
        "```",
        "",
        "| Replay | Source | Status | Human overlap | Explicit labels |",
        "| --- | --- | --- | ---: | --- |",
    ]
    for row in rows:
        lines.append(
            f"| {Path(row['paths'][0]).name} | {row['source']} | {row['status']} | {len(row.get('overlap', []))} | {dict(Counter(t['label'] for t in row.get('labeled_targets', [])))} |"
        )
    lines += [
        "",
        "Eligible means provisional metadata eligibility, not a reserved or evaluated cohort. Cross-match participant overlap must remain grouped or excluded. Labels apply only to uniquely resolved targets; never label teammates by association. Generic cheating labels do not establish active aimbot use. Metadata errors and incomplete prior coverage are not eligible. A partial cached archive is not the complete public dataset.",
    ]
    (output / "report.md").write_text("\n".join(lines) + "\n")
    print(json.dumps(summary, indent=2), flush=True)
    return result


def inspect_cached(
    root,
    prefix,
    output,
    leads,
    labels,
    blocked,
    used,
    reserved,
    rows,
    extraction_gib,
    missing,
):
    """Stream already downloaded bytes and inspect labeled leads, one demo at a time."""
    import zstandard

    wanted = {r["name"]: r for r in leads if r["source_label_rows"]}
    checked = set()
    retained = 0
    limit = int(extraction_gib * 1024**3)
    error = None
    directory = root / "data/external/xguardian" / output.name
    directory.mkdir(exist_ok=False)
    known = {r["demo_sha256"] for r in rows}
    try:
        with (
            prefix.open("rb") as raw,
            zstandard.ZstdDecompressor(max_window_size=1073741824).stream_reader(
                raw
            ) as stream,
            tarfile.open(fileobj=stream, mode="r|") as archive,
        ):
            for member in archive:
                if member.name not in wanted:
                    continue
                if not member.isfile() or member.size > 2 * 1024**3:
                    raise ValueError("Unsupported archive entry")
                lead = wanted[member.name]
                checked.add(member.name)
                row = {
                    "source": "cached_prefix",
                    "match_id": lead["match_id"],
                    "archive_member": member.name,
                    "paths": [
                        str(directory / Path(member.name).with_suffix(".dem").name)
                    ],
                }
                try:
                    with tempfile.TemporaryDirectory(dir=output) as temporary:
                        zpath = Path(temporary) / "entry.zip"
                        with (
                            archive.extractfile(member) as source,
                            zpath.open("wb") as target,
                        ):
                            shutil.copyfileobj(source, target, 8 * 1024**2)
                        with ZipFile(zpath) as z:
                            demos = [
                                m
                                for m in z.infolist()
                                if m.filename.lower().endswith(".dem")
                            ]
                            if len(demos) != 1 or demos[0].file_size > 2 * 1024**3:
                                raise ValueError("Expected one bounded demo in ZIP")
                            path = Path(temporary) / "replay.dem"
                            with z.open(demos[0]) as source, path.open("wb") as target:
                                shutil.copyfileobj(source, target, 8 * 1024**2)
                        sha = digest(path)
                        proof = identities(path)
                        humans = proof["account_participants"]
                        targets = resolve_labels(
                            labels.get(lead["match_id"], []), humans
                        )
                        status, overlap = status_for(
                            sha, humans, used, reserved, blocked, targets
                        )
                        if sha in known:
                            status = "duplicate_cached_replay"
                        if status == "metadata_eligible_not_reserved" and missing:
                            status = "incomplete_prior_identity_coverage"
                        row.update(
                            demo_sha256=sha,
                            identity_proof=proof,
                            account_participants=humans,
                            labeled_targets=targets,
                            overlap=overlap,
                            status=status,
                            size_bytes=path.stat().st_size,
                        )
                        if status == "metadata_eligible_not_reserved":
                            if retained + path.stat().st_size > limit:
                                raise ValueError("Local retained-demo budget reached")
                            shutil.copy2(path, row["paths"][0])
                            retained += path.stat().st_size
                        known.add(sha)
                except (
                    ValueError,
                    OSError,
                    BadZipFile,
                    RuntimeError,
                    zstandard.ZstdError,
                    KeyError,
                    tarfile.ReadError,
                    EOFError,
                ) as exc:
                    row.update(status="metadata_error", error=str(exc))
                rows.append(row)
                write(output / "cached-progress.json", rows)
                print(
                    f"Cached metadata {len(checked)}/{len(wanted)}: {row['match_id']}: {row['status']}",
                    flush=True,
                )
                if len(checked) == len(wanted):
                    break
    except (
        OSError,
        ValueError,
        tarfile.ReadError,
        EOFError,
        zstandard.ZstdError,
    ) as exc:
        error = f"{type(exc).__name__}: {exc}"
    return {
        "prefix": str(prefix),
        "prefix_bytes": prefix.stat().st_size,
        "labeled_leads": len(wanted),
        "checked": len(checked),
        "unreached": sorted(set(wanted) - checked),
        "retained_demo_bytes": retained,
        "error": error,
        "note": "Existing bounded prefix only; no remote requests or full-archive checksum claim. Unreached/partial entries are not eligible.",
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", type=Path, default=Path("."))
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--cached-prefix", type=Path)
    p.add_argument("--extraction-gib", type=float, default=4)
    a = p.parse_args()
    audit(a.root, a.output, a.cached_prefix, a.extraction_gib)
