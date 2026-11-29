# Fresh evaluation metadata audit — November 28, 2026

Found **37 explicitly legitimate-labeled players across 20 mutually
participant-disjoint matches**, disjoint from prior inspected/reserved accounts.
This is an **unreserved, unscored metadata preview**. No model evaluation,
training, trajectory extraction or new download occurred.

The extracted recordings supplied no fresh cases. The new opportunity came from
labeled entries in the already-downloaded raw archive prefix that had not been
extracted. This does not mean the whole public dataset has been searched.

## Results

| Stage | Count |
| --- | ---: |
| Extracted replay copies before the audit | 174 |
| Distinct complete-file hashes | 134 |
| Duplicate copies | 40 |
| Previously inspected, started or used distinct matches | 115 |
| Other extracted matches with prior human-account overlap | 19 |
| Previously excluded human accounts | 1,130 |
| Missing prior-match identity coverage | 0 |
| Local ZIP files checked | 171 |
| ZIP demos lacking adjacent extracted copies | 0 |
| Previously unextracted ZIP leads in cached scan records | 192 |
| Cached leads with explicit labels, all checked | 25 |
| Cached labeled matches rejected for prior account overlap | 4 |
| Additional metadata-eligible matches retained locally | 21 |
| Explicit legitimate labels in those 21 matches | 40 |
| Cross-match account-overlap pairs among candidates | 1 |
| Disjoint preview after removing one overlapping match | 20 matches / 37 labeled players |

All 25 labeled cache leads were reached without transfer/decoding errors in the
completed run. The 21 retained demos occupy 2,417,216,871 bytes (about 2.25 GiB),
below the fixed 4 GiB retention budget. There are now 195 extracted replay files.
No additional cheating-labeled cases were found in these cached labeled leads.
Unlabeled entries were not assigned labels or admitted as controls.

## Admission policy

Exclusions cover both research model histories, acquisition reservations,
consumed evaluations, original user recordings, feature-analysis reports,
started runs and interface job records, including whole-match functional tests.
A new target in a previously inspected match does not restore freshness.

Files are deduplicated by complete replay SHA-256. Hash-bound identity metadata
supplements prior exclusions. Every surviving new candidate gets independent
player-snapshot, raw controller-stream, exported-ID and bot-event checks. Small
local bot/server identifiers do not connect human accounts across matches.
Unknown formats and metadata errors fail closed.

Only `steamid`, `match_id` and `isCheater` are read from the three hash-checked
source tables. Rounded source tokens must uniquely resolve to exact account
identities. Labels are never inferred for teammates. Generic cheating labels do
not prove active aim assistance or identify activation intervals.

The preview sorts eligible matches by complete replay SHA-256 and greedily
accepts a whole match only when all accounts are disjoint from accepted matches.
Every uniquely resolved explicit label in an accepted match is included. This
metadata-only rule removes one overlapping match with three labeled targets.

The resulting 20 matches contain 200 human accounts, disjoint from all 1,130
prior excluded accounts. **Only 37 have explicit legitimate labels.** Players
within a match share a group: this is 20 disjoint match groups, not 37 independent
matches or 200 labeled controls. Archive-order convenience sampling limits
population inference.

## Reproduce locally

Use a new output directory; existing artifacts are never overwritten:

```sh
.venv/bin/python -m scripts.audit_unused_replays \
  --output outputs/xguardian/freshness-audit-NEW \
  --cached-prefix data/external/xguardian/raw-part1-acquisition-prefix.zst \
  --extraction-gib 4

.venv/bin/python -m scripts.preview_fresh_cohort \
  outputs/xguardian/freshness-audit-NEW/inventory.json \
  --output outputs/xguardian/freshness-preview-NEW
```

These require the local research environment, histories, annotations and cached
prefix, which are not bundled in Git. Omit `--cached-prefix` for an extracted-only
audit. The raw prefix requires a 1 GiB Zstandard window, matching the existing
acquisition readers. Selected demo entries are fully read with ZIP CRC checks
and hashed; no full raw-archive checksum is claimed for a partial prefix.

Completed artifacts:

- `outputs/xguardian/freshness-audit-2026-11-28-v3/inventory.json` and `report.md`:
  per-match status, source labels, identity evidence and prior-use receipts.
- `outputs/xguardian/freshness-preview-2026-11-28-v1/candidates.json`: the
  deterministic 37-player / 20-match unreserved preview.
- `data/external/xguardian/freshness-audit-2026-11-28-v3/`: 21 retained demos.

Recordings, exact identities, annotation paths and generated audit artifacts
remain local and ignored. Only scripts, tests and aggregate findings are
published. Prior receipt hashes, research and packaged model files, and frozen
source/runtime receipts remain unchanged.

## Evaluation boundary

Before scoring, bind the chosen cohort to a separate frozen-model-bound,
single-use reservation. Preserve match groups and report player false flags,
unresolved outcomes and matches containing any false flag. These new controls
can strengthen the false-positive check; they cannot estimate detection.
Independent cheating-labeled cases are still needed for that.

The published 4/5 detections and 1/50 false flags are unchanged. Metadata
eligibility, extraction and source labels are not detection outcomes.
