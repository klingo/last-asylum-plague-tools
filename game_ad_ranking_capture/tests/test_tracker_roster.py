"""The tracker's rosters: matching an OCR name to the game's exact one, reading the rosters, using them in the table."""

from datetime import date, datetime, timezone

import numpy as np
import pytest

import aggregate
import capture
import config as C
import corrections
import namematch
import roster as R
import store
import tracker_roster as T
import weeks
from namematch import Names, NameBook
from scan import Review
from test_screens_capture import FakeClockDevice, FakeNavigator, FakeScanner
from test_weeks_store_aggregate import stored_week, utc

GAME_NAMES = ["Sаurоn", "꧁Kittycats꧂", "JinxㅤPowder", "ÇİRKİNKRAL", "SwarmOfInfectedMice", "Bella1401", "Александр"]
# (the game's names: Cyrillic а and о, decoration, a Hangul filler, a dotted İ)


@pytest.mark.parametrize(
    "scanned, game",
    [
        ("Sauron", "Sаurоn"),
        ("Kittycats", "꧁Kittycats꧂"),
        ("Jinx Powder", "JinxㅤPowder"),
        ("ÇiRKiNKRAL", "ÇİRKİNKRAL"),
        ("SwarmOflInfectedMice", "SwarmOfInfectedMice"),  # I read as l
        ("Bel1a1401", "Bella1401"),  # a letter wrong, nothing else is near
        ("bella1401", "Bella1401"),
        ("Алекс", None),  # only the start of the Cyrillic name
        ("Bob", None),
        ("■□■", None),
        ("?", None),
    ],
)
def test_a_name_is_snapped_to_the_one_the_game_has_or_left_alone(scanned, game):
    assert NameBook({"SoIM": GAME_NAMES}).find(scanned, "SoIM") == game
    assert NameBook({"SoIM": GAME_NAMES}).snap(scanned, "SoIM") == (game or scanned)


def test_two_possible_names_or_another_alliance_snap_nothing():
    assert Names(["Anne"]).snap("Annl") is None  # a short key is never matched loosely
    assert Names(["Marcello", "Marcelo"]).snap("Marcelxo") is None  # two names are as close: no guess
    assert Names(["Mara-Lena", "Maralena"]).snap("mara lena") is None  # two names with the same key
    book = NameBook({"SoIM": ["Sаurоn"]})
    assert book.snap("Sauron", "3DD") == "Sauron"  # the other alliance has no roster
    assert book.snap("Sauron", "SolM") == "Sаurоn"  # a look-alike spelling of the tag is the tag
    assert book.snap("Sauron", "") == "Sauron"


def test_fold_ignores_what_the_ocr_cannot_see():
    assert namematch.fold("꧁Sаurоn꧂ ") == namematch.fold("sauron") == "sauron"
    assert namematch.fold("■□■") == ""


def server_board():
    return {
        "boards": [
            {"alliance": False, "rows": [{"id": 5, "name": "Player", "abbr": "3DD"}]},
            {"alliance": True, "rows": [{"id": 16801749, "name": "Dangerous Doctors", "abbr": "3DD"}]},
            {"alliance": True, "rows": [{"id": 16801749, "name": "Dangerous Doctors", "abbr": "3DD"}]},
        ]
    }


def alliance_answer(identifier, tag, name, server, *names):
    return {
        "union_id": identifier,
        "abbr": tag,
        "name": name,
        "sid": server,
        "members": [{"nick_name": n} for n in names],
    }


class FakeTracker:
    """The tracker's two routes; `calls` is what was asked."""

    def __init__(self):
        self.calls = []
        self.events = [  # 2026-12-09 00:09 UTC is still the game day of Dec 8
            {"t": 1796774940, "kind": "leave", "nick_name": "Noggi", "nick_then": "Noggi"},
            {"t": 1796680000, "kind": "join", "nick_name": "RUS26", "nick_then": "Rus26old"},
            {"t": 1796680001, "kind": "other", "nick_name": "X", "nick_then": "X"},
        ]
        self.members = {
            16805095: alliance_answer(16805095, "SoIM", "Mice", 127, "Sаurоn", "Bella1401"),
            16801749: alliance_answer(16801749, "3DD", "Dangerous Doctors", 115, "Луффи", "Crazy~Lady"),
        }

    def __call__(self, url):
        self.calls.append(url)
        if url.endswith("/servers/catalog/115/ranks"):
            return server_board()
        if url.endswith("/servers/catalog/127/ranks"):
            return {"boards": [{"alliance": True, "rows": [{"id": 16805095, "name": "Mice", "abbr": "SoIM"}]}]}
        if url.endswith("/events?limit=100"):
            return {"events": self.events, "more": False}
        if "/alliances/" in url:
            return self.members[int(url.rsplit("/", 1)[1])]
        raise AssertionError(url)


def week_with_opponent():
    week = stored_week(mon=[(1, "Sauron", 900), (2, "Luffi", 800)])
    week["meta"].update(my_tag="SolM", my_server=127, opponent_server=115)  # the OCR's spelling of the own tag
    week["days"]["mon"]["rows"][1].update(alliance="Dangerous Doctors", tag="3DD")
    return week


def test_both_rosters_are_read_once_and_a_second_run_asks_nothing(tmp_path):
    tracker, said = FakeTracker(), []
    week = week_with_opponent()
    assert T.refresh("2026-W47", week, said.append, directory=tmp_path, get=tracker) is True
    data = T.load_week("2026-W47", tmp_path)
    assert [(a["tag"], a["server"], a["id"], a["members"]) for a in data["alliances"]] == [
        ("3DD", 115, 16801749, ["Crazy~Lady", "Луффи"]),
        ("SoIM", 127, 16805095, ["Bella1401", "Sаurоn"]),
    ]
    asked = len(tracker.calls)
    assert asked == 5  # a board and a roster for each, and the own alliance's joins and leaves
    assert T.refresh("2026-W47", week, said.append, directory=tmp_path, get=tracker) is True
    assert len(tracker.calls) == asked  # nothing asked: the week has both
    assert T.refresh("2026-W47", week, said.append, force=True, directory=tmp_path, get=tracker) is True
    assert len(tracker.calls) == asked + 3  # forced: the ids are known from the file, only the rosters and the events again
    assert any("Dangerous Doctors [3DD] #115, 2 names" in line for line in said)


def test_a_player_who_left_during_the_week_stays_in_the_weeks_names(tmp_path):
    tracker = FakeTracker()
    week = week_with_opponent()
    T.refresh("2026-W47", week, lambda _: None, directory=tmp_path, get=tracker)
    tracker.members[16805095] = alliance_answer(16805095, "SoIM", "Mice", 127, "Bella1401", "Newbie")
    T.refresh("2026-W47", week, lambda _: None, force=True, directory=tmp_path, get=tracker)
    own = next(a for a in T.load_week("2026-W47", tmp_path)["alliances"] if a["tag"] == "SoIM")
    assert own["members"] == ["Bella1401", "Newbie", "Sаurоn"]


def test_the_opponent_can_be_given_by_hand_and_an_earlier_weeks_id_is_reused(tmp_path):
    tracker, said = FakeTracker(), []
    week = stored_week(mon=[(1, "Sauron", 900)])  # no opponent in the rows, no opponent server
    week["meta"].update(my_tag="SoIM", my_server=127)
    assert T.refresh("2026-W47", week, said.append, opponent="115:3DD", directory=tmp_path, get=tracker)
    assert any("/alliances/16801749" in url for url in tracker.calls)
    tracker.calls.clear()
    assert T.refresh("2026-W48", week, said.append, opponent="115:3DD", directory=tmp_path, get=tracker)
    assert not any("/ranks" in url for url in tracker.calls)  # both ids are known from the week before
    assert T.refresh("2026-W49", week, said.append, opponent="16801749", directory=tmp_path, get=tracker)
    assert [a["tag"] for a in T.load_week("2026-W49", tmp_path)["alliances"]] == ["3DD", "SoIM"]
    with pytest.raises(ValueError, match="not SERVER:TAG"):
        T.parse_opponent("3DD")


def test_what_cannot_be_read_costs_a_message_and_keeps_the_scan_going(tmp_path):
    said = []
    week = week_with_opponent()

    def offline(url):
        raise OSError("no network")

    assert T.refresh("2026-W47", week, said.append, directory=tmp_path, get=offline) is False
    assert any("not read: no network" in line for line in said) and not (tmp_path / "2026-W47.json").exists()
    unknown = FakeTracker()
    week["meta"]["opponent_server"] = 127  # an alliance that is not on that server's board
    said.clear()
    assert T.refresh("2026-W47", week, said.append, directory=tmp_path, get=unknown) is False
    assert any("3DD on #127 is not on the server's board" in line for line in said)
    assert [a["tag"] for a in T.load_week("2026-W47", tmp_path)["alliances"]] == ["SoIM"]  # the own roster is kept
    nothing = stored_week(mon=[(1, "Sauron", 900)])
    said.clear()
    assert T.refresh("2026-W47", nothing, said.append, directory=tmp_path / "x", get=unknown) is False
    assert any("not known yet" in line for line in said)


def test_the_members_scan_reads_this_weeks_rosters_and_a_new_week_only_the_own_alliance(tmp_path):
    tracker, said = FakeTracker(), []
    data = tmp_path / "data"
    store.save(week_with_opponent(), data)
    both = T.refresh_now(said.append, True, None, tmp_path / "t", data, tracker, utc(2026, 11, 18, 12))  # in W47
    assert both and [a["tag"] for a in T.load_week("2026-W47", tmp_path / "t")["alliances"]] == ["3DD", "SoIM"]
    mine = T.refresh_now(said.append, True, None, tmp_path / "t", data, tracker, utc(2026, 11, 24, 12))  # W48 has no file
    assert mine and [a["tag"] for a in T.load_week("2026-W48", tmp_path / "t")["alliances"]] == ["SoIM"]
    assert not T.refresh_now(said.append, True, None, tmp_path / "t", tmp_path / "empty", tracker)
    assert any("no week file yet" in line for line in said)


def test_the_table_shows_the_games_names_and_one_player_whose_spelling_changed_stays_one(tmp_path):
    names = NameBook({"SoIM": ["Sаurоn", "Bella1401"]})
    fixes = corrections.Corrections(names=names)
    week = stored_week(mon=[(1, "Sauron", 900), (2, "Bel1a1401", 800)], tue=[(1, "Sаurоn", 700)])
    week["meta"]["my_tag"] = "SoIM"
    members = R.Roster()
    members.add(date(2026, 11, 16), utc(2026, 11, 16, 12), [{"name": "Bella1401", "rank": "R4"}, {"name": "Sauron", "rank": "R3"}], 2)
    table = aggregate.week_table(week, fixes, members, utc(2026, 11, 20))
    by_name = {p["name"]: p for p in table["players"]}
    assert sorted(by_name) == ["Bella1401", "Sаurоn"]
    assert by_name["Sаurоn"]["points"] == {"mon": 900, "tue": 700} and by_name["Sаurоn"]["alliance_rank"] == "R3"
    assert by_name["Bella1401"]["points"] == {"mon": 800, "tue": 0} and by_name["Bella1401"]["filled"] == ["tue"]


def test_a_manual_correction_still_comes_first_and_the_tracker_has_the_last_word(tmp_path):
    fixes = corrections.Corrections({"SolM": "Sauron"}, names=NameBook({"SoIM": ["Sаurоn"]}))
    row = {"rank": 3, "name": "SolM", "alliance": "Mice", "tag": "SoIM", "points": 1}
    assert fixes.row(row, "2026-W47", "mon")["name"] == "Sаurоn"
    assert fixes.row({**row, "name": "?"}, "2026-W47", "mon")["name"] == "?"


def test_the_rosters_of_every_week_are_loaded_and_corrections_load_applies_them(tmp_path):
    T.save_week({"week": "2026-W47", "alliances": [{"tag": "SoIM", "name": "Mice", "server": 127, "id": 1, "fetched_at": "x", "members": ["Bella1401"]}]}, tmp_path)
    T.save_week({"week": "2026-W48", "alliances": [{"tag": "SoIM", "name": "Mice", "server": 127, "id": 1, "fetched_at": "x", "members": ["Sаurоn"]}]}, tmp_path)
    fixes = corrections.load(tmp_path / "none.json", tmp_path)
    assert fixes.person("Bel1a1401", "SoIM") == "Bella1401" and fixes.person("Sauron", "SoIM") == "Sаurоn"
    assert T.load_book(tmp_path / "missing").snap("Sauron", "SoIM") == "Sauron"
    lines = (tmp_path / "2026-W47.json").read_text(encoding="utf-8").splitlines()
    assert '        "Bella1401"' in lines  # a name per line


def test_a_card_the_roster_settles_is_not_in_the_review():
    crop = np.zeros((4, 4, 3), np.uint8)
    review = [Review(5, "Sauron", "Mice", ["low confidence 0.71"], crop), Review(6, "Zed", "Mice", ["low confidence 0.7"], crop)]
    rows = [
        {"rank": 5, "name": "Sauron", "alliance": "Mice", "tag": "SoIM", "points": 1},
        {"rank": 6, "name": "Zed", "alliance": "Mice", "tag": "SoIM", "points": 1},
    ]
    fixes = corrections.Corrections(names=NameBook({"SoIM": ["Sаurоn"]}))
    lines = capture.review_lines(review, "2026-W47", "mon", fixes, rows)
    assert len(lines) == 1 and lines[0].startswith('rank 6: "Zed"')
    assert len(capture.review_lines(review, "2026-W47", "mon", corrections.Corrections(), rows)) == 2


# -- the corrections are written into the data files, not only applied when the table is built
def own_roster(directory, *names):
    T.save_week(
        {"week": "2026-W47", "alliances": [{"tag": "SoIM", "name": "Mice", "server": 127, "id": 1, "fetched_at": "x", "members": list(names)}]},
        directory,
    )


def test_a_week_file_is_corrected_in_place_once_and_stays_as_it_is(tmp_path):
    fixes = corrections.Corrections({"SolM": "SoIM", "2026-W47/mon/2": "Kitty"}, names=NameBook({"SoIM": ["Sаurоn", "Kitty"]}))
    week = stored_week(mon=[(1, "Sauron", 900), (2, "?", 800)])
    week["meta"].update(my_name="Sauron", my_alliance="Mice", my_tag="SolM")
    changed = corrections.apply_week(week, fixes)
    assert [r["name"] for r in week["days"]["mon"]["rows"]] == ["Sаurоn", "Kitty"]
    assert week["meta"] == {"my_name": "Sаurоn", "my_alliance": "Mice", "my_tag": "SoIM"}
    assert changed == 4 and corrections.apply_week(week, fixes) == 0  # two names, a tag and my_name; then nothing


def test_the_member_list_is_corrected_and_ordered_like_a_scan():
    fixes = corrections.Corrections(names=NameBook({"SoIM": ["Sаurоn", "Bella1401"]}))
    members = [{"name": "Bel1a1401", "rank": "R4"}, {"name": "Sauron", "rank": "R4"}, {"name": "Zed", "rank": "R5"}]
    assert R.corrected(members, fixes, "SoIM") == [
        {"name": "Zed", "rank": "R5"},
        {"name": "Bella1401", "rank": "R4"},
        {"name": "Sаurоn", "rank": "R4"},
    ]
    roster = R.Roster()
    roster.add(date(2026, 11, 16), utc(2026, 11, 16, 12), members, 3)
    assert R.apply(roster, fixes, "SoIM") == 2 and R.apply(roster, fixes, "SoIM") == 0


def test_apply_files_corrects_every_week_and_member_list_and_a_second_run_changes_nothing(tmp_path, monkeypatch):
    own_roster(tmp_path / "tracker", "Sаurоn")
    monkeypatch.setattr(C, "TRACKER_DIR", tmp_path / "tracker")
    week = stored_week(mon=[(1, "Sauron", 900)])
    week["meta"]["my_tag"] = "SoIM"
    store.save(week, tmp_path / "data")
    roster = R.Roster()
    roster.add(date(2026, 11, 16), utc(2026, 11, 16, 12), [{"name": "Sauron", "rank": "R4"}], 1)
    R.save(roster, tmp_path / "members")
    said = []
    assert capture.apply_files(said.append, tmp_path / "data", tmp_path / "members") == 2
    assert store.load("2026-W47", tmp_path / "data")["days"]["mon"]["rows"][0]["name"] == "Sаurоn"
    assert R.load(tmp_path / "members").snapshots[0]["members"] == [{"name": "Sаurоn", "rank": "R4"}]
    assert capture.apply_files(said.append, tmp_path / "data", tmp_path / "members") == 0
    assert said[-1].startswith("Nothing to correct")


def test_a_capture_writes_the_corrected_names_into_the_week_file(tmp_path, monkeypatch):
    monkeypatch.setattr(capture, "Navigator", FakeNavigator)
    monkeypatch.setattr(capture, "Scanner", FakeScanner)
    FakeScanner.scans, FakeScanner.complete = [], True
    own_roster(tmp_path / "tracker", "Kl1ngо")  # the game's name: a digit and a Cyrillic о
    monkeypatch.setattr(C, "TRACKER_DIR", tmp_path / "tracker")
    monkeypatch.setattr(weeks, "now_utc", lambda: datetime(2026, 11, 18, 5, tzinfo=timezone.utc))
    capture.run_capture(
        FakeClockDevice(), days=("mon",), progress=lambda t: None, directory=tmp_path / "data",
        review_directory=tmp_path / "review", primary=object(), secondary=object(),
    )
    written = store.load("2026-W47", tmp_path / "data")
    assert written["days"]["mon"]["rows"][0]["name"] == "Kl1ngо"  # the scanner read "Klingo"
    assert written["meta"]["my_name"] == "Kl1ngо"


# -- a name the roster does not have is flagged
def test_a_name_the_roster_lacks_is_flagged_with_what_it_may_be_unless_it_is_known():
    book = NameBook({"3DD": ["Марри72", "Екатерина1976", "-•Анна•-", "Crazy∼Lady"]})
    assert book.is_unknown("72", "3DD") and book.suggest("72", "3DD") == ["Марри72"]  # the OCR dropped the letters
    assert book.suggest("1976", "3DD") == ["Екатерина1976"] and book.suggest("Zed", "3DD") == []
    assert not book.is_unknown("Марри72", "3DD") and not book.is_unknown("?", "3DD")
    assert not book.is_unknown("72", "KTA")  # an alliance without a roster is not checked
    fixes = corrections.Corrections(names=book, known={store.spelling_key("Leaver")})
    assert fixes.unlisted("72", "3DD") and not fixes.unlisted("leaver", "3DD") and not fixes.unlisted("Марри72", "3DD")
    assert not fixes.names.snap("72", "3DD") == "Марри72"  # flagged, never guessed


def test_a_player_another_card_of_the_day_has_is_not_suggested(tmp_path):
    own_roster(tmp_path / "tracker", "Aliskaa", "Maaike", "Bella1401")
    week = stored_week(mon=[(1, "Aliskaa", 900), (2, "Aa", 800), (3, "Bella1401", 700)], tue=[(1, "Aa", 900), (2, "Bella1401", 800)])
    week["meta"]["my_tag"] = "SoIM"
    path = tmp_path / "corrections.json"
    path.write_text("{}", encoding="utf-8")
    fixes = corrections.load(path, tmp_path / "tracker")
    mon = capture.roster_lines("2026-W47", "mon", week["days"]["mon"]["rows"], fixes)
    assert 'maybe "Maaike"' in mon[2] and "Aliskaa" not in mon[2]  # Aliskaa is rank 1 that day
    tue = capture.roster_lines("2026-W47", "tue", week["days"]["tue"]["rows"], fixes)
    assert 'maybe "Maaike", "Aliskaa"' in tue[1]  # nobody has Aliskaa on Tuesday
    store.save(week, tmp_path / "data")
    report = capture.unlisted_report(tmp_path / "data", fixes)
    assert len(report) == 1 and '"Maaike"' in report[0] and '"Aliskaa"' in report[0]  # free on Tuesday: still a candidate overall


def test_the_report_names_every_flagged_card_and_the_known_list_comes_from_the_corrections_file(tmp_path):
    own_roster(tmp_path / "tracker", "Bella1401")
    week = stored_week(mon=[(1, "Bella1401", 900), (2, "72", 800), (3, "Leaver", 700)])
    week["meta"]["my_tag"] = "SoIM"
    path = tmp_path / "corrections.json"
    path.write_text('{"known": ["Leaver"]}', encoding="utf-8")
    fixes = corrections.load(path, tmp_path / "tracker")
    lines = capture.roster_lines("2026-W47", "mon", week["days"]["mon"]["rows"], fixes)
    assert list(lines) == [2] and 'rank 2: "72" (SoIM): not in the tracker\'s roster' in lines[2] and '2026-W47/mon/2' in lines[2]
    store.save(week, tmp_path / "data")
    assert capture.unlisted_report(tmp_path / "data", fixes) == ['SoIM "72": 1 cards (2026-W47 mon)']
    assert corrections.unlisted_cards(week, corrections.Corrections()) == {}  # no roster, nothing flagged


# -- a name the OCR cut short is completed from the roster
def cards(*names, tag="3DD"):
    return [{"rank": n, "name": name, "alliance": "Doctors", "tag": tag, "points": 10} for n, name in enumerate(names, 1)]


def completed(book, *names, known=frozenset()):
    return [row["name"] for row in book.complete(cards(*names), known)]


def test_a_name_with_letters_the_ocr_cannot_read_is_completed_when_only_one_player_can_be_meant():
    book = NameBook({"3DD": ["Марри72", "Екатерина1976", "Alen2016", "Annabelle", "Ann72Ж"]})
    assert completed(book, "1976", "Alen2016") == ["Екатерина1976", "Alen2016"]
    assert completed(book, "Anna") == ["Anna"]  # Latin letters are read well: a name that is only the start of one is not it
    assert completed(book, "72") == ["72"]  # two roster names with letters the OCR cannot read have a 72: no guess
    assert completed(book, "Zed", "-", "?") == ["Zed", "-", "?"]


def test_a_player_is_only_in_a_days_list_once_so_a_completed_name_is_never_one_already_there():
    book = NameBook({"3DD": ["Марри72"], "SoIM": ["Марри72"]})
    assert completed(book, "Марри72", "72") == ["Марри72", "72"]  # she is already on the list: 72 is somebody else
    assert completed(book, "72", "72") == ["72", "72"]  # two cards want her: neither gets her
    assert completed(book, "72", known={store.spelling_key("72")}) == ["72"]  # accepted as it is
    other = cards("72", tag="KTA")
    assert [r["name"] for r in book.complete(other)] == ["72"]  # another alliance has no roster


def test_the_table_the_files_and_the_flags_all_see_the_completed_name(tmp_path):
    own_roster(tmp_path / "tracker", "Марри72", "Bella1401")
    fixes = corrections.load(tmp_path / "none.json", tmp_path / "tracker")
    week = stored_week(mon=[(1, "Bella1401", 900), (2, "72", 800)])
    week["meta"]["my_tag"] = "SoIM"
    assert [p["name"] for p in aggregate.week_table(week, fixes, R.Roster(), utc(2026, 11, 20))["players"]] == ["Bella1401", "Марри72"]
    assert capture.roster_lines("2026-W47", "mon", week["days"]["mon"]["rows"], fixes) == {}  # nothing to flag
    assert corrections.apply_week(week, fixes) == 1 and week["days"]["mon"]["rows"][1]["name"] == "Марри72"
    assert corrections.apply_week(week, fixes) == 0


def test_a_scrambled_name_and_a_name_of_symbols_are_completed_only_when_one_free_player_fits():
    book = NameBook({"3DD": ["Лyффи", "-•Анна•-", "АлтайскийДоктор", "Tom"]})
    # the OCR read the letters of Лyффи in another order and one of them wrong; the symbols of -•Анна•- are all it kept
    assert completed(book, "иффЛц", "-•-") == ["Лyффи", "-•Анна•-"]
    assert completed(book, "иффЛц", "Лyффи") == ["иффЛц", "Лyффи"]  # she is on the list already: this is somebody else
    assert completed(book, "иффЛя") == ["Лyффи"] and completed(book, "иffЛц") == ["иffЛц"]  # too few letters in common
    assert completed(book, "-•-", "Tom") == ["-•Анна•-", "Tom"] and completed(book, "-") == ["-"]  # one symbol says nothing
    twins = NameBook({"3DD": ["Лyффи", "Лиффy"]})  # both have 4 of the 5 letters
    assert completed(twins, "иффЛц") == ["иффЛц"]  # two players fit about as well: no guess
    assert completed(NameBook({"3DD": ["Bob-•Анна•-", "-•Кира•-"]}), "-•-") == ["-•-"]  # several fit the symbols
    assert completed(NameBook({"3DD": ["Annabelle"]}), "Anabele") == ["Anabele"]  # Latin names are the OCR's strength


# -- players who joined or left: no zero for the days they were not (fully) members
def test_the_tracker_says_who_joined_and_left_and_the_files_keep_it_for_every_week(tmp_path):
    week = week_with_opponent()
    T.refresh("2026-W47", week, lambda _: None, directory=tmp_path, get=FakeTracker())
    own = next(a for a in T.load_week("2026-W47", tmp_path)["alliances"] if a["tag"] == "SoIM")
    assert own["events"] == [  # the name as it was then, the other kinds left out, oldest first
        {"at": "2026-12-07T21:46:40Z", "kind": "join", "name": "Rus26old"},
        {"at": "2026-12-09T00:09:00Z", "kind": "leave", "name": "Noggi"},
    ]
    assert "events" not in next(a for a in T.load_week("2026-W47", tmp_path)["alliances"] if a["tag"] == "3DD")
    moves = T.load_moves(tmp_path)["soim"]
    assert moves[namematch.fold("Noggi")] == [(date(2026, 12, 8), "leave")]  # 00:09 UTC is still Tuesday's game day
    assert T.load_moves(tmp_path / "none") == {}


def test_a_week_file_from_before_the_events_gets_them_on_the_next_read(tmp_path):
    week, tracker = week_with_opponent(), FakeTracker()
    T.refresh("2026-W47", week, lambda _: None, directory=tmp_path, get=tracker)
    data = T.load_week("2026-W47", tmp_path)
    del next(a for a in data["alliances"] if a["tag"] == "SoIM")["events"]
    T.save_week(data, tmp_path)
    tracker.calls.clear()
    T.refresh("2026-W47", week, lambda _: None, directory=tmp_path, get=tracker)
    assert [url.rsplit("/", 1)[-1] for url in tracker.calls] == ["16805095", "events?limit=100"]  # the own alliance only
    assert "events" in next(a for a in T.load_week("2026-W47", tmp_path)["alliances"] if a["tag"] == "SoIM")


def test_a_member_counts_for_the_days_between_a_join_and_a_leave_and_not_on_those_days_themselves():
    moves = {"soim": {namematch.fold("Noggi"): [(date(2026, 12, 8), "leave")], namematch.fold("Rus"): [(date(2026, 12, 7), "join")],
                      namematch.fold("Back"): [(date(2026, 12, 2), "leave"), (date(2026, 12, 5), "join")]}}
    fixes = corrections.Corrections(moves=moves)

    def counts(name, *days):
        return [fixes.full_member(name, "SolM", date(2026, 12, day)) for day in days]

    assert counts("Noggi", 6, 7, 8, 9) == [True, True, False, False]  # played Monday, left on Tuesday's game day
    assert counts("Rus", 6, 7, 8) == [False, False, True]  # not yet a member, joining on Monday, a member from Tuesday
    assert counts("Back", 1, 2, 3, 5, 6) == [True, False, False, False, True]  # left, came back
    assert counts("Nobody", 7, 8) == [True, True] and fixes.full_member("Noggi", "3DD", date(2026, 12, 9))  # no event: the list decides


def test_a_member_who_left_gets_no_zero_for_the_days_after_and_a_card_is_still_a_card():
    moves = {"soim": {namematch.fold("Noggi"): [(date(2026, 11, 17), "leave")]}}  # a Tuesday
    fixes = corrections.Corrections(moves=moves)
    week = stored_week(mon=[(1, "Noggi", 900), (2, "Ann", 800)], tue=[(1, "Ann", 800)], wed=[(1, "Ann", 800)])
    week["meta"]["my_tag"] = "SoIM"
    members = R.Roster()
    members.add(date(2026, 11, 16), utc(2026, 11, 16, 12), [{"name": "Noggi", "rank": "R4"}, {"name": "Ann", "rank": "R4"}], 2)
    by_name = {p["name"]: p for p in aggregate.week_table(week, fixes, members, utc(2026, 11, 20))["players"]}
    assert by_name["Noggi"]["points"] == {"mon": 900, "tue": None, "wed": None} and by_name["Noggi"]["filled"] == []
    assert by_name["Noggi"]["days"] == 1 and by_name["Noggi"]["average"] == 900  # the gap is left out of the average
    week["days"]["tue"]["rows"].append({"rank": 2, "name": "Noggi", "alliance": "Mice", "tag": "SoIM", "points": 5})
    again = {p["name"]: p for p in aggregate.week_table(week, fixes, members, utc(2026, 11, 20))["players"]}
    assert again["Noggi"]["points"]["tue"] == 5  # a card on the day she left still counts
    plain = {p["name"]: p for p in aggregate.week_table(week, corrections.Corrections(), members, utc(2026, 11, 20))["players"]}
    assert plain["Noggi"]["points"]["wed"] == 0  # without the tracker's events the list decides, as before
