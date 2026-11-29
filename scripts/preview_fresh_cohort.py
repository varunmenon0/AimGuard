"""Produce a participant-disjoint metadata preview; never reserve or score it."""

import argparse
import hashlib
import json
from collections import Counter
from pathlib import Path


def digest(path):
    value = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(8 * 1024**2), b""):
            value.update(chunk)
    return value.hexdigest()


def choose(rows, blocked):
    """Fixed replay-SHA order, accepting a whole match only if all accounts are disjoint."""
    seen = set()
    selected = []
    skipped = []
    hashes = set()
    for row in sorted(rows, key=lambda r: r["demo_sha256"]):
        sha = row["demo_sha256"]
        humans = set(row["account_participants"])
        if sha in hashes or not humans or humans & set(blocked):
            raise ValueError(
                "Duplicate replay or contradictory prior-account eligibility"
            )
        hashes.add(sha)
        if not row["labeled_targets"] or any(
            t["steamid"] not in humans for t in row["labeled_targets"]
        ):
            raise ValueError("Missing source labels or target outside the roster")
        overlap = sorted(humans & seen)
        if overlap:
            skipped.append(
                {"demo_sha256": sha, "match_id": row["match_id"], "overlap": overlap}
            )
            continue
        selected.append(row)
        seen.update(humans)
    return selected, skipped


def preview(inventory_path, output, root):
    inventory_path, output, root = Path(inventory_path), Path(output), Path(root)
    value = json.loads(inventory_path.read_text())
    if value.get("missing_prior_identity_receipts"):
        raise ValueError("Prior identity coverage is incomplete")
    if value["script_sha256"] != digest(root / "scripts/audit_unused_replays.py"):
        raise ValueError("Audit implementation differs from the recorded receipt")
    for source, expected in value["label_sources"].items():
        if digest(source) != expected:
            raise ValueError("Source label table changed")
    eligible = [
        r for r in value["replays"] if r["status"] == "metadata_eligible_not_reserved"
    ]
    for row in eligible:
        if digest(row["paths"][0]) != row["demo_sha256"]:
            raise ValueError("Candidate replay changed")
    selected, skipped = choose(eligible, value["excluded_account_participants"])
    cases = []
    groups = []
    for i, row in enumerate(selected, 1):
        group = f"FA-G-{i:03d}"
        members = []
        proof = row["identity_proof"]
        for target in row["labeled_targets"]:
            identity = f"FA-{len(cases) + 1:03d}"
            members.append(identity)
            cases.append(
                dict(
                    target,
                    case_id=identity,
                    group_id=group,
                    match_id=row["match_id"],
                    demo=row["paths"][0],
                    demo_sha256=row["demo_sha256"],
                    participants=sorted(
                        set(proof["snapshot"]) | set(proof["controller"])
                    ),
                    account_participants=row["account_participants"],
                    local_non_account_ids=proof["local_non_account_ids"],
                    features_inspected=False,
                )
            )
        groups.append(
            {
                "group_id": group,
                "match_id": row["match_id"],
                "demo_sha256": row["demo_sha256"],
                "case_ids": members,
                "account_participants": row["account_participants"],
            }
        )
    result = {
        "role": "freshness_audit_preview_not_reserved",
        "features_inspected": False,
        "reserved": False,
        "scored": False,
        "selection": "Sort complete replay SHA256 values; greedily retain whole matches with no prior or selected human-account overlap. Include all uniquely resolved explicit labels in each retained match. No score/feature selection.",
        "inventory_sha256": digest(inventory_path),
        "code_sha256": digest(__file__),
        "source_label_sha256": value["label_sources"],
        "cases": cases,
        "groups": groups,
        "skipped_cross_match_overlap": skipped,
        "summary": {
            "labeled_players": len(cases),
            "label_counts": dict(Counter(c["label"] for c in cases)),
            "participant_disjoint_matches": len(groups),
            "human_accounts": len(
                {p for g in groups for p in g["account_participants"]}
            ),
        },
        "note": "Metadata preview only. A new frozen-model-bound, single-use reservation is required before scoring. Labels apply only to targets, not their unlabeled teammates. Current performance figures are unchanged.",
    }
    output.mkdir(parents=True, exist_ok=False)
    (output / "candidates.json").write_text(json.dumps(result, indent=2) + "\n")
    (output / "report.md").write_text(
        "# Unreserved fresh-cohort metadata preview\n\n"
        + result["selection"]
        + "\n\n```json\n"
        + json.dumps(result["summary"], indent=2)
        + "\n```\n\n"
        + result["note"]
        + "\n"
    )
    print(json.dumps(result["summary"], indent=2))
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--root", default=Path("."), type=Path)
    args = parser.parse_args()
    preview(args.inventory, args.output, args.root)
