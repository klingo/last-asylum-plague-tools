from datetime import datetime, timezone

import pytest

import corrections
import roster as roster_file
import tracker_members as TM
import tracker_roster as T

NOW = datetime(2027, 1, 1, 16, 0, tzinfo=timezone.utc)  # game day 2027-01-01
WEEK = {"meta": {"my_tag": "SoIM", "my_server": 127}}


def own(*people):
    """The own alliance as `fetch_roster` reads it from an answer: (name, rank_code) pairs, None for a stub."""
    return {"tag": "SoIM", "ranks": T.ranks_of([{"nick_name": name, "rank_code": code} for name, code in people])}


@pytest.fixture(autouse=True)
def no_corrections(monkeypatch):
    monkeypatch.setattr(corrections, "load", lambda *a, **k: corrections.Corrections())


def run(tmp_path, roster, messages=None):
    return TM.update(WEEK, roster, (messages if messages is not None else []).append, tmp_path / "members", NOW)


def test_members_are_those_with_a_rank_and_get_r_ranks():
    roster = own(("Boss", 105), ("Ann", 104), ("Bob", 101), ("Stub", None), ("Odd", 9))
    assert TM.members_of(roster) == [
        {"name": "Boss", "rank": "R5"},
        {"name": "Ann", "rank": "R4"},
        {"name": "Bob", "rank": "R1"},
    ]


def test_the_first_list_is_stored_with_its_source_and_valid_from_today(tmp_path):
    assert run(tmp_path, own(("Boss", 105), ("Ann", 104)))
    snapshot = roster_file.load(tmp_path / "members").snapshots[0]
    assert snapshot["since"] == "2027-01-01" and snapshot["source"] == "tracker" and snapshot["total"] == 2
    assert [m["name"] for m in snapshot["members"]] == ["Boss", "Ann"]


def test_an_unchanged_list_stores_nothing_and_a_joiner_does(tmp_path):
    base = own(("Boss", 105), ("Ann", 104), ("Bob", 101))
    assert run(tmp_path, base) and not run(tmp_path, base)
    messages = []
    assert run(tmp_path, own(("Boss", 105), ("Ann", 104), ("Bob", 101), ("Raaaww", 101)), messages)
    assert "1 joined (Raaaww)" in messages[0]
    assert len(roster_file.load(tmp_path / "members").snapshots[0]["members"]) == 4  # same day: replaced


def test_a_changed_rank_is_a_change(tmp_path):
    assert run(tmp_path, own(("Boss", 105), ("Ann", 103)))
    assert run(tmp_path, own(("Boss", 105), ("Ann", 104)))


def test_a_list_read_in_the_game_the_same_day_is_not_replaced(tmp_path):
    members = tmp_path / "members"
    roster = roster_file.Roster()
    roster.add(NOW.date(), NOW, [{"name": "Boss", "rank": "R5"}], 1)
    roster_file.save(roster, members)
    assert not run(tmp_path, own(("Boss", 105), ("Ann", 104)))
    assert len(roster_file.load(members).snapshots[0]["members"]) == 1


def test_a_broken_answer_is_not_stored(tmp_path):
    assert run(tmp_path, own(*[(f"P{i}", 101) for i in range(10)]))
    assert not run(tmp_path, own(("P1", 101), ("P2", 101)))  # under half of the last list
    assert not run(tmp_path, own())
    assert len(roster_file.load(tmp_path / "members").snapshots[0]["members"]) == 10


def test_members_from_tracker_makes_the_list_without_a_device(tmp_path, monkeypatch):
    import capture
    import config as C
    import store
    import weeks

    monkeypatch.setattr(C, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(C, "TRACKER_DIR", tmp_path / "data" / "tracker")
    monkeypatch.setattr(C, "ROSTER_DIR", tmp_path / "data" / "members")
    monkeypatch.setattr(weeks, "now_utc", lambda: NOW)
    week = store.new_week("2026-W53", weeks.week_monday(NOW.date()))
    week["meta"].update(my_tag="SoIM", my_server=127)
    store.put_day(week, "mon", weeks.week_monday(NOW.date()), [{"rank": 1, "name": "Boss", "tag": "SoIM", "alliance": "Mice", "points": 5}], NOW, True, True)
    store.save(week, tmp_path / "data")
    answer = {
        "union_id": 1, "abbr": "SoIM", "name": "Mice", "sid": 127,
        "members": [{"nick_name": "Boss", "rank_code": 105}, {"nick_name": "Raaaww", "rank_code": 101}],
    }
    asked = []
    monkeypatch.setattr(T, "http_get", lambda url: asked.append(url) or answer)
    messages = []
    assert capture.members_from_tracker(messages.append)
    assert len(asked) == 1  # the own alliance: the roster's names and the member list from one request
    snapshot = roster_file.load(tmp_path / "data" / "members").snapshots[0]
    assert [(m["name"], m["rank"]) for m in snapshot["members"]] == [("Boss", "R5"), ("Raaaww", "R1")]
