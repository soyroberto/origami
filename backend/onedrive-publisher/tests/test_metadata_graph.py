"""The download byte API stays unchanged; only safe facets are retained transiently."""
import pytest
from config import PublisherError
from test_graph import JPEG, client, item, response


def test_successful_download_projects_only_date_and_coordinate_fields():
    entry = item()
    entry["photo"] = {"takenDateTime": "2026-07-18T15:42:08-06:00", "cameraModel": "private"}
    entry["location"] = {"latitude": 0, "longitude": -99.123, "altitude": 1234}
    graph = client([response(entry), response(entry)], [response()])
    assert graph.download(entry, "jpg") == JPEG
    assert graph.last_photo_metadata == {
        "photo": {"takenDateTime": "2026-07-18T15:42:08-06:00"},
        "location": {"latitude": 0, "longitude": -99.123}}
    assert "private" not in str(graph.last_photo_metadata)
    assert graph.session.get.call_count == 2


def test_failed_second_download_cannot_reuse_previous_facets():
    entry = item()
    entry["photo"] = {"takenDateTime": "2026-07-18T15:42:08Z"}
    changed = item(tag="v2")
    graph = client([response(entry), response(entry), response(changed)], [response()])
    graph.download(entry, "jpg")
    assert graph.last_photo_metadata["photo"]["takenDateTime"]
    with pytest.raises(PublisherError, match="download_race_before"):
        graph.download(entry, "jpg")
    assert graph.last_photo_metadata is None


def test_metadata_facets_shortcut_never_downloads_or_returns_names():
    entry = item()
    entry["photo"] = {"takenDateTime": "2026-07-18T15:42:08Z", "cameraModel": "private"}
    entry["location"] = {"latitude": 0, "longitude": 0, "altitude": 1234}
    graph = client([response(entry), response(entry)])
    assert graph.photo_facets(entry) == {
        "photo": {"takenDateTime": "2026-07-18T15:42:08Z"},
        "location": {"latitude": 0, "longitude": 0}}
    graph.download_session.get.assert_not_called()


def test_metadata_facets_shortcut_rejects_a_metadata_only_version_change():
    entry = item()
    changed = dict(entry, eTag="metadata-only-version-change")
    graph = client([response(entry), response(changed)])
    with pytest.raises(PublisherError, match="metadata_source_changed"):
        graph.photo_facets(entry)
    graph.download_session.get.assert_not_called()
