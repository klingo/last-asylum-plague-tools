import pytest

import config as C
import tracker_roster


@pytest.fixture(autouse=True)
def no_real_data_files(tmp_path, monkeypatch):
    """No test may read the repository's own corrections or member list: they point at files that do not exist."""
    monkeypatch.setattr(C, "CORRECTIONS", tmp_path / "no_corrections.json")
    monkeypatch.setattr(C, "ROSTER_DIR", tmp_path / "no_members")
    monkeypatch.setattr(C, "TRACKER_DIR", tmp_path / "no_tracker")
    monkeypatch.setattr(C, "KEY_FILE", tmp_path / "no_key")  # nor the tracker key
    monkeypatch.delenv("LAT_API_KEYS", raising=False)

    def offline(url):
        raise OSError("no network in the tests")

    monkeypatch.setattr(tracker_roster, "http_get", offline)  # a test that needs the tracker passes its own `get`
