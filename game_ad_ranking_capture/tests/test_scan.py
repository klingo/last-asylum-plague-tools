import random

import pytest

import config as C
import scan
from helpers import HEIGHT, WIDTH, NoWords, VirtualList
from scan import READ_TRIES


def scanner(virtual, stop=lambda: False):
    return scan.Scanner(virtual, virtual, NoWords(), progress=lambda text: None, should_stop=stop)


def test_reads_the_whole_list_without_gaps():
    virtual = VirtualList(60)
    virtual.offset = 20  # the list was left in the middle
    result = scanner(virtual).scan_day()
    assert [row["rank"] for row in result.rows] == list(range(1, 61))
    assert result.complete and result.warnings == []
    assert result.rows[0] == {"rank": 1, "name": "Player1", "alliance": "Mice", "tag": "SoIM", "points": 9_999_000}
    assert result.rows[2]["rank"] == 3  # a medal row: no number on the card
    assert result.me["name"] == "Klingo" and result.me["rank"] == 28


def test_a_list_that_scrolls_further_than_asked_is_still_complete():
    result = scanner(VirtualList(60, overshoot=1.3)).scan_day()
    assert [row["rank"] for row in result.rows] == list(range(1, 61))


def test_a_skipped_card_is_found_again():
    virtual = VirtualList(40, overshoot=1.9)  # about 6.6 cards a swipe: more than a page shows
    result = scanner(virtual).scan_day()
    assert [row["rank"] for row in result.rows] == list(range(1, 41))


def test_stops_at_the_games_maximum(monkeypatch):
    monkeypatch.setattr(C, "MAX_ROWS", 20)
    result = scanner(VirtualList(80)).scan_day()
    assert result.complete and 20 <= len(result.rows) < 30


def test_a_stop_request_returns_what_was_read():
    virtual = VirtualList(60)
    result = scanner(virtual, stop=lambda: virtual.swipes >= 3 and virtual.offset > 5).scan_day()
    assert not result.complete and 0 < len(result.rows) < 60


class Missed(VirtualList):
    """A list whose card `rank` the OCR does not see the first `misses` times it is on the screen."""

    def __init__(self, size, rank, misses, **kwargs):
        super().__init__(size, **kwargs)
        self.rank, self.misses = rank, misses

    def read(self, frame, region=None):
        words = super().read(frame, region)
        card = next((w for w in words if w.text == f"Player{self.rank}"), None)
        if card is None or self.misses <= 0:
            return words
        self.misses -= 1
        return [w for w in words if abs((w.y0 + w.y1) / 2 - (card.y0 + card.y1) / 2 - 32) > 60]  # all of that card


@pytest.mark.parametrize("size, rank, unnumbered_from", [(40, 20, None), (40, 2, None), (40, 30, 25), (40, 38, None)])
def test_a_card_missed_within_a_page_is_looked_for_again(size, rank, unnumbered_from):
    for misses in (1, 2):
        result = scanner(Missed(size, rank, misses, unnumbered_from=unnumbered_from)).scan_day()
        assert [row["rank"] for row in result.rows] == list(range(1, size + 1)), misses
        assert result.complete and result.warnings == [], misses


def test_a_card_that_is_never_read_is_given_up_and_warned_about():
    virtual = Missed(40, 20, 10_000)
    result = scanner(virtual).scan_day()
    assert [row["rank"] for row in result.rows] == [rank for rank in range(1, 41) if rank != 20]
    assert result.complete and result.warnings == ["missing ranks: 20"]


def test_check_reports_gaps_and_rising_points():
    rows = [{"rank": 1, "points": 90}, {"rank": 2, "points": 95}, {"rank": 4, "points": 50}]
    warnings = scan.check(rows)
    assert any("missing ranks: 3" in text for text in warnings)
    assert any("rank 2 has more points than rank 1" in text for text in warnings)
    assert scan.check([{"rank": 1, "points": 5}, {"rank": 2, "points": 5}]) == []  # ties are fine
    assert any("starts at rank 2" in text for text in scan.check([{"rank": 2, "points": 5}]))


def test_weak_rows_come_back_with_a_picture():
    class Unsure(VirtualList):
        def read(self, frame, region=None):
            words = super().read(frame, region)
            return [w if w.text != "Player5" else type(w)(w.text, 0.5, w.x0, w.y0, w.x1, w.y1) for w in words]

    unsure = Unsure(8)
    result = scanner(unsure).scan_day()
    assert [item.rank for item in result.review] == [5]
    assert "low confidence 0.50" in result.review[0].flags[0]
    assert result.review[0].crop.shape[1] == WIDTH and 0 < result.review[0].crop.shape[0] <= HEIGHT


class Blind(VirtualList):
    """A list whose rank numbers and names cannot be read on the next `blind` reads once it is scrolled past `after`
    cards: a page that cannot be placed at all (no number, and nothing the earlier pages read to match it by)."""

    def __init__(self, size, after, blind):
        super().__init__(size)
        self.after, self.blind = after, blind

    def read(self, frame, region=None):
        words = super().read(frame, region)
        if float(frame[0, 0, 0]) / 4 >= self.after and self.blind > 0:
            self.blind -= 1
            # only the points are left, and not the ones the list had before
            return [type(w)(w.text[:-1] + ("1" if w.text[-1] != "1" else "2"), w.score, w.x0, w.y0, w.x1, w.y1)
                    for w in words if w.x0 > 700]
        return words


def test_unreadable_pages_in_the_middle_do_not_end_the_scan():
    blind = Blind(60, after=20, blind=READ_TRIES)  # one page whose ranks are unreadable for every look at it
    result = scanner(blind).scan_day()
    assert [row["rank"] for row in result.rows] == list(range(1, 61))
    assert result.complete
    assert len(result.unreadable) == 1 and "without a readable rank" in result.warnings[0]


def test_too_many_unreadable_pages_make_the_scan_incomplete_not_complete():
    result = scanner(Blind(60, after=20, blind=10_000)).scan_day()
    assert not result.complete and len(result.unreadable) == scan.MAX_UNREADABLE + 1
    assert [row["rank"] for row in result.rows] == list(range(1, result.rows[-1]["rank"] + 1))


def test_a_list_that_ends_right_after_a_skipped_page_is_not_complete():
    result = scanner(Blind(24, after=18, blind=2 * READ_TRIES)).scan_day()  # the last page is skipped twice
    assert len(result.unreadable) == 2 and len(result.rows) == 23
    assert not result.complete


def test_cards_without_a_rank_number_are_placed_by_the_cards_read_before_them():
    result = scanner(VirtualList(60, unnumbered_from=25)).scan_day()  # "Not ranked" from rank 25 on
    assert [row["rank"] for row in result.rows] == list(range(1, 61))
    assert result.complete and result.warnings == [] and result.unreadable == []


def test_a_page_that_cannot_be_placed_is_read_again_from_further_up():
    result = scanner(VirtualList(60, overshoot=1.9, unnumbered_from=25)).scan_day()
    assert [row["rank"] for row in result.rows] == list(range(1, 61)) and result.complete


class Uneven(VirtualList):
    """A list whose swipes move it a different distance every time, within `low` to `high` times what was asked."""

    def __init__(self, size, unnumbered_from, seed, low=0.9, high=1.2):
        super().__init__(size, unnumbered_from=unnumbered_from)
        self.random, self.low, self.high = random.Random(seed), low, high

    def swipe(self, x0, y0, x1, y1, ms=0):
        self.overshoot = self.random.uniform(self.low, self.high)
        super().swipe(x0, y0, x1, y1, ms)


def test_uneven_swipes_over_cards_without_a_rank_number_leave_no_gap_and_no_early_end():
    for seed in range(40):  # a swipe that overshoots leaves no known card on the page: back to the last placed one
        result = scanner(Uneven(66, unnumbered_from=31, seed=seed)).scan_day()
        assert [row["rank"] for row in result.rows] == list(range(1, 67)), seed
        assert result.complete, seed


class Copier:
    """Gives every card the exact name the game would: not what the OCR reads off the card."""

    def __init__(self):
        self.count = 0

    def copy(self, frame, cy):
        self.count += 1
        return f"Copied{self.count}"


def test_copied_names_do_not_stop_the_cards_without_a_number_from_being_placed():
    virtual = VirtualList(60, unnumbered_from=25)
    copier = Copier()
    result = scan.Scanner(
        virtual, virtual, NoWords(), progress=lambda text: None, copier=copier, roster=lambda name, tag: False
    ).scan_day()
    assert copier.count > 0
    assert [row["rank"] for row in result.rows] == list(range(1, 61))
    assert result.complete and not result.unreadable
    assert result.rows[40]["name"].startswith("Copied")


class Flaky(Copier):
    """Fails `fails` copies in a row, then answers once."""

    def __init__(self, fails):
        super().__init__()
        self.fails, self.streak, self.calls = fails, 0, 0

    def copy(self, frame, cy):
        self.calls += 1
        if self.streak < self.fails:
            self.streak += 1
            return None
        self.streak = 0
        return super().copy(frame, cy)


def scan_with(copier, virtual):
    return scan.Scanner(
        virtual, virtual, NoWords(), progress=lambda text: None, copier=copier, roster=lambda name, tag: False
    ).scan_day()


def test_a_copy_that_fails_is_tried_again():
    result = scan_with(Flaky(scan.COPY_TRIES - 1), VirtualList(12))
    assert all(row["name"].startswith("Copied") for row in result.rows if row["rank"] != result.me["rank"])
    assert result.complete


def test_a_copy_that_always_fails_leaves_the_ocr_reading_after_the_tries():
    copier = Flaky(10_000)
    result = scan_with(copier, VirtualList(12))
    assert result.rows[0]["name"] == "Player1" and result.complete
    cards = len([row for row in result.rows if row["rank"] != (result.me or {}).get("rank")])
    assert copier.calls == scan.COPY_TRIES * cards


class Misread(VirtualList):
    """A list whose names the OCR reads differently every time (as it does for Hangul)."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.reads = 0

    def read(self, frame, region=None):
        self.reads += 1
        return [
            type(w)(f"x{self.reads}-{w.x0}" if w.text.startswith("Player") else w.text, w.score, w.x0, w.y0, w.x1, w.y1)
            for w in super().read(frame, region)
        ]


def test_cards_without_a_number_are_placed_by_their_points_when_no_name_matches():
    result = scanner(Misread(60, unnumbered_from=25)).scan_day()
    assert [row["rank"] for row in result.rows] == list(range(1, 61))
    assert result.complete


def first_scan(size=60, **kwargs):
    return scanner(VirtualList(size, **kwargs)).scan_day().rows


def test_a_scan_goes_on_from_the_rows_of_an_earlier_one_without_copying_them_again():
    earlier = first_scan(unnumbered_from=25)[:40]  # the earlier scan stopped after rank 40
    copier = Copier()
    result = scan_with_known(copier, VirtualList(60, unnumbered_from=25), earlier)
    assert [row["rank"] for row in result.rows] == list(range(1, 61)) and result.complete
    assert 0 < copier.count <= 21  # only the cards after rank 40 (and the own one, not copied, is among them)
    assert [row["name"] for row in result.rows[:40]] == [row["name"] for row in earlier]


def scan_with_known(copier, virtual, known, stop=lambda: False):
    return scan.Scanner(
        virtual, virtual, NoWords(), progress=lambda text: None, should_stop=stop, copier=copier,
        roster=lambda name, tag: False,
    ).scan_day(known)


def test_a_name_that_could_not_be_read_is_read_again_on_the_next_scan():
    earlier = first_scan()
    earlier[4] = {**earlier[4], "name": "?"}
    result = scan_with_known(Copier(), VirtualList(60), earlier)
    assert result.rows[4]["name"].startswith("Copied") and result.rows[5]["name"] == earlier[5]["name"]


def test_rows_of_an_earlier_scan_beyond_the_list_do_not_make_the_scan_endless():
    earlier = [{"rank": rank, "name": f"Gone{rank}", "alliance": "", "tag": "SoIM", "points": 1_000 - rank} for rank in range(1, 90)]
    virtual = VirtualList(30)
    result = scan_with_known(Copier(), virtual, earlier, stop=lambda: virtual.swipes > 200)
    assert virtual.swipes <= 200 and {row["rank"] for row in result.rows} >= set(range(1, 31))
