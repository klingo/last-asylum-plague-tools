from datetime import date, datetime, timedelta, timezone

import bottom
import config as C
import corrections
import roster as R
import store

FIXES = corrections.Corrections()
READ = datetime(2027, 1, 31, tzinfo=timezone.utc)  # after every game day of the test weeks: all days final
PHASE_5, PHASE_7, PHASE_8, PHASE_9 = C.PHASES[4], C.PHASES[6], C.PHASES[7], C.PHASES[8]


def entry(name, points, alliance="Mice", tag="SoIM"):
    return {"name": name, "alliance": alliance, "tag": tag, "points": points}


def write_week(directory, number, days, final=True):
    """Week `number` of 2026 with `days` = {"mon": [(name, points), ...], ...}; the players belong to Mice unless a third item names the alliance."""
    monday = date(2026, 1, 5) + timedelta(weeks=number - 2)
    week = store.new_week(f"2026-W{number:02d}", monday)
    week["meta"] = {"my_alliance": "Mice", "my_tag": "SoIM"}
    for day, players in days.items():
        rows = [{"rank": rank, **entry(*player)} for rank, player in enumerate(players, 1)]
        store.put_day(week, day, monday, rows, READ if final else monday_noon(monday), final, True)
    store.save(week, directory)


def monday_noon(monday):
    return datetime.combine(monday, datetime.min.time(), timezone.utc) + timedelta(hours=12)


def table(directory, roster=None, now=READ + timedelta(days=1)):
    return bottom.bottom_table(directory, FIXES, roster or R.Roster(), now)


def names(result):
    return [player["name"] for player in result["players"]]


def test_the_order_is_misses_then_days_short_of_the_goal_then_average_then_name(tmp_path):
    write_week(
        tmp_path,
        47,
        {
            "mon": [("Ann", PHASE_5), ("Bob", PHASE_7), ("Cid", PHASE_5), ("Dan", PHASE_7), ("Eve", PHASE_7)],
            "tue": [("Ann", PHASE_5), ("Bob", PHASE_7), ("Cid", PHASE_7), ("Dan", PHASE_9), ("Eve", PHASE_9)],
        },
    )
    result = table(tmp_path)
    # Ann misses twice, Cid once; Bob is short of the goal twice with no miss, Dan and Eve once (Dan's average is lower)
    assert names(result) == ["Ann", "Cid", "Bob", "Dan", "Eve"]
    ann, cid = result["players"][0], result["players"][1]
    assert (ann["below_minimum"], ann["below_target"], ann["days"]) == (2, 2, 2)
    assert (cid["below_minimum"], cid["below_target"]) == (1, 2)
    assert result["days"] == 2 and (result["minimum"], result["target"]) == (7, 9)


def test_whoever_reaches_the_goal_every_day_is_never_listed(tmp_path):
    write_week(tmp_path, 47, {"mon": [("Ann", PHASE_9), ("Bob", PHASE_7)], "tue": [("Ann", PHASE_9 * 2), ("Bob", PHASE_9)]})
    assert names(table(tmp_path)) == ["Bob"]  # Ann is the best of the two and reached the goal both days


def test_only_the_newest_four_weeks_count_and_only_their_final_days(tmp_path):
    write_week(tmp_path, 40, {"mon": [("Ann", 0), ("Bob", PHASE_9)]})  # the oldest of five: out of the window
    for number in (43, 44, 45, 46):
        write_week(tmp_path, number, {"mon": [("Ann", PHASE_9), ("Bob", PHASE_9)]})
    write_week(tmp_path, 47, {"mon": [("Ann", PHASE_9), ("Bob", PHASE_9)], "tue": [("Ann", 0), ("Bob", 0)]}, final=False)
    result = table(tmp_path)
    assert result["weeks"] == ["2026-W44", "2026-W45", "2026-W46", "2026-W47"]
    assert result["players"] == []  # Ann's 0 in week 40 is out of the window, the preliminary zeros do not count
    assert result["days"] == 3  # three finished days: the preliminary ones are not counted


def test_a_member_filled_in_with_zero_points_counts_and_one_not_yet_a_member_does_not(tmp_path):
    write_week(tmp_path, 47, {"mon": [("Ann", PHASE_9), ("Bob", PHASE_9)], "tue": [("Ann", PHASE_9)], "wed": [("Ann", PHASE_9), ("Bob", PHASE_9), ("Cid", PHASE_9)]})
    assert names(table(tmp_path)) == []  # without a member list there are no zeros: Bob has no Tuesday
    roster = R.Roster()  # week 47 starts on 2026-11-16; Cid is in the ranking on Wednesday but not in the list: joined then
    roster.add(date(2026, 11, 16), READ, [{"name": "Ann", "rank": "R3"}, {"name": "Bob", "rank": "R3"}], 2)
    result = table(tmp_path, roster)
    bob = result["players"][0]
    assert names(result) == ["Bob"] and bob["days"] == 3 and bob["below_minimum"] == 1  # Tuesday filled with 0
    assert (bob["average"], bob["below_target"]) == (round(2 * PHASE_9 / 3), 1)  # Cid: one day, at the goal


def test_r2_is_flagged_but_ranks_like_everyone_else_and_r1_is_treated_normally(tmp_path):
    write_week(tmp_path, 47, {"mon": [("Ann", 0), ("Bob", 0), ("Cid", 0), ("Dan", PHASE_9)]})
    roster = R.Roster()
    members = [("Ann", "R2"), ("Bob", "R1"), ("Cid", "R3"), ("Dan", "R3")]
    roster.add(date(2026, 1, 1), READ, [{"name": name, "rank": rank} for name, rank in members], 4)
    result = table(tmp_path, roster)
    assert names(result) == ["Ann", "Bob", "Cid"]  # alphabetical on a tie: R2 is not moved
    assert [(p["alliance_rank"], p["on_leave"]) for p in result["players"]] == [("R2", True), ("R1", False), ("R3", False)]


def test_other_alliances_and_players_who_left_are_not_listed(tmp_path):
    write_week(tmp_path, 46, {"mon": [("Ann", 0), ("Gone", 0)]})
    write_week(tmp_path, 47, {"mon": [("Ann", 0), ("Foe", 0, "Cats", "MEOW")]})
    assert names(table(tmp_path)) == ["Ann"]  # Gone is not in the newest week, Foe plays for another alliance


def test_the_list_is_cut_at_ten_with_the_lowest_averages_first(tmp_path):
    write_week(tmp_path, 46, {"mon": [(f"P{n:02d}", 0) for n in range(12)]})
    write_week(tmp_path, 47, {"mon": [(f"P{n:02d}", 1000 * n) for n in range(12)]})
    result = table(tmp_path)
    assert names(result) == [f"P{n:02d}" for n in range(C.BOTTOM_SIZE)]  # all miss twice: the average decides
    p01 = result["players"][1]
    assert p01["weeks"] == {"2026-W46": 0, "2026-W47": 1000} and p01["week_phase"]["2026-W47"] == 0


def test_a_week_the_member_was_not_there_for_has_no_average(tmp_path):
    write_week(tmp_path, 46, {"mon": [("Old", 0)]})
    write_week(tmp_path, 47, {"mon": [("Old", 0), ("New", 0)], "tue": [("New", 0)]})
    new = table(tmp_path)["players"][0]
    assert new["name"] == "New" and new["weeks"] == {"2026-W46": None, "2026-W47": 0}
    assert new["week_heat"]["2026-W46"] is None and new["week_phase"]["2026-W46"] is None


def test_saturday_counts_from_its_last_scan_once_its_game_day_is_over_and_no_other_day_does(tmp_path):
    # Saturday can never be read after its reset, so its scan (taken before it) never becomes final; Friday's, if it
    # was only read before its reset, could still be read again: it stays out
    write_week(tmp_path, 47, {"mon": [("Ann", PHASE_9)], "fri": [("Ann", 0)], "sat": [("Ann", PHASE_7)]}, final=False)
    reset = datetime(2026, 11, 22, 2, tzinfo=timezone.utc)  # Saturday's game day ends: 03:00 in Germany in winter
    during = table(tmp_path, now=reset - timedelta(minutes=1))  # Saturday is still being played: nothing is final yet
    assert during["players"] == [] and during["days"] == 0
    after = table(tmp_path, now=reset)  # the last scan of Saturday is all there will be
    assert after["days"] == 1
    ann = after["players"][0]
    assert (ann["days"], ann["below_minimum"], ann["below_target"]) == (1, 0, 1)  # phase 7: no miss, short of the goal


def all_days(players, **days):
    """Every day of the Duel with the same players; a keyword replaces one day's (`mon=[...]`)."""
    return {**{day: players for day in C.DAYS}, **days}


def test_the_p7_list_is_everyone_averaging_below_the_minimum_every_complete_week_lowest_average_first(tmp_path):
    low = [(f"P{n:02d}", 1000 * n) for n in range(12)]
    # Spike has a day at phase 7 but averages below it in both weeks; Once averages exactly phase 7 in week 46
    write_week(tmp_path, 46, all_days([*low, ("Spike", 0), ("Once", PHASE_7)], mon=[*low, ("Spike", PHASE_7), ("Once", PHASE_7)]))
    write_week(tmp_path, 47, all_days([*low, ("Spike", 0), ("Once", 0), ("New", 0)]))
    result = table(tmp_path)
    full = result["full"]
    # not cut at ten; New has no week 46 and is judged on week 47 alone
    assert [p["name"] for p in full["minimum"]] == ["New", *(name for name, _ in low), "Spike"]
    assert full["members"] == 15 and full["weeks"] == ["2026-W46", "2026-W47"] and full["days"] == 12
    assert len(result["players"]) == C.BOTTOM_SIZE


def test_the_p8_list_is_the_same_against_the_middle_phase_3_620_000_points(tmp_path):
    assert C.MIDDLE_PHASE == 8 and C.PHASES[7] == 3_620_000
    write_week(tmp_path, 46, all_days([("Ann", PHASE_8 - 1), ("Bob", PHASE_8), ("Cid", PHASE_7)]))
    write_week(tmp_path, 47, all_days([("Ann", PHASE_7), ("Bob", PHASE_8), ("Cid", PHASE_9)]))
    result = table(tmp_path)
    full = result["full"]
    # Ann stays below phase 8 in both weeks; Bob averages exactly phase 8 and Cid reaches phase 9 in week 47: both are off
    assert [p["name"] for p in full["middle"]] == ["Ann"] and full["middle"][0]["below_middle"] == 12
    assert full["minimum"] == []  # nobody averages below phase 7
    assert [p["name"] for p in full["target"]] == ["Ann", "Bob"] and result["middle"] == C.MIDDLE_PHASE


def test_the_p9_list_is_the_same_against_the_target_phase(tmp_path):
    everyone_at_9 = [("Ann", PHASE_9), ("Bob", PHASE_9), ("Cid", PHASE_9)]
    write_week(tmp_path, 46, all_days([("Ann", 0), ("Bob", PHASE_9), ("Cid", PHASE_9)], mon=everyone_at_9))
    write_week(tmp_path, 47, all_days([("Ann", PHASE_7), ("Bob", 0), ("Cid", 0)]))
    full = table(tmp_path)["full"]
    # Ann has a day at phase 9 but averages below it in both weeks; Bob and Cid average phase 9 in week 46
    assert [p["name"] for p in full["target"]] == ["Ann"]
    assert full["minimum"] == []  # Ann's week 47 averages phase 7


def test_only_complete_weeks_count_for_the_p_lists_and_only_the_newest_four(tmp_path):
    write_week(tmp_path, 40, all_days([("Ann", 2 * PHASE_9)]))  # complete, but the fifth newest complete week: out
    for number in (41, 42, 43, 44):
        write_week(tmp_path, number, all_days([("Ann", 0)]))
    write_week(tmp_path, 45, {day: [("Ann", 2 * PHASE_9)] for day in C.DAYS[:-1]})  # Saturday never read: not complete
    write_week(tmp_path, 46, {"mon": [("Ann", 2 * PHASE_9)]})  # the newest week, only Monday so far: it gives the members
    full = table(tmp_path)["full"]
    assert full["weeks"] == ["2026-W41", "2026-W42", "2026-W43", "2026-W44"] and full["days"] == 24
    assert [p["name"] for p in full["minimum"]] == ["Ann"] and [p["name"] for p in full["target"]] == ["Ann"]


def test_without_a_complete_week_the_p_lists_are_empty(tmp_path):
    write_week(tmp_path, 47, {"mon": [("Ann", 0)]})
    result = table(tmp_path)
    assert result["full"]["weeks"] == [] and result["full"]["minimum"] == [] and result["full"]["target"] == []
    assert [p["name"] for p in result["players"]] == ["Ann"]  # the Bottom 10 does not wait for a complete week


def test_no_data_gives_an_empty_table(tmp_path):
    result = table(tmp_path / "nothing")
    assert result["weeks"] == [] and result["players"] == [] and result["days"] == 0
    assert result["full"] == {"weeks": [], "days": 0, "members": 0, "minimum": [], "middle": [], "target": []}
