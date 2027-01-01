from datetime import datetime, timezone

import pytest

import corrections
import roster as roster_file
import tracker_members as TM
import tracker_roster

NOW = datetime(2027, 1, 1, 16, 0, tzinfo=timezone.utc)  # game day 2027-01-01
WEEK = {"meta": {"my_tag": "SoIM", "my_server": 127}}


def answer(*people):
    return {"members": [{"nick_name": name, "rank_code": code} for name, code in people]}


def asked(data, urls=None):
    def get(url):
        if urls is not None:
            urls.append(url)
        return data

    return get


@pytest.fixture(autouse=True)
def no_corrections(monkeypatch, tmp_path):
    monkeypatch.setattr(corrections, "load", lambda *a, **k: corrections.Corrections())


def run(tmp_path, data, **kwargs):
    return TM.update(
        WEEK, lambda text: None, tmp_path / "members", tmp_path / "tracker", asked(data), NOW, **kwargs
    )


def test_members_are_those_with_a_rank_and_get_r_ranks():
    data = answer(("Boss", 105), ("Ann", 104), ("Bob", 101), ("Stub", None), ("Odd", 9))
    assert TM.members_of(data) == [
        {"name": "Boss", "rank": "R5"},
        {"name": "Ann", "rank": "R4"},
        {"name": "Bob", "rank": "R1"},
    ]


def test_the_first_list_is_stored_with_its_source_and_valid_from_today(tmp_path):
    assert run(tmp_path, answer(("Boss", 105), ("Ann", 104)))
    snapshot = roster_file.load(tmp_path / "members").snapshots[0]
    assert snapshot["since"] == "2027-01-01" and snapshot["source"] == "tracker" and snapshot["total"] == 2
    assert [m["name"] for m in snapshot["members"]] == ["Boss", "Ann"]


def test_an_unchanged_list_stores_nothing_and_a_joiner_does(tmp_path):
    base = answer(("Boss", 105), ("Ann", 104), ("Bob", 101))
    assert run(tmp_path, base) and not run(tmp_path, base)
    messages = []
    later = answer(("Boss", 105), ("Ann", 104), ("Bob", 101), ("Raaaww", 101))
    assert TM.update(WEEK, messages.append, tmp_path / "members", tmp_path / "tracker", asked(later), NOW)
    assert "1 joined (Raaaww)" in messages[0]
    assert len(roster_file.load(tmp_path / "members").snapshots[0]["members"]) == 4  # same day: replaced


def test_a_changed_rank_is_a_change(tmp_path):
    assert run(tmp_path, answer(("Boss", 105), ("Ann", 103)))
    assert run(tmp_path, answer(("Boss", 105), ("Ann", 104)))


def test_a_list_read_in_the_game_the_same_day_is_not_replaced(tmp_path):
    members = tmp_path / "members"
    roster = roster_file.Roster()
    roster.add(NOW.date(), NOW, [{"name": "Boss", "rank": "R5"}], 1)
    roster_file.save(roster, members)
    assert not run(tmp_path, answer(("Boss", 105), ("Ann", 104)))
    assert len(roster_file.load(members).snapshots[0]["members"]) == 1


def test_a_broken_answer_is_not_stored(tmp_path):
    big = answer(*[(f"P{i}", 101) for i in range(10)])
    assert run(tmp_path, big)
    assert not run(tmp_path, answer(("P1", 101), ("P2", 101)))  # under half of the last list
    assert not run(tmp_path, answer())
    assert len(roster_file.load(tmp_path / "members").snapshots[0]["members"]) == 10


def test_a_failed_read_is_a_message_not_an_error(tmp_path):
    def down(url):
        raise OSError("offline")

    messages = []
    assert not TM.update(WEEK, messages.append, tmp_path / "members", tmp_path / "tracker", down, NOW)
    assert "not read" in messages[0]


def test_the_alliance_is_looked_up_by_server_and_tag_without_a_known_id(tmp_path):
    urls = []
    TM.update(WEEK, lambda text: None, tmp_path / "members", tmp_path / "tracker", asked(answer(("A", 105)), urls), NOW)
    assert urls == [f"{tracker_roster.API}/alliances/127/SoIM?fresh=1"]
    assert not TM.update({"meta": {}}, lambda text: None, tmp_path / "members", tmp_path / "tracker", asked({}), NOW)
