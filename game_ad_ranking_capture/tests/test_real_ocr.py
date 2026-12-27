"""The OCR pipeline on real frames of the Rank screen (list area, tests/fixtures); skipped without the models."""

from pathlib import Path

import cv2
import numpy as np
import pytest

import scan
import screens
from helpers import HEIGHT, WIDTH, NoWords
from ocr import Ocr

FIXTURES = Path(__file__).resolve().parent / "fixtures"
TOP = round(0.2 * HEIGHT)  # the fixtures hold the frame from here down; the rest of the frame is blank


@pytest.fixture(scope="module")
def scanner():
    primary, secondary = Ocr(), Ocr(cyrillic=True)
    try:
        primary.read(np.zeros((200, 200, 3), np.uint8))
        secondary.read(np.zeros((200, 200, 3), np.uint8))
    except Exception as error:  # no models and no internet
        pytest.skip(f"the OCR models are not available: {error}")
    return scan.Scanner(NoWords(), primary, secondary, progress=lambda text: None)


def frame_of(name: str) -> np.ndarray:
    crop = cv2.imread(str(FIXTURES / f"{name}.png"))
    frame = np.zeros((HEIGHT, WIDTH, 3), np.uint8)
    frame[TOP : TOP + crop.shape[0]] = crop
    return frame


def test_the_top_of_the_list_is_read_with_ranks_points_names_and_alliances(scanner):
    page = scanner.read_page(frame_of("rank_top"))
    assert [(r.rank, r.name, r.points) for r in page.rows] == [
        (1, "Badabooom", 57_015_464),
        (2, "Sauron", 51_369_397),
        (3, "Divaaxm", 36_677_876),
        (4, "Bella1401", 35_414_333),
        (5, "MattEagle", 34_915_575),
    ]
    assert (page.rows[0].alliance, page.rows[0].tag) == ("FishAndFriends", "FfS")
    assert page.rows[1].alliance == "SwarmOfInfectedMice"
    assert all(not row.flags for row in page.rows)
    assert (page.me.rank, page.me.name, page.me.points) == (28, "Klingo", 15_422_182)


def test_a_number_that_looks_like_one_upside_down_is_read_the_right_way_up(scanner):
    page = scanner.read_page(frame_of("rank_upside_down"))  # 9,699,000 turned by 180 degrees looks like 000,669,6
    assert [(r.rank, r.points) for r in page.rows] == [
        (54, 9_819_250),
        (55, 9_732_100),
        (56, 9_704_950),
        (57, 9_699_000),
        (58, 9_573_849),
    ]


def test_a_cyrillic_name_is_read_by_the_second_engine(scanner):
    page = scanner.read_page(frame_of("rank_cyrillic"))
    assert [(r.rank, r.points) for r in page.rows] == [
        (6, 32_509_542),
        (7, 30_975_973),
        (8, 30_705_686),
        (9, 28_191_986),
        (10, 27_579_267),
        (11, 27_395_817),
    ]
    assert page.rows[1].name == "ФрауМарта" and page.rows[1].confidence >= 0.9
    assert [r.name for r in page.rows] == ["-Gaia-", "ФрауМарта", "KikiL", "-Helly-", "lostkid1312", "ADDEVIL"]


def test_the_server_numbers_of_the_details_tab_are_read_from_a_real_frame():
    ocr = Ocr()
    try:
        ocr.read(np.zeros((200, 200, 3), np.uint8))
    except Exception as error:  # no models and no internet
        pytest.skip(f"the OCR models are not available: {error}")
    crop = cv2.imread(str(FIXTURES / "duel_details_servers.png"))
    frame = np.zeros((HEIGHT, WIDTH, 3), np.uint8)
    frame[600 : 600 + crop.shape[0]] = crop  # the fixture holds the flags, the share bar and the alliance names
    assert screens.server_numbers(ocr.read(frame), WIDTH, HEIGHT) == (127, 122)


def test_the_two_overlays_of_a_players_portrait_and_the_copy_button_are_recognised_on_real_frames():
    ocr = Ocr()
    try:
        ocr.read(np.zeros((200, 200, 3), np.uint8))
    except Exception as error:  # no models and no internet
        pytest.skip(f"the OCR models are not available: {error}")
    doctor = ocr.read(cv2.imread(str(FIXTURES / "doctor_info.png")))
    profile = ocr.read(cv2.imread(str(FIXTURES / "user_profile.png")))
    assert screens.identify(doctor, HEIGHT) is screens.Screen.DOCTOR_INFO
    assert screens.identify(profile, HEIGHT) is screens.Screen.USER_PROFILE
    copy = next(w for w in profile if w.text.strip().lower() == "copy")
    assert abs(copy.cx / WIDTH - 0.821) < 0.02 and abs(copy.cy / HEIGHT - 0.304) < 0.01  # where PROFILE_COPY is
    heading = next(w for w in doctor if w.text.strip().lower() == "doctor info")
    assert abs(heading.cy - 305) < 10  # the height of its X


def test_the_username_line_of_the_profile_of_a_name_of_squares_reads_as_nothing():
    secondary = Ocr(cyrillic=True)
    try:
        secondary.read(np.zeros((200, 200, 3), np.uint8))
    except Exception as error:  # no models and no internet
        pytest.skip(f"the OCR models are not available: {error}")
    import config as C
    from copy_name import consistent

    line = secondary.read(cv2.imread(str(FIXTURES / "user_profile.png")), C.PROFILE_NAME_REGION)
    shown = "".join(word.text for word in sorted(line, key=lambda word: word.x0))
    assert consistent(shown, "■□■") and not consistent(shown, "Stranger")


def test_an_alliance_the_first_engine_drops_is_read_by_the_second():
    """The first engine sees `[]` of `[Рус]АнгелыИнквизиции` (it drops Cyrillic text), which used to leave the card with no alliance."""
    primary, secondary = Ocr(), Ocr(cyrillic=True)
    try:
        primary.read(np.zeros((200, 200, 3), np.uint8))
        secondary.read(np.zeros((200, 200, 3), np.uint8))
    except Exception as error:  # no models and no internet
        pytest.skip(f"the OCR models are not available: {error}")
    card = cv2.imread(str(FIXTURES / "card_cyrillic_alliance.png"))
    frame = np.full((HEIGHT, WIDTH, 3), (235, 222, 214), np.uint8)
    frame[700 : 700 + card.shape[0]] = card
    row = scan.Scanner(NoWords(), primary, secondary).read_page(frame).rows[0]
    assert (row.name, row.tag, row.alliance, row.flags) == ("-Fury-", "Рус", "АнгелыИнквизиции", [])
