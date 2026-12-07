"""Offline integration in the unchanged native resumable engine, synthetic EXIF."""
import copy
from io import BytesIO

import pytest
from PIL import Image

import resumable
from config import PublisherError
from test_resumable import BatchMemory, Clock, Pages, auth_offline, config, page, path, row, run


class MetadataMemory(BatchMemory):
    def __init__(self):
        super().__init__()
        self.sidecars = {}
        self.metadata_loads = []
        self.metadata_uploads = []
        self.metadata_error = None

    def load_photo_metadata(self, name):
        self.metadata_loads.append(name)
        if self.metadata_error:
            raise self.metadata_error
        return copy.deepcopy(self.sidecars.get(name))

    def publish_photo_metadata(self, name, value):
        assert name in self.blobs  # Never expose metadata for an unverified photo copy.
        assert value["photoPath"] == name
        self.metadata_uploads.append(name)
        self.sidecars[name] = copy.deepcopy(value)
        return True


class MetadataPages(Pages):
    def __init__(self, sources, data, **kwargs):
        super().__init__([page(sources)], **kwargs)
        self.data = data
        self.last_photo_metadata = {"photo": {}, "location": {}}

    def download(self, source, ext):
        super().download(source, ext)
        return self.data


@pytest.fixture
def image():
    buf = BytesIO()
    exif = Image.Exif()
    exif[36867] = "2026:07:18 15:42:08"
    Image.new("RGB", (24, 16), (100, 50, 150)).save(buf, "JPEG", exif=exif)
    return buf.getvalue()


def source(data, ident="synthetic", tag="v1"):
    result = row(ident, tag)
    result["size"] = len(data)
    return result


def test_disabled_flags_have_zero_metadata_io(image):
    batch = MetadataMemory()
    src = source(image)
    assert run(batch, MetadataPages([src], image), config())["status"] == "ok"
    assert batch.metadata_loads == batch.metadata_uploads == []
    graph = MetadataPages([src], image)
    assert run(batch, graph, config(enabled=False, metadata_enabled=True)) == {"status": "disabled"}
    assert graph.downloads == [] and batch.metadata_loads == []


def test_new_photo_capture_extracted_and_manifest_unchanged(image):
    batch = MetadataMemory()
    src = source(image)
    result = run(batch, MetadataPages([src], image), config(metadata_enabled=True))
    assert result["status"] == "ok" and result["metadata_written"] == 1
    name = path(src)
    assert batch.blobs[name] == image
    assert batch.sidecars[name]["capture"]["value"] == "2026-07-18T15:42:08"
    assert batch.sidecars[name]["capture"]["utcOffsetMinutes"] is None
    assert set(batch.public_manifest) == {"version", "images", "updatedAt"}
    assert batch.public_manifest["images"] == [name]


def test_existing_image_backfill_never_uploads_or_converts(image, monkeypatch):
    batch = MetadataMemory()
    src = source(image)
    assert run(batch, MetadataPages([src], image))["status"] == "ok"
    uploads = list(batch.uploads)
    monkeypatch.setattr(resumable, "web_content", lambda *a: pytest.fail("Backfill cannot convert"))
    graph = MetadataPages([src], image)
    result = run(batch, graph, config(metadata_enabled=True))
    assert result["status"] == "unchanged" and result["metadata_written"] == 1
    assert graph.downloads == [src["id"]] and batch.uploads == uploads
    graph = MetadataPages([src], image)
    result = run(batch, graph, config(metadata_enabled=True))
    assert result["metadata_written"] == 0 and graph.downloads == []
    assert batch.uploads == uploads and len(batch.metadata_uploads) == 1


def test_missing_exif_is_complete_null_not_pending(image):
    buf = BytesIO()
    Image.new("RGB", (16, 12)).save(buf, "JPEG")
    data = buf.getvalue()
    batch = MetadataMemory()
    src = source(data)
    assert run(batch, MetadataPages([src], data), config(metadata_enabled=True))["metadata_written"] == 1
    value = batch.sidecars[path(src)]
    assert value["capture"] is None and value["location"] is None


def test_metadata_error_does_not_block_new_photo_and_retries_next_scan(image):
    batch = MetadataMemory()
    src = source(image)
    batch.metadata_error = RuntimeError("secret GPS and token must not reach summary")
    result = run(batch, MetadataPages([src], image), config(metadata_enabled=True))
    assert result["status"] == "ok" and result["metadata_errors"] == 1
    assert path(src) in batch.blobs and batch.sidecars == {}
    assert "secret" not in str(result)
    batch.metadata_error = None
    graph = MetadataPages([src], image)
    result = run(batch, graph, config(metadata_enabled=True))
    assert result["status"] == "unchanged" and result["metadata_written"] == 1
    assert len(batch.uploads) == 1


def test_changed_version_has_separate_sidecar(image):
    batch = MetadataMemory()
    first, second = source(image), source(image, tag="v2")
    assert run(batch, MetadataPages([first], image), config(metadata_enabled=True))["status"] == "ok"
    assert run(batch, MetadataPages([second], image), config(metadata_enabled=True))["status"] == "ok"
    assert path(first) != path(second)
    assert batch.sidecars[path(second)]["photoPath"] == path(second)
    assert batch.public_manifest["images"] == [path(second)]


def test_lease_loss_is_not_swallowed_as_optional_metadata_error(image):
    batch = MetadataMemory()
    src = source(image)
    batch.metadata_error = PublisherError("lease_lost")
    result = run(batch, MetadataPages([src], image), config(metadata_enabled=True))
    assert result["status"] == "failed" and batch.blobs == {}


def test_backfill_deadline_reuses_durable_cursor_no_image_upload(image):
    batch = MetadataMemory()
    sources = [source(image, ident=f"synthetic-{index}") for index in range(4)]
    assert run(batch, MetadataPages(sources, image))["status"] == "ok"
    uploads = list(batch.uploads)
    clock = Clock()
    graph = MetadataPages(sources, image, clock=clock, download_cost=70)
    result = run(batch, graph, config(metadata_enabled=True), clock=clock)
    assert result["status"] == "deferred"
    assert batch.control["job"] is not None and batch.uploads == uploads
    done = set(batch.sidecars)
    assert done
    graph2 = MetadataPages(sources, image)
    result = run(batch, graph2, config(metadata_enabled=True), start_new=False)
    assert result["status"] == "unchanged"
    assert len(batch.sidecars) == len(sources) and batch.uploads == uploads
    assert not done.intersection({path(src) for src in sources if src["id"] in graph2.downloads})


def test_complete_graph_metadata_backfill_avoids_original_download(image):
    batch = MetadataMemory()
    src = source(image)
    assert run(batch, MetadataPages([src], image))["status"] == "ok"
    graph = MetadataPages([src], image)
    graph.photo_facets = lambda row: {
        "photo": {"takenDateTime": "2026-07-18T15:42:08.1234567-06:00"},
        "location": {"latitude": 0, "longitude": 0}}
    graph.download = lambda *a: pytest.fail("Complete Graph fields need no original read")
    result = run(batch, graph, config(metadata_enabled=True))
    assert result["status"] == "unchanged" and result["metadata_written"] == 1
    assert batch.sidecars[path(src)]["capture"]["source"] == "onedrive-photo"
    assert batch.sidecars[path(src)]["capture"]["value"].endswith(".1234567")
    assert len(batch.uploads) == 1


def test_heic_metadata_is_extracted_before_conversion_clears_exif():
    from pillow_heif import register_heif_opener
    register_heif_opener()
    exif = Image.Exif()
    exif[36867] = "2026:07:18 15:42:08"
    exif[36881] = "-06:00"
    buf = BytesIO()
    Image.new("RGB", (24, 16), (100, 50, 150)).save(buf, "HEIF", exif=exif)
    data = buf.getvalue()
    src = source(data)
    src["ext"] = "heic"
    src["file"] = {"mimeType": "image/heic"}
    batch = MetadataMemory()
    result = run(batch, MetadataPages([src], data), config(metadata_enabled=True))
    assert result["status"] == "ok" and result["metadata_written"] == 1
    name = path(src)
    assert name.endswith(".jpg") and batch.blobs[name].startswith(b"\xff\xd8\xff")
    assert batch.sidecars[name]["capture"]["value"] == "2026-07-18T15:42:08"
    assert batch.sidecars[name]["capture"]["utcOffsetMinutes"] == -360
    with Image.open(BytesIO(batch.blobs[name])) as jpeg:
        assert not jpeg.getexif()
