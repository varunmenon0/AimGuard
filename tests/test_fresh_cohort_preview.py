import pytest

from scripts.preview_fresh_cohort import choose


def row(sha, people):
    return {
        "demo_sha256": sha,
        "match_id": sha,
        "account_participants": people,
        "labeled_targets": [{"steamid": people[0], "label": "legitimate"}],
    }


def test_fixed_hash_order_chooses_disjoint_whole_matches_without_scores():
    a = row("a", ["one", "two"])
    b = row("b", ["two", "three"])
    c = row("c", ["four", "five"])
    selected, skipped = choose([c, b, a], {"previous"})
    assert [r["demo_sha256"] for r in selected] == ["a", "c"]
    assert skipped == [{"demo_sha256": "b", "match_id": "b", "overlap": ["two"]}]


def test_contradictory_prior_use_and_duplicate_hash_fail_closed():
    with pytest.raises(ValueError, match="prior-account"):
        choose([row("a", ["prior"])], {"prior"})
    with pytest.raises(ValueError, match="Duplicate"):
        choose([row("a", ["one"]), row("a", ["two"])], set())


def test_missing_or_out_of_roster_label_cannot_enter_preview():
    value = row("a", ["one"])
    value["labeled_targets"] = [{"steamid": "outsider", "label": "legitimate"}]
    with pytest.raises(ValueError, match="roster"):
        choose([value], set())
