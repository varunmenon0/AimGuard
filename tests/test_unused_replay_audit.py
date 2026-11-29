"""Freshness admission must not turn reused matches or ambiguous IDs into cases."""

import io
import tarfile
from pathlib import Path
from zipfile import ZipFile

import pytest
import zstandard

from scripts import audit_unused_replays as audit

ACCOUNT = "76561199000000001"


def label(token=ACCOUNT, value="0"):
    return {
        "steamid": token,
        "isCheater": value,
        "source_label_file": "source.csv",
        "source_label_sha256": "source-hash",
    }


def test_used_reserved_and_overlapping_matches_are_not_fresh():
    assert (
        audit.status_for("hash", [ACCOUNT], {"hash": []}, {}, set(), [label()])[0]
        == "previously_inspected_or_started"
    )
    assert (
        audit.status_for("hash", [ACCOUNT], {}, {"hash": []}, set(), [label()])[0]
        == "previously_reserved"
    )
    assert audit.status_for("hash", [ACCOUNT], {}, {}, {ACCOUNT}, [label()]) == (
        "participant_overlap",
        [ACCOUNT],
    )
    assert (
        audit.status_for("hash", [ACCOUNT], {}, {}, set(), [])[0]
        == "no_unique_source_label"
    )
    assert (
        audit.status_for("hash", [ACCOUNT], {}, {}, set(), [label()])[0]
        == "metadata_eligible_not_reserved"
    )


def test_labels_require_unique_exact_account_and_are_not_assigned_to_teammates():
    other = "76561199500000000"
    result = audit.resolve_labels([label()], [ACCOUNT, other])
    assert [row["steamid"] for row in result] == [ACCOUNT]
    # These two exact IDs collapse to the same float source token.
    assert float(int(ACCOUNT)) == float(int("76561199000000002"))
    assert (
        audit.resolve_labels(
            [label(str(float(int(ACCOUNT))))], [ACCOUNT, "76561199000000002"]
        )
        == []
    )
    assert audit.resolve_labels([label("11")], ["11", ACCOUNT]) == []


def test_conflicting_labels_fail_instead_of_silently_picking_a_class():
    with pytest.raises(ValueError, match="Conflicting"):
        audit.resolve_labels([label(value="0"), label(value="1")], [ACCOUNT])


def test_summary_counts_are_not_treated_as_identity_lists():
    assert (
        audit.identity_list({"excluded_participants": 10}, "excluded_participants")
        == []
    )
    assert audit.identity_list({"participants": [ACCOUNT]}, "participants") == [ACCOUNT]


def cached_fixture(tmp_path, bad=False):
    (tmp_path / "data/external/xguardian").mkdir(parents=True)
    output = tmp_path / "audit"
    output.mkdir()
    member = "archive/match_de_dust2.zip"
    zipped = io.BytesIO()
    if bad:
        zipped.write(b"not a ZIP")
    else:
        with ZipFile(zipped, "w") as archive:
            archive.writestr("../private.dem", b"PBDEMS2\0demo")
    payload = zipped.getvalue()
    tarbytes = io.BytesIO()
    with tarfile.open(fileobj=tarbytes, mode="w") as archive:
        info = tarfile.TarInfo(member)
        info.size = len(payload)
        archive.addfile(info, io.BytesIO(payload))
    prefix = tmp_path / "prefix.zst"
    prefix.write_bytes(zstandard.ZstdCompressor().compress(tarbytes.getvalue()))
    leads = [{"name": member, "match_id": "match", "source_label_rows": 1}]
    return output, prefix, leads


def test_cached_archive_metadata_retains_only_valid_disjoint_demo_and_safe_paths(
    tmp_path, monkeypatch
):
    output, prefix, leads = cached_fixture(tmp_path)
    monkeypatch.setattr(
        audit, "identities", lambda path: {"account_participants": [ACCOUNT]}
    )
    rows = []
    result = audit.inspect_cached(
        tmp_path,
        prefix,
        output,
        leads,
        {"match": [label()]},
        set(),
        {},
        {},
        rows,
        1,
        [],
    )
    assert result["checked"] == 1 and result["error"] is None
    assert rows[0]["status"] == "metadata_eligible_not_reserved"
    retained = Path(rows[0]["paths"][0])
    assert retained.is_file() and retained.is_relative_to(
        tmp_path / "data/external/xguardian/audit"
    )
    assert not (tmp_path / "private.dem").exists()


def test_cached_metadata_error_is_explicit_and_never_retained(tmp_path):
    output, prefix, leads = cached_fixture(tmp_path, bad=True)
    rows = []
    audit.inspect_cached(
        tmp_path,
        prefix,
        output,
        leads,
        {"match": [label()]},
        set(),
        {},
        {},
        rows,
        1,
        [],
    )
    assert rows[0]["status"] == "metadata_error"
    assert not list((tmp_path / "data/external/xguardian/audit").glob("*.dem"))


def test_missing_prior_identity_coverage_prevents_cached_admission(
    tmp_path, monkeypatch
):
    output, prefix, leads = cached_fixture(tmp_path)
    monkeypatch.setattr(
        audit, "identities", lambda path: {"account_participants": [ACCOUNT]}
    )
    rows = []
    audit.inspect_cached(
        tmp_path,
        prefix,
        output,
        leads,
        {"match": [label()]},
        set(),
        {},
        {},
        rows,
        1,
        ["unresolved-used-hash"],
    )
    assert rows[0]["status"] == "incomplete_prior_identity_coverage"
    assert not Path(rows[0]["paths"][0]).exists()
