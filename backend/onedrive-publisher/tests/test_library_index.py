"""The discovery index is configuration-only and independent of copy progress."""
import copy
import json
from contextlib import contextmanager
from unittest.mock import Mock

import pytest
from azure.core import MatchConditions
from azure.core.exceptions import (HttpResponseError, ResourceExistsError,
                                   ResourceModifiedError, ResourceNotFoundError)

import batch_storage
from batch_storage import LIBRARY_INDEX_BLOB, MAX_LIBRARY_INDEX_BYTES
from config import Config, Library, PublisherError, library_index
from library_sync import COORDINATOR, LibraryStore, run_libraries
from test_batch_storage import azure_store, configure_read, MANIFEST
from test_library_sync import Shared, cfg, seed_all

INDEX = {"version": 1, "libraries": ["spotify", "instagram"]}


def serialized(data=INDEX):
    return json.dumps(data, separators=(",", ":"), sort_keys=True).encode()


def assert_only_index_access(a):
    a.public.get_blob_client.assert_called_once_with("photos/onedrive/libraries.json")
    a.public.list_blobs.assert_not_called()
    a.index.acquire_lease.assert_not_called()
    a.gallery.upload_blob.assert_not_called()
    a.original.upload_blob.assert_not_called()
    a.work.upload_blob.assert_not_called()


@pytest.mark.parametrize("data", [INDEX, {"version": 1, "libraries": []}])
def test_index_creation_is_fixed_create_only_json_no_store(azure_store, data):
    a = azure_store
    a.index.get_blob_properties.side_effect = ResourceNotFoundError("missing")
    a.store.publish_library_index(data)
    a.index.upload_blob.assert_called_once()
    raw = a.index.upload_blob.call_args.args[0]
    assert json.loads(raw) == data and len(raw) <= 4096
    kwargs = a.index.upload_blob.call_args.kwargs
    assert kwargs["overwrite"] is False
    assert "lease" not in kwargs and "etag" not in kwargs
    assert kwargs["content_settings"].content_type == "application/json"
    assert kwargs["content_settings"].cache_control == "no-store"
    a.index.download_blob.assert_not_called()
    assert a.primary.renew.call_count == 3
    assert_only_index_access(a)


@pytest.mark.parametrize("data", [
    {"version": 1, "libraries": ["instagram"]},
    {"version": 1, "libraries": ["instagram", "spotify"]},
    {"version": 1, "libraries": []},
])
def test_index_update_uses_the_same_etag_as_bounded_read(azure_store, data):
    a = azure_store
    configure_read(a.index, serialized(), etag='"previous"')
    a.store.publish_library_index(data)
    a.index.download_blob.assert_called_once_with(
        offset=0, length=4097, etag='"previous"',
        match_condition=MatchConditions.IfNotModified)
    a.index.upload_blob.assert_called_once()
    assert json.loads(a.index.upload_blob.call_args.args[0]) == data
    kwargs = a.index.upload_blob.call_args.kwargs
    assert kwargs["overwrite"] is True and kwargs["etag"] == '"previous"'
    assert kwargs["match_condition"] is MatchConditions.IfNotModified
    assert "lease" not in kwargs
    assert a.primary.renew.call_count == 3
    assert_only_index_access(a)


@pytest.mark.parametrize("raw,data", [
    (serialized(), INDEX),
    (b'{ "version": 1, "libraries": ["spotify", "instagram"] }', INDEX),
    (b'{"version":1,"libraries":[]}', {"version": 1, "libraries": []}),
    (serialized() + b" " * (4096 - len(serialized())), INDEX),
])
def test_equivalent_index_preserves_etag_without_rewriting(azure_store, raw, data):
    a = azure_store
    configure_read(a.index, raw)
    a.store.publish_library_index(data)
    a.index.upload_blob.assert_not_called()
    assert a.primary.renew.call_count == 2
    assert_only_index_access(a)


def test_boolean_version_is_not_mistaken_for_an_unchanged_index(azure_store):
    a = azure_store
    configure_read(a.index, serialized({**INDEX, "version": True}))
    a.store.publish_library_index(INDEX)
    a.index.upload_blob.assert_called_once()
    assert json.loads(a.index.upload_blob.call_args.args[0]) == INDEX


@pytest.mark.parametrize("data", [
    None, [], {}, {**INDEX, "version": True}, {**INDEX, "version": 2},
    {**INDEX, "libraries": "spotify"}, {**INDEX, "libraries": None},
    {**INDEX, "libraries": ["spotify", "spotify"]},
    {**INDEX, "libraries": ["a" * 49]}, {**INDEX, "libraries": [""]},
    {**INDEX, "libraries": [None]}, {**INDEX, "libraries": ["Spotify"]},
    {**INDEX, "libraries": ["../secret"]}, {**INDEX, "libraries": ["safe/path"]},
    {**INDEX, "libraries": ["https://source.test/?token=secret"]},
    {**INDEX, "libraries": [str(i) for i in range(21)]},
    {**INDEX, "paths": ["Secret/Photos"]}, {**INDEX, "updatedAt": "now"},
    {**INDEX, "libraries": [{"id": "spotify", "path": "Secret/Photos"}]},
])
def test_invalid_index_payload_is_rejected_before_any_io(azure_store, data):
    a = azure_store
    with pytest.raises(PublisherError, match="^invalid_library_index$"):
        a.store.publish_library_index(data)
    a.primary.renew.assert_not_called()
    a.public.get_blob_client.assert_not_called()
    a.index.upload_blob.assert_not_called()


def test_output_limit_checked_before_io_and_maximum_config_fits(azure_store, monkeypatch):
    data = library_index([Library(f"{i:02d}" + "a" * 46, "secret") for i in range(20)])
    assert len(serialized(data)) <= MAX_LIBRARY_INDEX_BYTES == 4096
    monkeypatch.setattr(batch_storage, "MAX_LIBRARY_INDEX_BYTES", len(serialized(data)) - 1)
    with pytest.raises(PublisherError, match="^invalid_library_index$"):
        azure_store.store.publish_library_index(data)
    azure_store.primary.renew.assert_not_called()
    azure_store.public.get_blob_client.assert_not_called()


@pytest.mark.parametrize("field,value", [
    ("size", 4097), ("size", -1), ("size", True), ("size", "10"), ("size", None),
    ("etag", None), ("etag", ""), ("etag", 1),
])
def test_existing_index_head_limits_precede_download(azure_store, field, value):
    a = azure_store
    configure_read(a.index, serialized())
    a.index.get_blob_properties.return_value[field] = value
    with pytest.raises(PublisherError, match="^invalid_library_index$"):
        a.store.publish_library_index(INDEX)
    a.index.download_blob.assert_not_called()
    a.index.upload_blob.assert_not_called()


@pytest.mark.parametrize("raw,size", [
    (b"x" * 4097, 4096), (b"{}", 1), ("not-bytes", 9),
    (b"{", 1), (b"\xff", 1), (b'{"version":1,"version":1}', 25),
])
def test_bad_bounded_read_never_overwrites_index(azure_store, raw, size):
    a = azure_store
    configure_read(a.index, raw, size=size)
    with pytest.raises(PublisherError, match="^invalid_library_index$"):
        a.store.publish_library_index(INDEX)
    a.index.upload_blob.assert_not_called()


@pytest.mark.parametrize("stage,error", [
    ("head", HttpResponseError("denied")),
    ("read", ResourceModifiedError("etag raced")),
    ("read", ResourceNotFoundError("deleted after head")),
    ("create", ResourceExistsError("raced creation")),
    ("update", ResourceModifiedError("etag raced")),
    ("update", HttpResponseError("denied")),
])
def test_index_service_conflicts_never_retry_or_fallback_unconditionally(azure_store, stage, error):
    a = azure_store
    configure_read(a.index, serialized({"version": 1, "libraries": []}))
    if stage == "head":
        a.index.get_blob_properties.side_effect = error
    elif stage == "read":
        a.index.download_blob.side_effect = error
    else:
        if stage == "create":
            a.index.get_blob_properties.side_effect = ResourceNotFoundError("missing")
        a.index.upload_blob.side_effect = error
    with pytest.raises(type(error)):
        a.store.publish_library_index(INDEX)
    assert a.index.upload_blob.call_count == (1 if stage in ("create", "update") else 0)
    a.index.acquire_lease.assert_not_called()


@pytest.mark.parametrize("missing", [True, False])
def test_primary_loss_during_head_fences_creation_and_update(azure_store, missing):
    a = azure_store

    def head():
        a.store.lost.set()
        if missing:
            raise ResourceNotFoundError("missing")
        return {"size": len(serialized()), "etag": '"old"'}

    a.index.get_blob_properties.side_effect = head
    with pytest.raises(PublisherError, match="^lease_lost$"):
        a.store.publish_library_index(INDEX)
    a.index.download_blob.assert_not_called()
    a.index.upload_blob.assert_not_called()


@pytest.mark.parametrize("unchanged", [True, False])
def test_primary_loss_during_read_fences_noop_and_update(azure_store, unchanged):
    a = azure_store
    raw = serialized(INDEX if unchanged else {"version": 1, "libraries": []})
    configure_read(a.index, raw)

    def read():
        a.store.lost.set()
        return raw

    a.index.download_blob.return_value.readall.side_effect = read
    with pytest.raises(PublisherError, match="^lease_lost$"):
        a.store.publish_library_index(INDEX)
    a.index.upload_blob.assert_not_called()


@pytest.mark.parametrize("existing", [False, True])
@pytest.mark.parametrize("after_write", [False, True])
def test_primary_renewal_fences_every_index_mutation_and_reports_postwrite_loss(azure_store, existing, after_write):
    a = azure_store
    if existing:
        configure_read(a.index, serialized({"version": 1, "libraries": []}))
    else:
        a.index.get_blob_properties.side_effect = ResourceNotFoundError("missing")
    a.primary.renew.side_effect = [None] * (2 if after_write else 1) + [RuntimeError("lost")]
    with pytest.raises(PublisherError, match="^lease_lost$"):
        a.store.publish_library_index(INDEX)
    assert a.index.upload_blob.call_count == (1 if after_write else 0)
    assert a.store.lost.is_set()


@pytest.mark.parametrize("lost", [False, True])
def test_no_primary_lease_or_already_lost_means_zero_io(azure_store, lost):
    a = azure_store
    if lost:
        a.store.lost.set()
    else:
        a.store.lease = None
    with pytest.raises(PublisherError, match="^lease_lost$"):
        a.store.publish_library_index(INDEX)
    a.primary.renew.assert_not_called()
    a.public.get_blob_client.assert_not_called()


def test_index_does_not_expand_generic_publish_paths_or_library_view(azure_store):
    a = azure_store
    with pytest.raises(PublisherError, match="^unsafe_manifest_name$"):
        a.store.publish(MANIFEST, name=LIBRARY_INDEX_BLOB)
    with pytest.raises(PublisherError, match="^foreign_blob_path$"):
        a.store.safe_path(LIBRARY_INDEX_BLOB)
    with pytest.raises(TypeError):
        a.store.publish_library_index(INDEX, name="arbitrary.json")
    view = LibraryStore(a.store, "spotify")
    with pytest.raises(PublisherError, match="^cross_library_manifest$"):
        view.publish(INDEX)
    a.primary.renew.assert_not_called()
    a.public.get_blob_client.assert_not_called()


def test_projection_is_only_enabled_config_ids_in_config_order():
    libs = [Library("z-last", "Private/Name", enabled=True),
            Library("hidden", "Private/Other", enabled=False),
            Library("a_first", "Secret/Path", enabled=True)]
    assert library_index(libs) == {"version": 1, "libraries": ["z-last", "a_first"]}
    assert library_index([]) == {"version": 1, "libraries": []}


@pytest.mark.parametrize("libs", [
    None, (), [Library("a" * 49, "Private", enabled=False)],
    [Library("Spotify", "Private", enabled=False)],
    [Library("../secret", "Private", enabled=False)],
    [Library(None, "Private", enabled=False)],
    [Library("ok", "Private"), Library("ok", "Other", enabled=False)],
    [Library("ok", "Private", enabled=False), Library("ok", "Other", enabled=False)],
    [Library(str(i), "Private", enabled=False) for i in range(21)],
    [Library("ok", "Private", enabled="false")], [object()],
])
def test_full_configuration_including_disabled_is_validated_before_store_io(libs):
    store = Mock(spec=["publish_library_index", "load_control", "save_control"])
    with pytest.raises(PublisherError, match="^invalid_library_configuration$"):
        run_libraries(store, Config(True, libs, ""))
    assert not store.mock_calls


def test_globally_disabled_guard_precedes_validation_and_all_store_access():
    store = Mock(spec=["publish_library_index", "load_control", "save_control"])
    assert run_libraries(store, Config(False, [Library("../invalid", "private")], "")) == {"status": "disabled"}
    assert not store.mock_calls


@pytest.mark.parametrize("start_new", [False, True])
@pytest.mark.parametrize("libs", [[], [Library("spotify", "Private", enabled=False),
                                       Library("instagram", "Other", enabled=False)]])
def test_empty_index_publication_retains_all_copies_manifests_and_checkpoints(start_new, libs):
    base = Shared()
    seed_all(base)
    for ident in ("spotify", "instagram"):
        LibraryStore(base, ident).ensure_manifest()
    base.controls = {COORDINATOR: {"version": 1, "last_library": "spotify",
                                 "pending_starts": ["spotify"], "known_libraries": ["spotify"]},
                     "publisher-work.json": {"opaque": "retained checkpoint"}}
    before = copy.deepcopy((base.durable, base.controls, base.manifests, base.blobs, base.memory.__dict__))
    engine = Mock()
    assert run_libraries(base, cfg(libs), start_new=start_new, engine=engine) == {"status": "idle"}
    assert base.library_index == {"version": 1, "libraries": []}
    assert (base.durable, base.controls, base.manifests, base.blobs, base.memory.__dict__) == before
    assert base.control_reads == []
    engine.assert_not_called()


def test_removed_disabled_libraries_disappear_from_index_not_from_retained_state():
    base = Shared()
    seed_all(base)
    before = copy.deepcopy(base.durable)
    libs = [Library("instagram", "Private"), Library("spotify", "Other", enabled=False),
            Library("new", "Secret/Path")]

    def engine(*_args, **_kw):
        assert base.library_index == {"version": 1, "libraries": ["instagram", "new"]}
        return {"status": "deferred"}

    assert run_libraries(base, cfg(libs, progressive=True), engine=engine, clock=lambda: 0)["status"] == "deferred"
    assert base.durable == before
    assert "publisher-work.json" not in base.control_reads
    # Removing the disabled entry entirely has the same public projection.
    run_libraries(base, cfg([libs[0], libs[2]]), start_new=False, engine=engine, clock=lambda: 0)
    assert base.library_index == {"version": 1, "libraries": ["instagram", "new"]}


def test_continuation_idle_still_refreshes_index_before_reading_controls():
    base = Shared()
    base.controls[COORDINATOR] = {"version": 1, "last_library": "spotify", "pending_starts": [],
                                  "known_libraries": ["spotify", "instagram"]}
    base.library_index = {"version": 1, "libraries": ["removed"]}
    old_read = base.load_control

    def read(*args, **kwargs):
        assert base.library_index == INDEX
        return old_read(*args, **kwargs)

    base.load_control = read
    engine = Mock()
    assert run_libraries(base, cfg(), start_new=False, engine=engine, clock=lambda: 0) == {"status": "idle"}
    engine.assert_not_called()
    assert base.index_publications == [INDEX]


def test_index_is_refreshed_even_when_coordinator_defers_before_copy_engine():
    base = Shared()
    engine = Mock()
    assert run_libraries(base, cfg(progressive=True), engine=engine, clock=lambda: 0, deadline=0) == {"status": "deferred"}
    assert base.index_publications == [INDEX]
    engine.assert_not_called()


def test_index_failure_stops_before_coordinator_engine_or_state_mutation():
    base = Shared()
    before = copy.deepcopy((base.durable, base.controls, base.manifests, base.blobs))
    base.publish_library_index = Mock(side_effect=ResourceModifiedError("raced"))
    engine = Mock()
    with pytest.raises(ResourceModifiedError):
        run_libraries(base, cfg(), engine=engine)
    assert (base.durable, base.controls, base.manifests, base.blobs) == before
    assert base.control_reads == []
    engine.assert_not_called()


@pytest.mark.parametrize("method", ["onedrive_publisher", "onedrive_continuation"])
@pytest.mark.parametrize("raw", ["[]", '[{"id":"spotify","path":"Private/Photos","enabled":false}]'])
def test_enabled_timers_publish_empty_index_only_inside_won_primary_lease(monkeypatch, method, raw):
    import function_app
    store = Mock(spec=["locked", "publish_library_index", "close"])
    held = False

    @contextmanager
    def locked():
        nonlocal held
        held = True
        yield store
        held = False

    def publish(data):
        assert held
        assert data == {"version": 1, "libraries": []}

    store.locked.side_effect = locked
    store.publish_library_index.side_effect = publish
    monkeypatch.setattr(function_app, "BlobStore", lambda _: store)
    monkeypatch.setenv("ONEDRIVE_SYNC_ENABLED", "true")
    monkeypatch.setenv("ONEDRIVE_LIBRARIES", raw)
    getattr(function_app, method)(Mock())
    store.publish_library_index.assert_called_once_with({"version": 1, "libraries": []})
    store.close.assert_called_once()


@pytest.mark.parametrize("method", ["onedrive_publisher", "onedrive_continuation"])
def test_lease_losing_timer_never_attempts_index_publication(monkeypatch, method):
    import function_app
    store = Mock(spec=["locked", "publish_library_index", "close"])
    error = HttpResponseError("private details")
    error.status_code = 409
    store.locked.side_effect = error
    monkeypatch.setattr(function_app, "BlobStore", lambda _: store)
    monkeypatch.setenv("ONEDRIVE_SYNC_ENABLED", "true")
    getattr(function_app, method)(Mock())
    store.publish_library_index.assert_not_called()
    store.close.assert_called_once()


@pytest.mark.parametrize("method", ["onedrive_publisher", "onedrive_continuation"])
@pytest.mark.parametrize("rows", [
    [{"id": "a" * 49, "path": "Private", "enabled": False}],
    [{"id": "ok", "path": "Private"}, {"id": "ok", "path": "Other", "enabled": False}],
    [{"id": str(i), "path": "Private", "enabled": False} for i in range(21)],
])
def test_invalid_disabled_entries_in_environment_prevent_even_store_factory(monkeypatch, method, rows):
    import function_app
    factory = Mock()
    monkeypatch.setattr(function_app, "BlobStore", factory)
    monkeypatch.setenv("ONEDRIVE_SYNC_ENABLED", "true")
    monkeypatch.setenv("ONEDRIVE_LIBRARIES", json.dumps(rows))
    getattr(function_app, method)(Mock())
    factory.assert_not_called()
