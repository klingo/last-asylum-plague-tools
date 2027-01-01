"""The exact name from the game's Copy button: the clipboard reader, the tap flow on a fake game, the scanner using it."""

import numpy as np
import pytest

import config as C
import device as D
import rows as R
import scan
from copy_name import NameCopier
from helpers import HEIGHT, WIDTH, NoWords, VirtualList, card, word
from screens import NavigationError, Screen, identify


# -- the clipboard reader
def dump(words: list[int]) -> str:
    """`service call` output for these 32-bit words (the text column is not looked at)."""
    lines = [
        f"  0x{4 * start:08x}: " + " ".join(f"{w:08x}" for w in words[start : start + 4]) + " '................'"
        for start in range(0, len(words), 4)
    ]
    return "Result: Parcel(\n" + "\n".join(lines) + ")\n"


def string_words(text: str | None) -> list[int]:
    if text is None:
        return [0xFFFFFFFF]
    data = text.encode("utf-16-le") + b"\0\0"
    data += b"\0" * (-len(data) % 4)
    return [len(text.encode("utf-16-le")) // 2, *(int.from_bytes(data[i : i + 4], "little") for i in range(0, len(data), 4))]


def clip(text: str, label: str = "Text", extras: list[int] = (0xFFFFFFFF, 0xB79986FE, 0x1A2)) -> str:
    """What `getPrimaryClip` answers on Android 9 for a plain-text clip."""
    words = [0, 1, 1, *string_words(label), 1, *string_words("text/plain"), *extras, 0, 1, 1, *string_words(text)]
    return dump(words + [0xFFFFFFFF, 0, 0])


def test_the_real_answer_of_the_game_is_read():
    real = """Result: Parcel(
  0x00000000: 00000000 00000001 00000001 00000004 '................'
  0x00000010: 00650054 00740078 00000000 00000001 'T.e.x.t.........'
  0x00000020: 0000000a 00650074 00740078 0070002f 'text/p'
  0x00000030: 0061006c 006e0069 00000000 ffffffff 'lain'
  0x00000040: b79986fe 000001a2 00000000 00000001 '................'
  0x00000050: 00000001 00000003 25a125a0 000025a0 '.....%.%.%......'
  0x00000060: ffffffff 00000000 00000000          '............    ')
"""
    assert D.parse_clipboard(real) == "■□■"


@pytest.mark.parametrize(
    "text",
    ["Klingo", "■□■", "Марри72", "꧁Kittycats꧂", "Sаurоn", "a", "ab", "abc", "abcd", "x 😀 y", "-•Анна•-"],
)
def test_any_name_comes_out_as_it_went_in(text):
    assert D.parse_clipboard(clip(text)) == text
    assert D.parse_clipboard(clip(text, label="simpleText")) == text  # the label's length does not matter
    assert D.parse_clipboard(clip(text, extras=[0xFFFFFFFF])) == text  # fields that differ between Android versions


def test_an_empty_clipboard_and_an_error_are_no_name():
    assert D.parse_clipboard("Result: Parcel(00000000 00000000   '........')") is None  # hasPrimaryClip: no
    assert D.parse_clipboard("Result: Parcel(\n  0x00000000: fffffffc 00000087 00740041 00650074 '........')") is None
    assert D.parse_clipboard("") is None
    assert D.parse_clipboard(clip("   ")) is None  # nothing but blanks
    assert D.parse_clipboard(dump([0, 1, 0, 4, 5, 6, 7, 8])) is None  # a styled label: not what the game sets


def test_the_device_asks_the_clipboard_service():
    device = D.AdbDevice.__new__(D.AdbDevice)
    asked = []
    device._run = lambda *args, **kwargs: (asked.append(args), clip("Klingo").encode())[1]
    assert device.clipboard() == "Klingo"
    assert asked[0][:4] == ("shell", "service", "call", "clipboard")


# -- the screens
def test_the_two_overlays_are_screens_of_their_own():
    assert identify([word("Doctor Info", 200, 308)], HEIGHT) is Screen.DOCTOR_INFO
    assert identify([word("User Profile", 200, 380)], HEIGHT) is Screen.USER_PROFILE
    behind = [word(text, 100 + 100 * i, 800) for i, text in enumerate(["Daily", "Weekly", "Player", "Point"])]
    assert identify([*behind, word("Doctor Info", 200, 308)], HEIGHT) is Screen.DOCTOR_INFO  # the blurred Rank screen
    assert identify(behind, HEIGHT) is Screen.RANK


# -- the tap flow on a fake game
SCREENS = {
    "rank": [word(text, 100 + 100 * i, 800) for i, text in enumerate(["Daily", "Weekly", "Player", "Point"])],
    "doctor": [word("Doctor Info", 208, 308), word("Chat", 340, 1655)],
    "profile": [word("User Profile", 214, 380), word("Copy", 888, 586), word("Username", 200, 537)],
    "other": [word("Mail", 200, 300)],
}
PORTRAIT = (round(C.PORTRAIT_X * WIDTH), 1462)
DOTS = (round(C.PROFILE_DOTS[0] * WIDTH), round(C.PROFILE_DOTS[1] * HEIGHT))
COPY = (932, 586)  # the middle of the label the OCR finds: the button is tapped there
CLOSE = {"doctor": (round(C.OVERLAY_CLOSE_X * WIDTH), 308), "profile": (round(C.OVERLAY_CLOSE_X * WIDTH), 380)}


class Game:
    """The Rank screen with the two overlays a portrait opens, as a device and its OCR in one. `name` is what the
    profile's Copy puts on the clipboard; each flaw makes one step go wrong."""

    def __init__(self, name="■□■", clipboard=None, opens="doctor", dots="profile", copies=True, closes=True, shown=""):
        self.screen, self.taps, self.name, self.clip, self.shown = "rank", [], name, clipboard, shown
        self.opens, self.dots, self.copies, self.closes = opens, dots, copies, closes

    def settled(self):
        return np.zeros((HEIGHT, WIDTH, 3), np.uint8)

    def read(self, frame, region=None):
        if region == C.PROFILE_NAME_REGION:  # the username line of the profile
            return [word(self.shown, 100, 634)] if self.shown else []
        return SCREENS[self.screen]

    def clipboard(self):
        return self.clip

    def tap(self, x, y):
        at = (round(x), round(y))
        self.taps.append(at)
        if self.screen == "rank" and at == PORTRAIT:
            self.screen = self.opens
        elif self.screen == "doctor" and at == DOTS:
            self.screen = self.dots
        elif self.screen == "profile" and at == COPY and self.copies:
            self.clip = self.name
        elif self.closes and at == CLOSE.get(self.screen):
            self.screen = {"profile": "doctor", "doctor": "rank"}[self.screen]


def copier(game):
    return NameCopier(game, game, lambda text: None)


def frame():
    return np.zeros((HEIGHT, WIDTH, 3), np.uint8)


def test_the_name_is_copied_and_both_overlays_are_closed_again():
    game = Game(clipboard="Earlier")
    assert copier(game).copy(frame(), 1462) == "■□■"
    assert game.taps == [PORTRAIT, DOTS, COPY, CLOSE["profile"], CLOSE["doctor"]]
    assert game.screen == "rank"


def test_without_the_label_the_copy_button_is_tapped_where_it_is_known_to_be():
    game = Game()
    SCREENS["profile"], label = [w for w in SCREENS["profile"] if w.text != "Copy"], SCREENS["profile"]
    try:
        game.taps = []
        copy_at = (round(C.PROFILE_COPY[0] * WIDTH), round(C.PROFILE_COPY[1] * HEIGHT))
        game.tap = lambda x, y, tap=game.tap: tap(*(COPY if (round(x), round(y)) == copy_at else (x, y)))
        assert copier(game).copy(frame(), 1462) == "■□■"
    finally:
        SCREENS["profile"] = label


def test_a_portrait_that_opens_nothing_costs_only_the_name():
    game = Game(opens="rank")
    assert copier(game).copy(frame(), 1462) is None
    assert game.taps == [PORTRAIT]


def test_a_card_without_a_profile_is_closed_and_gives_no_name():
    game = Game(dots="doctor")  # the three dots did nothing (or are not there)
    assert copier(game).copy(frame(), 1462) is None
    assert game.taps == [PORTRAIT, DOTS, CLOSE["doctor"]]
    assert game.screen == "rank"


def test_a_copy_that_leaves_the_clipboard_as_it_was_is_pressed_once_more_then_given_up():
    game = Game(name="Old", clipboard="Old")  # the game "copies" what the clipboard held already
    assert copier(game).copy(frame(), 1462) is None
    assert game.taps.count(COPY) == 2
    assert game.screen == "rank"
    nothing = Game(copies=False)
    assert copier(nothing).copy(frame(), 1462) is None


def test_a_name_that_is_no_name_is_not_taken():
    for text in ("a\nb", "x" * 80, "  ", "fix(core): make Stop end the scan", "x" * 21):
        assert copier(Game(name=text)).copy(frame(), 1462) is None


class Overwritten(Game):
    """The Windows clipboard is shared with Android: text copied on the computer replaces what Copy just put there."""

    def __init__(self, foreign, times, **kwargs):
        super().__init__(**kwargs)
        self.foreign, self.times = foreign, times

    def tap(self, x, y):
        super().tap(x, y)
        if (round(x), round(y)) == COPY and self.times:
            self.times -= 1
            self.clip = self.foreign


def test_a_text_copied_on_the_computer_meanwhile_is_not_taken_for_the_name():
    foreign = "fix(core):make-Stop-end-the-scan-at-once"
    once = Overwritten(foreign, 1, name="DOCang", shown="DOCang")
    assert copier(once).copy(frame(), 1462) == "DOCang"  # the second press gives the real name
    assert once.taps.count(COPY) == 2
    always = Overwritten("Stranger", 2, name="DOCang", shown="DOCang")
    assert copier(always).copy(frame(), 1462) is None  # a name, but not the one the profile shows
    assert always.screen == "rank"


def test_a_name_must_fit_what_the_profile_shows():
    from copy_name import consistent

    assert consistent("DOCang", "DOCang") and consistent("Dend1s", "dendIs")  # I l 1 look alike
    assert consistent("AKYHA-MATATA", "АКУНА-МАТАТА") and consistent("Anna", "꧁Anna꧂")  # Cyrillic look-alikes, decoration
    assert consistent("Антон", "Антон38rus") and consistent("Антон38rus", "Антон38")  # a part the OCR cannot read, or adds
    assert not consistent("DOCang", "Stranger")
    assert consistent("", "■□■") and consistent("", "Марри") and consistent("", "꧁꧂")  # nothing readable: no Latin letter
    assert not consistent("", "Stranger")
    assert consistent("()||", "황금낙타") and consistent("l", "刊")  # a script it cannot read
    assert not consistent("()||", "Stranger") and not consistent("Anna", "황금낙타Bob")


def test_a_name_of_squares_is_taken_when_the_profile_shows_nothing_readable():
    game = Game(name="■□■", shown="")
    assert copier(game).copy(frame(), 1462) == "■□■"


def test_overlays_that_do_not_close_stop_the_scan():
    with pytest.raises(NavigationError, match="could not be closed"):
        copier(Game(closes=False)).copy(frame(), 1462)


def test_an_unexpected_screen_after_a_tap_stops_the_scan():
    with pytest.raises(NavigationError, match="another screen"):
        copier(Game(opens="other")).copy(frame(), 1462)


# -- the scanner
class Unsure(VirtualList):
    """Players 5 and 7 are read with little confidence (the other players' names are plain, only "Player" has an l)."""

    def read(self, frame, region=None):
        words = super().read(frame, region)
        return [w if w.text not in ("Player5", "Player7") else type(w)(w.text, 0.5, w.x0, w.y0, w.x1, w.y1) for w in words]


class Copies:
    def __init__(self, names):
        self.names, self.asked = names, []

    def copy(self, frame, cy):
        self.asked.append(round(cy))
        return self.names.pop(0)


def doubted(name, tag):
    """A roster that proves every name but these two."""
    return name not in ("Player5", "Player7")


def scanned(virtual, copier, roster=lambda name, tag: None):
    return scan.Scanner(virtual, virtual, NoWords(), lambda text: None, copier=copier, roster=roster).scan_day()


def names_of(result):
    return {row["rank"]: row["name"] for row in result.rows}


def test_a_name_the_roster_does_not_prove_is_replaced_by_the_copied_one_and_needs_no_review():
    copies = Copies(["Player5 (real)", "Player7 (real)"])
    result = scanned(Unsure(10), copies, doubted)
    assert names_of(result)[5] == "Player5 (real)" and names_of(result)[7] == "Player7 (real)"
    assert result.review == [] and len(copies.asked) == 2  # each card once, however often its page is read


def test_a_name_the_roster_proves_is_never_copied_however_unsure_the_ocr_was():
    copies = Copies([])
    result = scanned(Unsure(10), copies, lambda name, tag: True)
    assert copies.asked == [] and names_of(result)[5] == "Player5"


def test_a_name_that_could_not_be_copied_stays_as_read_and_goes_to_the_review():
    copies = Copies([None] * 2 * scan.COPY_TRIES)
    result = scanned(Unsure(10), copies, doubted)
    assert names_of(result)[5] == "Player5"
    assert [item.rank for item in result.review] == [5, 7]
    assert len(copies.asked) == 2 * scan.COPY_TRIES  # each card is tried again, then left


def test_a_copy_that_fails_once_is_tried_again_on_the_same_card():
    copies = Copies([None, "Player5 (real)", "Player7 (real)"])
    result = scanned(Unsure(10), copies, doubted)
    assert names_of(result)[5] == "Player5 (real)" and names_of(result)[7] == "Player7 (real)"
    assert copies.asked[0] == copies.asked[1] and result.review == []


def test_without_a_roster_the_ocrs_own_signs_decide():
    scanner = scan.Scanner(None, None, None)
    assert not scanner.needs_copy(row_of(0.99, name="Hugo"))
    assert scanner.needs_copy(row_of(0.99, name="Dend1s"))  # a 1 could be an l
    assert scanner.needs_copy(row_of(0.97, name="Hugo"))
    copies = Copies(["Hugo"] * 20)
    result = scanned(Unsure(10), copies)  # "Player1": an l could be an I
    assert len(copies.asked) == 10 and names_of(result)[2] == "Hugo"


def test_without_a_copier_nothing_is_tapped():
    virtual = Unsure(10)
    result = scan.Scanner(virtual, virtual, NoWords(), lambda text: None).scan_day()  # VirtualList has no tap
    assert [item.rank for item in result.review] == [5, 7]


# -- the rows
def row_of(name_score, rest_score=1.0, flags=(), name="Nam"):
    return R.Row(5, name, "Mice", "SoIM", 100, 500.0, min(name_score, rest_score), None, list(flags), None, name_score, rest_score)


def test_a_row_is_unsure_unless_its_name_is_plain_and_read_with_near_certainty():
    assert not row_of(0.99, name="Hugo").name_unsure
    assert row_of(0.95, name="Hugo").name_unsure  # below NAME_CONFIDENCE, though above the review's threshold
    assert row_of(0.0, flags=["no name"], name="").name_unsure  # no name, or one made of symbols
    plain = ["Hugo", "Anna", "Tamara", "Kai", "Zevy"]
    doubtful = ["Klingo", "Dend1s", "SoIM", "Olaf", "Korn", "Zevvy", "Uncle", "-Gaia-", "Марри", "Sаuron", "A B", "x0"]
    assert [n for n in plain if row_of(1.0, name=n).name_unsure] == []
    assert [n for n in doubtful if not row_of(1.0, name=n).name_unsure] == []


def test_an_accepted_name_drops_the_flags_about_the_name_only():
    row = row_of(0.5, flags=["low confidence 0.50", "rank read as 91"])
    row.accept_name("Exact")
    assert (row.name, row.name_unsure, row.flags) == ("Exact", False, ["rank read as 91"])
    row = row_of(0.0, flags=["no name"])
    row.accept_name("Exact")
    assert row.flags == []
    row = row_of(0.5, 0.7, flags=["low confidence 0.50"])  # the points were unsure too: they stay in the review
    row.accept_name("Exact")
    assert row.flags == ["low confidence 0.70"]


def test_the_row_a_page_gives_knows_its_scores():
    page = R.parse_page(card(550, 4, "Hugo", "Mice", 5_000_000, 0.6) + card(733, 5, "Hugo", "Mice", 4_000_000), WIDTH, HEIGHT)
    assert [(r.name_score, r.rest_score, r.name_unsure) for r in page.rows] == [(0.6, 0.6, True), (1.0, 1.0, False)]
    nameless = [w for w in card(550, 4, "x", "Mice", 5_000_000) if w.text != "x"]
    assert R.parse_page(nameless, WIDTH, HEIGHT).rows[0].name_score == 0.0


# -- the roster's proof
def test_a_roster_proves_a_name_only_by_the_same_text_or_the_same_look():
    import namematch as N

    book = N.NameBook({"SoIM": ["Klingo", "Sаuron", "SoIMer", "Kai", "KaI"]})  # "Sаuron" has a Cyrillic а
    assert book.sure("Klingo", "SoIM") is True
    assert book.sure("Sauron", "SoIM") is True  # the same look, only one roster name has it
    assert book.sure("sauron", "SolM") is True  # case, and the tag as the OCR spells it
    assert book.sure("Kai", "SoIM") is True  # the same text, though another name looks like it
    assert book.sure("KAI", "SoIM") is False  # two roster names look like it: no proof
    assert book.sure("Klingoo", "SoIM") is False  # nearly: not proven
    assert book.sure("Klin", "SoIM") is False
    assert book.sure("", "SoIM") is False
    assert book.sure("Klingo", "Other") is None and book.sure("Klingo", "") is None  # no roster
    assert book.sure("?", "SoIM") is None


# -- Stop
class Halted(Game):
    """A game that is stopped after `taps` taps: the device then refuses every action, as `AdbDevice` does."""

    def __init__(self, taps, **kwargs):
        super().__init__(**kwargs)
        self.allowed = taps

    def tap(self, x, y):
        if len(self.taps) >= self.allowed:
            raise D.Stopped
        super().tap(x, y)


def test_a_stop_in_the_middle_of_a_copy_sends_nothing_more_not_even_the_closing_taps():
    game = Halted(2)  # portrait, dots, then Stop
    with pytest.raises(D.Stopped):
        copier(game).copy(frame(), 1462)
    assert game.taps == [PORTRAIT, DOTS] and game.screen == "profile"  # the cards stay open


def test_the_device_refuses_every_action_once_stop_is_pressed():
    device = D.AdbDevice.__new__(D.AdbDevice)
    device.box, device.should_stop, sent = None, lambda: True, []
    device._input = lambda *args, **kwargs: sent.append(args)
    for act in (device.grab, device.settled, lambda: device.tap(1, 1), lambda: device.swipe(1, 1, 2, 2)):
        with pytest.raises(D.Stopped):
            act()
    assert sent == []
    device.should_stop = lambda: False  # not pressed: taps go through
    device.tap(1, 1)
    assert sent[0][:3] == ("tap", 1, 1)


def test_a_stop_ends_the_scan_of_a_day_with_the_rows_read_so_far():
    virtual = VirtualList(30)
    swipes = []
    original = virtual.swipe

    def swipe(*args, **kwargs):
        swipes.append(args)
        if len(swipes) == 7:  # four flings to the top, then three pages
            raise D.Stopped
        original(*args, **kwargs)

    virtual.swipe = swipe
    result = scan.Scanner(virtual, virtual, NoWords(), lambda text: None).scan_day()
    assert 0 < len(result.rows) < 30 and not result.complete
    assert len(swipes) == 7  # nothing was done after the stop


def test_a_stop_during_the_capture_returns_what_was_stored_and_does_nothing_more(tmp_path):
    class Device:
        def __init__(self):
            self.actions = 0

        def settled(self):
            self.actions += 1
            raise D.Stopped

        tap = swipe = settled

    device = Device()
    primary = secondary = NoWords()
    import capture

    assert capture.run_capture(device, ("mon",), progress=lambda text: None, directory=tmp_path,
                               review_directory=tmp_path / "r", roster_directory=tmp_path / "m",
                               primary=primary, secondary=secondary) == []
    assert device.actions == 1  # the first look at the screen ended it
