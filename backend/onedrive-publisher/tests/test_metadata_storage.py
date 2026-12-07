"""Synthetic sidecars only; no personal photos or Azure traffic."""
import copy
import json
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from azure.core import MatchConditions
from azure.core.exceptions import ResourceModifiedError, ResourceNotFoundError

from batch_storage import BatchStore
from config import Config, Library, PublisherError, photo_path
from library_sync import LibraryStore
from photo_metadata import metadata_path

PATH = photo_path("mx2026", "synthetic", "v1", "jpg")
RECORD = {"version": 1, "photoPath": PATH,
          "capture": {"value": "2026-07-18T15:42:08", "precision": "second",
                      "utcOffsetMinutes": None, "source": "exif"},
          "location": {"latitude": 0, "longitude": 0, "source": "exif"},
          "place": None, "extractedAt": "2026-12-07T00:00:00Z"}


def absent(code="BlobNotFound"):
    error = ResourceNotFoundError("SYNTHETIC_PRIVATE_MESSAGE")
    error.error_code = code
    return error


@pytest.fixture
def azure():
    blob = Mock(spec=["get_blob_properties", "download_blob", "upload_blob"])
    private = Mock(spec=["get_blob_client"])
    public = Mock(spec=["get_blob_client"])
    public.get_blob_client.return_value = blob
    service = Mock(spec=["get_container_client", "close"])
    service.get_container_client.side_effect = lambda name: public if name == "$web" else private
    config = Config(True, [Library("mx2026", "Synthetic")], "", metadata_enabled=True)
    store = BatchStore(config, service=service)
    store.lease = Mock(spec=["renew", "release"])
    return SimpleNamespace(store=store, blob=blob, private=private, public=public,
                           service=service, config=config)


def configure(a, record=RECORD, raw=None, size=None, etag='"old"'):
    raw = raw if raw is not None else json.dumps(record, separators=(",", ":")).encode()
    a.blob.get_blob_properties.return_value = {"size": len(raw) if size is None else size, "etag": etag}
    a.blob.download_blob.return_value.readall.return_value = raw
    return raw


def test_flag_default_off_and_global_disabled_gate(azure, monkeypatch):
    monkeypatch.delenv("ONEDRIVE_METADATA_ENABLED", raising=False)
    assert Config.from_env().metadata_enabled is False
    for enabled, meta in ((False, True), (True, False)):
        config = Config(enabled, [], "", metadata_enabled=meta)
        store = BatchStore(config, service=azure.service)
        store.lease = azure.store.lease
        azure.public.reset_mock()
        with pytest.raises(PublisherError, match="^metadata_disabled$"):
            store.publish_photo_metadata(PATH, RECORD)
        azure.public.get_blob_client.assert_not_called()


def test_env_flag_strict(monkeypatch):
    monkeypatch.setenv("ONEDRIVE_METADATA_ENABLED", "true")
    assert Config.from_env().metadata_enabled is True
    monkeypatch.setenv("ONEDRIVE_METADATA_ENABLED", "yes")
    with pytest.raises(PublisherError, match="invalid_ONEDRIVE_METADATA_ENABLED"):
        Config.from_env()


def test_bounded_fenced_read_and_exact_derived_path(azure):
    configure(azure)
    assert azure.store.load_photo_metadata(PATH) == RECORD
    azure.public.get_blob_client.assert_called_once_with(metadata_path(PATH))
    azure.blob.download_blob.assert_called_once_with(offset=0, length=4097,
        etag='"old"', match_condition=MatchConditions.IfNotModified)
    azure.blob.upload_blob.assert_not_called()


def test_missing_blob_only_not_missing_container(azure):
    azure.blob.get_blob_properties.side_effect = absent()
    assert azure.store.load_photo_metadata(PATH) is None
    azure.blob.get_blob_properties.side_effect = absent("ContainerNotFound")
    with pytest.raises(ResourceNotFoundError):
        azure.store.load_photo_metadata(PATH)


def test_create_once_and_no_store(azure):
    azure.blob.get_blob_properties.side_effect = absent()
    assert azure.store.publish_photo_metadata(PATH, RECORD) is True
    args = azure.blob.upload_blob.call_args
    assert json.loads(args.args[0]) == RECORD
    assert len(args.args[0]) <= 4096
    assert args.kwargs["overwrite"] is False
    assert args.kwargs["content_settings"].content_type == "application/json"
    assert args.kwargs["content_settings"].cache_control == "no-store"
    azure.private.get_blob_client.assert_called_once_with("publisher-state.json")


def test_equivalent_preserves_existing_extraction_time_and_no_write(azure):
    configure(azure)
    new = dict(RECORD, extractedAt="2026-12-08T00:00:00Z")
    assert azure.store.publish_photo_metadata(PATH, new) is False
    azure.blob.upload_blob.assert_not_called()


def test_changed_record_conditionally_replaces(azure):
    configure(azure)
    new = copy.deepcopy(RECORD)
    new["location"]["latitude"] = 1
    assert azure.store.publish_photo_metadata(PATH, new) is True
    kwargs = azure.blob.upload_blob.call_args.kwargs
    assert kwargs["overwrite"] is True and kwargs["etag"] == '"old"'
    assert kwargs["match_condition"] is MatchConditions.IfNotModified
    assert "lease" not in kwargs  # The primary state lease is not a JSON Blob lease.


def test_etag_conflict_never_retries_unconditionally(azure):
    configure(azure)
    new = copy.deepcopy(RECORD)
    new["location"]["latitude"] = 1
    azure.blob.upload_blob.side_effect = ResourceModifiedError("private etag diagnostics")
    with pytest.raises(ResourceModifiedError):
        azure.store.publish_photo_metadata(PATH, new)
    assert azure.blob.upload_blob.call_count == 1


@pytest.mark.parametrize("raw", [b"{}", b'{"x":1,"x":2}', b"\xff", b"{", b"null"])
def test_invalid_records_not_overwritten(azure, raw):
    configure(azure, raw=raw)
    with pytest.raises(PublisherError):
        azure.store.publish_photo_metadata(PATH, RECORD)
    azure.blob.upload_blob.assert_not_called()


@pytest.mark.parametrize("size", [0, 4097, -1, True, "12", None])
def test_size_bound_before_download(azure, size):
    configure(azure)
    azure.blob.get_blob_properties.return_value["size"] = size
    with pytest.raises(PublisherError):
        azure.store.load_photo_metadata(PATH)
    azure.blob.download_blob.assert_not_called()


def test_photo_record_mismatch_and_foreign_json_paths_before_io(azure):
    foreign = photo_path("fb", "synthetic", "v1", "jpg")
    with pytest.raises(PublisherError):
        azure.store.publish_photo_metadata(foreign, RECORD)
    for path in ("gallery.json", metadata_path(PATH), PATH + "?token=secret", "../state.json"):
        with pytest.raises(PublisherError):
            azure.store.load_photo_metadata(path)
    azure.public.get_blob_client.assert_not_called()


def test_generic_safe_path_still_rejects_sidecars(azure):
    with pytest.raises(PublisherError, match="foreign_blob_path"):
        azure.store.safe_path(metadata_path(PATH))


def test_lease_loss_before_and_during_read(azure):
    azure.store.lost.set()
    with pytest.raises(PublisherError, match="lease_lost"):
        azure.store.publish_photo_metadata(PATH, RECORD)
    azure.public.get_blob_client.assert_not_called()
    azure.store.lost.clear()
    raw = configure(azure)
    def lose():
        azure.store.lost.set()
        return raw
    azure.blob.download_blob.return_value.readall.side_effect = lose
    with pytest.raises(PublisherError, match="lease_lost"):
        azure.store.load_photo_metadata(PATH)
    azure.blob.upload_blob.assert_not_called()


def test_library_view_limits_metadata_to_same_library(azure):
    view = LibraryStore(azure.store, "mx2026")
    other = photo_path("fb", "synthetic", "v1", "jpg")
    with pytest.raises(PublisherError, match="cross_library_metadata"):
        view.load_photo_metadata(other)
    with pytest.raises(PublisherError, match="cross_library_metadata"):
        view.publish_photo_metadata(other, dict(RECORD, photoPath=other))
    azure.public.get_blob_client.assert_not_called()
