"""Synthetic fixtures only: metadata tests never read files or call services."""
import copy
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from unittest.mock import MagicMock
import warnings
import zlib

from PIL import Image, PngImagePlugin
from PIL.TiffImagePlugin import IFDRational
import pillow_heif
import pytest

from config import PublisherError
import photo_metadata as metadata

PATH = "photos/onedrive/mx2026/" + "a1" * 32 + ".jpg"
NOW = "2026-12-07T08:00:00Z"


def record(**updates):
    result = {"version": 1, "photoPath": PATH, "capture": None, "location": None,
              "place": None, "extractedAt": NOW}
    result.update(updates)
    return result


def capture(value="2026-07-18T15:42:08", precision="second", offset=None, source="exif"):
    return {"value": value, "precision": precision, "utcOffsetMinutes": offset, "source": source}


def location(latitude=0, longitude=0, source="exif"):
    return {"latitude": latitude, "longitude": longitude, "source": source}


def original_tags(date="2026:07:18 15:42:08", offset=None, subsecond=None):
    tags = {36867: date}
    if offset is not None:
        tags[36881] = offset
    if subsecond is not None:
        tags[37521] = subsecond
    return tags


def gps(lat=(20, 7, 30), lon=(99, 7, 30), lat_ref="N", lon_ref="W"):
    return {1: lat_ref, 2: tuple(IFDRational(v) for v in lat),
            3: lon_ref, 4: tuple(IFDRational(v) for v in lon)}


def image_bytes(ext="jpg", original=None, coordinates=None, root=None):
    exif = Image.Exif()
    if original is not None:
        exif[34665] = original
    if coordinates is not None:
        exif[34853] = coordinates
    for tag, value in (root or {}).items():
        exif[tag] = value
    kwargs = {"exif": exif.tobytes()} if exif else {}
    formats = {"jpg": "JPEG", "png": "PNG", "heic": "HEIF", "heif": "HEIF",
               "webp": "WEBP", "gif": "GIF", "avif": "AVIF"}
    with Image.new("RGB", (32, 24), (25, 70, 110)) as image, BytesIO() as output:
        image.save(output, format=formats[ext], **kwargs)
        return output.getvalue()


def extract(content, ext="jpg", graph=None, **kwargs):
    return metadata.extract_metadata(content, ext, PATH, graph_item=graph,
                                     extracted_at=kwargs.pop("extracted_at", NOW), **kwargs)


@pytest.mark.parametrize("ext", ["jpg", "jpeg", "png", "webp", "gif", "avif"])
def test_derives_only_metadata_sibling_and_public_extensions(ext):
    path = PATH.rsplit(".", 1)[0] + "." + ext
    assert metadata.metadata_path(path) == path.rsplit("/", 1)[0] + "/metadata/" + path.rsplit("/", 1)[1] + ".json"
    assert metadata.validate_metadata(record(photoPath=path), path)["photoPath"] == path


@pytest.mark.parametrize("path", [None, 1, "", PATH.upper(), PATH.replace("a1" * 32, "a" * 63),
    PATH.replace("a1" * 32, "g" * 64), PATH.replace("mx2026", "../mx2026"),
    PATH.replace("mx2026", "MX2026"), PATH.replace("mx2026", "x" * 49),
    PATH.replace("/mx2026/", "/mx2026/metadata/"), PATH.replace("/mx2026/", "/mx2026//"),
    "/" + PATH, PATH + ".json", PATH + "?token=private", PATH + "\n", PATH + "\x00",
    PATH.replace("/", "\\"), PATH[:-3] + "heic", PATH[:-3] + "svg", PATH[:-3] + "JPG"])
def test_invalid_photo_paths_rejected(path):
    with pytest.raises(PublisherError, match="^unsafe_metadata_path$"):
        metadata.metadata_path(path)
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(photoPath=path))


def test_exact_association_and_no_mutation():
    rec = record(capture=capture(), location=location())
    before = copy.deepcopy(rec)
    assert metadata.validate_metadata(rec, PATH) is rec
    assert rec == before
    with pytest.raises(PublisherError, match="^metadata_photo_mismatch$"):
        metadata.validate_metadata(rec, PATH.replace("mx2026", "other"))
    with pytest.raises(PublisherError):
        metadata.validate_metadata(rec, "../../arbitrary.json")


@pytest.mark.parametrize("change", [{"version": True}, {"version": 1.0}, {"version": 2},
    {"place": {}}, {"place": "City"}, {"extra": None}, {"capture": {}}, {"location": {}},
    {"capture": "unknown"}, {"location": [0, 0]}, {"extractedAt": None}])
def test_strict_v1_schema(change):
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(**change))


@pytest.mark.parametrize("key", ["version", "photoPath", "capture", "location", "place", "extractedAt"])
def test_all_top_level_keys_required(key):
    rec = record()
    del rec[key]
    with pytest.raises(PublisherError):
        metadata.validate_metadata(rec)


@pytest.mark.parametrize("field,valid", [("capture", capture()), ("location", location())])
def test_nested_keys_exact(field, valid):
    for key in valid:
        nested = dict(valid)
        del nested[key]
        with pytest.raises(PublisherError):
            metadata.validate_metadata(record(**{field: nested}))
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(**{field: dict(valid, private="discard me")}))


@pytest.mark.parametrize("value,precision", [("2024-02-29", "date"), ("2026-07-18T15:42", "minute"),
    ("2026-07-18T15:42:08", "second"), ("2026-07-18T15:42:08.0012300", "second"),
    ("0001-01-01T00:00:00.123456789", "second")])
def test_valid_calendar_precision_and_fraction_preserved(value, precision):
    rec = record(capture=capture(value, precision))
    assert json.loads(metadata.encode_metadata(rec))["capture"]["value"] == value


@pytest.mark.parametrize("value,precision", [("2026-02-29", "date"), ("2024-02-30", "date"),
    ("0000-01-01", "date"), ("2026-13-01", "date"), ("2026-00-01", "date"),
    ("2026-01-00", "date"), ("2026-01-01T24:00", "minute"),
    ("2026-01-01T23:60", "minute"), ("2026-01-01T23:59:60", "second"),
    ("2026-01-01T00:00:00Z", "second"), ("2026-01-01T00:00:00+01:00", "second"),
    ("2026-01-01T00:00:00.", "second"), ("2026-01-01T00:00:00.1234567890", "second"),
    ("2026-01-01 00:00:00", "second"), ("2026-01-01", "second"),
    ("2026-01-01T00:00:00", "minute"), ("", "date")])
def test_invalid_capture_calendar_or_precision(value, precision):
    with pytest.raises(PublisherError, match="^invalid_photo_metadata$"):
        metadata.validate_metadata(record(capture=capture(value, precision)))


@pytest.mark.parametrize("offset", [None, 0, -360, 330, -1439, 1439])
def test_offsets_are_explicit_integer_minutes(offset):
    assert metadata.validate_metadata(record(capture=capture(offset=offset)))["capture"]["utcOffsetMinutes"] == offset


@pytest.mark.parametrize("offset", [True, False, 1.0, "0", 1440, -1440, float("nan")])
def test_invalid_offsets(offset):
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(capture=capture(offset=offset)))


def test_date_only_has_no_offset_and_sources_are_allowlisted():
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(capture=capture("2026-01-01", "date", 0)))
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(capture=capture(source="file-modified")))
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(location=location(source="onedrive-photo")))


@pytest.mark.parametrize("lat,lon", [(0, 0), (-0.0, 0.0), (90, 180), (-90, -180), (20.1, -99.2)])
def test_coordinate_pairs_finite_and_zero_valid(lat, lon):
    assert metadata.validate_metadata(record(location=location(lat, lon)))["location"] == location(lat, lon)


@pytest.mark.parametrize("lat,lon", [(True, 0), (0, False), (None, 0), (0, None), ("1", 2),
    (float("nan"), 0), (0, float("inf")), (float("-inf"), 0), (90.00001, 0),
    (-90.00001, 0), (0, 180.00001), (0, -180.00001), (10 ** 400, 0)])
def test_invalid_coordinates(lat, lon):
    with pytest.raises(PublisherError, match="^invalid_photo_metadata$"):
        metadata.validate_metadata(record(location=location(lat, lon)))


@pytest.mark.parametrize("value", [NOW, "2024-02-29T23:59:59.000001Z", "2026-12-07T08:00:00+00:00"])
def test_extracted_at_valid_utc(value):
    metadata.validate_metadata(record(extractedAt=value))


@pytest.mark.parametrize("value", ["2026-12-07", "2026-12-07T08:00Z", "2026-12-07T08:00:00",
    "2026-12-07T08:00:00-00:00", "2026-12-07T08:00:00+01:00", "2026-02-29T08:00:00Z",
    "2026-12-07T24:00:00Z", "2026-12-07T08:00:00z", "2026-12-07T08:00:00Z\n"])
def test_extracted_at_rejects_unknown_non_utc_and_invalid_calendar(value):
    with pytest.raises(PublisherError):
        metadata.validate_metadata(record(extractedAt=value))


def test_serialization_deterministic_bounded_utf8(monkeypatch):
    assert metadata.MAX_METADATA_BYTES == 4096
    rec = record(capture=capture(), location=location())
    payload = metadata.encode_metadata(rec)
    assert isinstance(payload, bytes) and len(payload) <= 4096
    assert json.loads(payload.decode("utf-8")) == rec
    assert metadata.encode_metadata(dict(reversed(list(rec.items())))) == payload
    monkeypatch.setattr(metadata, "MAX_METADATA_BYTES", len(payload))
    assert metadata.encode_metadata(rec) == payload
    monkeypatch.setattr(metadata, "MAX_METADATA_BYTES", len(payload) - 1)
    with pytest.raises(PublisherError, match="^metadata_size_bound$"):
        metadata.validate_metadata(rec)
    with pytest.raises(PublisherError, match="^metadata_size_bound$"):
        metadata.encode_metadata(rec)


def test_large_invalid_record_never_encoded():
    with pytest.raises(PublisherError):
        metadata.encode_metadata(record(place="x" * 5000))
    with pytest.raises(PublisherError):
        metadata.encode_metadata(record(capture=capture("x" * 5000)))


@pytest.mark.parametrize("ext", ["jpg", "png", "webp", "gif", "avif", "heic", "heif"])
def test_absence_of_exif_is_a_successful_null_record(ext):
    assert extract(image_bytes(ext), ext) == record()


@pytest.mark.parametrize("offset,expected", [(None, None), ("+05:30", 330), ("-06:00", -360),
    ("+00:00", 0), ("-00:00", None), ("+23:59", 1439), ("+24:00", None),
    ("bad", None), ("+01:60", None)])
def test_original_capture_offset_not_guessed(offset, expected):
    rec = extract(image_bytes(original=original_tags(offset=offset), coordinates=gps()))
    assert rec["capture"] == capture(offset=expected)
    assert rec["location"]["longitude"] < 0


@pytest.mark.parametrize("date,precision,value", [("2024:02:29", "date", "2024-02-29"),
    ("2026:07:18 15:42", "minute", "2026-07-18T15:42"),
    ("2026:07:18 15:42:08", "second", "2026-07-18T15:42:08")])
def test_exif_precision_not_invented(date, precision, value):
    rec = extract(image_bytes(original=original_tags(date, "+05:30")))
    assert rec["capture"] == capture(value, precision, None if precision == "date" else 330)


@pytest.mark.parametrize("fraction,expected", [("000123", ".000123"), ("123456789", ".123456789"),
    (" 1200\x00", ".1200"), ("1234567890", ""), ("bad", ""), ("", "")])
def test_exif_original_subseconds_preserved_without_rounding(fraction, expected):
    rec = extract(image_bytes(original=original_tags(subsecond=fraction)))
    assert rec["capture"]["value"] == "2026-07-18T15:42:08" + expected


def test_no_file_modified_digitized_or_technical_date_as_capture():
    content = image_bytes(root={306: "2026:01:01 01:01:01"}, original={36868: "2026:02:02 02:02:02"})
    graph = {"createdDateTime": NOW, "lastModifiedDateTime": NOW,
             "fileSystemInfo": {"createdDateTime": NOW, "lastModifiedDateTime": NOW}}
    assert extract(content, graph=graph) == record()


def test_exif_direct_original_tags_are_supported():
    content = image_bytes(root=original_tags(offset="-03:30", subsecond="0123"))
    assert extract(content)["capture"] == capture("2026-07-18T15:42:08.0123", offset=-210)


@pytest.mark.parametrize("lat_ref,lon_ref,signs", [("N", "E", (1, 1)), ("S", "W", (-1, -1)),
    ("N", "W", (1, -1)), ("S", "E", (-1, 1))])
def test_gps_rational_dms_signs(lat_ref, lon_ref, signs):
    rec = extract(image_bytes(coordinates=gps(lat_ref=lat_ref, lon_ref=lon_ref)))
    assert rec["location"]["latitude"] == pytest.approx(signs[0] * 20.125)
    assert rec["location"]["longitude"] == pytest.approx(signs[1] * 99.125)
    assert rec["location"]["source"] == "exif"


@pytest.mark.parametrize("lat,lon", [((0, 0, 0), (0, 0, 0)), ((90, 0, 0), (180, 0, 0))])
def test_gps_zero_and_exact_boundaries(lat, lon):
    rec = extract(image_bytes(coordinates=gps(lat, lon, lon_ref="E")))
    assert rec["location"] == location(float(lat[0]), float(lon[0]))


@pytest.mark.parametrize("coordinates", [{1: "N", 2: (0, 0, 0)}, {1: "Q", 2: (0, 0, 0), 3: "E", 4: (0, 0, 0)},
    {1: "N", 2: (91, 0, 0), 3: "E", 4: (0, 0, 0)},
    {1: "N", 2: (90, 0, 1), 3: "E", 4: (0, 0, 0)},
    {1: "N", 2: (0, 60, 0), 3: "E", 4: (0, 0, 0)},
    {1: "N", 2: (0, 0, 60), 3: "E", 4: (0, 0, 0)}])
def test_invalid_exif_gps_can_fall_back_to_graph(coordinates):
    rec = extract(image_bytes(coordinates=coordinates), graph={"location": {"latitude": 0, "longitude": 0}})
    assert rec["location"] == location(source="onedrive-location")


@pytest.mark.parametrize("part", [True, False, float("nan"), float("inf"), -1, "0", IFDRational(0, 0)])
def test_dms_invalid_numeric_values_are_absent_not_zero(part):
    assert metadata._exif_location({1: "N", 2: (part, 0, 0), 3: "E", 4: (0, 0, 0)}) is None


@pytest.mark.parametrize("raw,value,precision,offset", [("2026-07-18T15:42:08Z", "2026-07-18T15:42:08", "second", 0),
    ("2026-07-18T15:42:08.1234567+05:30", "2026-07-18T15:42:08.1234567", "second", 330),
    ("2026-07-18T15:42:08-06:00", "2026-07-18T15:42:08", "second", -360),
    ("2026-07-18T15:42:08-00:00", "2026-07-18T15:42:08", "second", None),
    ("2026-07-18T15:42", "2026-07-18T15:42", "minute", None),
    ("2026-07-18", "2026-07-18", "date", None),
    ("2026-07-18T15:42:08", "2026-07-18T15:42:08", "second", None)])
def test_graph_fallback_preserves_declared_local_time_and_offset(raw, value, precision, offset):
    rec = extract(image_bytes(), graph={"photo": {"takenDateTime": raw}})
    assert rec["capture"] == capture(value, precision, offset, "onedrive-photo")


@pytest.mark.parametrize("raw", [None, 123, "", "2026-02-29T00:00:00Z", "2026-07-18Z",
    "2026-07-18T15:42:08+24:00", "2026-07-18T15:42:08+01:60", "private URL",
    "2026-07-18T24:00:00Z", "2026-07-18T15:42:08.1234567890Z"])
def test_invalid_graph_capture_is_null(raw):
    assert extract(image_bytes(), graph={"photo": {"takenDateTime": raw}})["capture"] is None


@pytest.mark.parametrize("coordinates", [{"latitude": True, "longitude": 0}, {"latitude": 0},
    {"longitude": 0}, {"latitude": "0", "longitude": 0}, {"latitude": float("nan"), "longitude": 0},
    {"latitude": 0, "longitude": float("inf")}, {"latitude": 91, "longitude": 0}])
def test_invalid_graph_location_is_null(coordinates):
    assert extract(image_bytes(), graph={"location": coordinates})["location"] is None


def test_valid_exif_wins_and_fallback_is_independent_per_field():
    graph = {"photo": {"takenDateTime": "2024-01-01T01:02:03Z"},
             "location": {"latitude": 0, "longitude": 0, "altitude": 500}}
    rec = extract(image_bytes(original=original_tags(), coordinates=gps()), graph=graph)
    assert rec["capture"] == capture()  # Does not borrow Graph's known UTC offset.
    assert rec["location"]["source"] == "exif"
    rec = extract(image_bytes(original=original_tags("2026:02:29 15:42:08"), coordinates=gps()), graph=graph)
    assert rec["capture"]["source"] == "onedrive-photo"
    assert rec["location"]["source"] == "exif"
    rec = extract(image_bytes(original=original_tags()), graph=graph)
    assert rec["capture"]["source"] == "exif"
    assert rec["location"] == location(source="onedrive-location")


def test_explicit_graph_only_mode_never_opens_image(monkeypatch):
    opener = MagicMock(side_effect=AssertionError("No original supplied"))
    monkeypatch.setattr(metadata.Image, "open", opener)
    rec = extract(None, graph={"photo": {"takenDateTime": "2026-07-18T15:42:08Z"},
                               "location": {"latitude": 0, "longitude": 0}})
    assert rec["capture"]["source"] == "onedrive-photo"
    assert rec["location"] == location(source="onedrive-location")
    opener.assert_not_called()


@pytest.mark.parametrize("ext", ["heic", "heif", ".HEIC"])
def test_real_heif_original_exif_before_rgb_conversion(ext, monkeypatch):
    content = image_bytes("heic", original=original_tags(offset="-06:00", subsecond="000123"), coordinates=gps())
    expected = capture("2026-07-18T15:42:08.000123", offset=-360)
    def forbidden(*args, **kwargs):
        pytest.fail("Metadata extraction must not decode HEIF or convert RGB")
    with monkeypatch.context() as patch:
        patch.setattr(pillow_heif.heif.HeifImage, "load", forbidden)
        patch.setattr(metadata.Image.Image, "convert", forbidden)
        rec = extract(content, ext)
    assert rec["capture"] == expected
    assert rec["location"]["source"] == "exif"
    assert rec["photoPath"].endswith(".jpg")
    from image_conversion import web_content
    assert extract(web_content(content, "heic"))["capture"] is None


def test_heif_primary_not_first_or_auxiliary_is_metadata_source(monkeypatch):
    first = Image.Exif()
    first[34665] = original_tags("2024:01:01 01:01:01")
    primary = Image.Exif()
    primary[34665] = original_tags(offset="+09:30")
    with Image.new("RGB", (32, 24), "red") as one, Image.new("RGB", (24, 32), "blue") as two, BytesIO() as output:
        one.info["exif"] = first.tobytes()
        two.info["exif"] = primary.tobytes()
        one.save(output, format="HEIF", save_all=True, append_images=[two], primary_index=1)
        content = output.getvalue()
    def forbidden(*args, **kwargs):
        pytest.fail("No HEIF frame may be pixel-decoded")
    monkeypatch.setattr(pillow_heif.heif.HeifImage, "load", forbidden)
    monkeypatch.setattr(pillow_heif.heif.HeifThumbnail, "load", forbidden)
    monkeypatch.setattr(pillow_heif.heif.HeifAuxImage, "load", forbidden)
    monkeypatch.setattr(pillow_heif.heif.HeifDepthImage, "load", forbidden)
    assert extract(content, "heic")["capture"] == capture(offset=570)


@pytest.mark.parametrize("ext", ["jpg", "png", "webp", "avif"])
def test_raster_metadata_does_not_load_or_convert_pixels(ext, monkeypatch):
    content = image_bytes(ext, original=original_tags())
    def forbidden(*args, **kwargs):
        pytest.fail("Metadata must not load pixels")
    monkeypatch.setattr(metadata.Image.Image, "load", forbidden)
    monkeypatch.setattr(metadata.Image.Image, "convert", forbidden)
    monkeypatch.setattr(PngImagePlugin.PngImageFile, "load", forbidden)
    assert extract(content, ext)["capture"] == capture()


def png_chunk(kind, data):
    return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(data, zlib.crc32(kind)).to_bytes(4, "big")


def test_png_exif_after_idat_without_pixel_load(monkeypatch):
    content = image_bytes("png")
    exif = Image.Exif()
    exif[34665] = original_tags(offset="+05:45")
    content = content[:-12] + png_chunk(b"eXIf", exif.tobytes()[6:]) + content[-12:]
    monkeypatch.setattr(PngImagePlugin.PngImageFile, "load", lambda *args: pytest.fail("Must scan chunks only"))
    assert extract(content, "png")["capture"] == capture(offset=345)


@pytest.mark.parametrize("content,ext", [(b"", "jpg"), (b"private filename token", "jpg"),
    (b"\0\0\0\x18ftypheic", "heic"), (b"\x89PNG\r\n\x1a\n", "png")])
def test_unreadable_original_not_hidden_by_valid_graph(content, ext):
    with pytest.raises(PublisherError, match="^metadata_extraction_error$") as error:
        extract(content, ext, graph={"photo": {"takenDateTime": NOW}})
    assert error.value.__suppress_context__


def test_wrong_original_format_is_read_failure():
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(image_bytes("png"), "heic")


@pytest.mark.parametrize("raw", [b"", b"Exif\x00\x00private", b"Exif\x00\x00II\x2a\x00\xff\xff\xff\x7f"])
def test_corrupt_exif_not_successful_absence(raw):
    with Image.new("RGB", (32, 24)) as image, BytesIO() as output:
        image.save(output, "JPEG", exif=raw if raw else b"Exif\x00\x00")
        content = output.getvalue()
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(content, graph={"photo": {"takenDateTime": NOW}})


def test_png_corrupt_metadata_crc_or_truncated_chunk_is_failure():
    content = image_bytes("png")
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(content[:-5], "png")
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(content[:-12] + png_chunk(b"eXIf", b"bad")[:-1] + b"x" + content[-12:], "png")


def mock_image(monkeypatch, size=(32, 24), raw=None):
    image = MagicMock()
    image.width, image.height = size
    image.info = {} if raw is None else {"exif": raw}
    image.__enter__.return_value = image
    opener = MagicMock(return_value=image)
    monkeypatch.setattr(metadata.Image, "open", opener)
    return image, opener


def test_fixed_byte_and_pixel_limits():
    assert metadata.MAX_IMAGE_BYTES == 50 * 1024 * 1024
    assert metadata.MAX_IMAGE_PIXELS == 60_000_000


@pytest.mark.parametrize("size", [(8064, 6048), (10000, 6000)])
def test_large_pixel_headers_up_to_bound_without_allocating_pixels(monkeypatch, size):
    image, opener = mock_image(monkeypatch, size)
    assert extract(b"synthetic header") == record()
    assert opener.call_args.kwargs == {"formats": ["JPEG"]}
    image.load.assert_not_called()
    image.convert.assert_not_called()


@pytest.mark.parametrize("size", [(10001, 6000), (0, 8), (8, 0)])
def test_pixel_bound_before_exif_or_decode(monkeypatch, size):
    image, _ = mock_image(monkeypatch, size)
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(b"synthetic header")
    image.load.assert_not_called()
    image.convert.assert_not_called()


def test_byte_bound_before_open_with_small_test_limit(monkeypatch):
    image, opener = mock_image(monkeypatch)
    monkeypatch.setattr(metadata, "MAX_IMAGE_BYTES", 8)
    assert extract(b"12345678") == record()
    opener.reset_mock()
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(b"123456789")
    opener.assert_not_called()
    image.load.assert_not_called()


@pytest.mark.parametrize("stage", ["open", "exif_load", "ifd"])
def test_actual_read_errors_are_sanitized_retryable_not_graph_fallback(monkeypatch, stage):
    exif = Image.Exif()
    exif[34665] = original_tags()
    _, opener = mock_image(monkeypatch, raw=exif.tobytes())
    failure = RuntimeError("private name / token / URL / EXIF content")
    if stage == "open":
        opener.side_effect = failure
    elif stage == "exif_load":
        monkeypatch.setattr(metadata.Image.Exif, "load", MagicMock(side_effect=failure))
    else:
        monkeypatch.setattr(metadata.Image.Exif, "get_ifd", MagicMock(side_effect=failure))
    with pytest.raises(PublisherError, match="^metadata_extraction_error$") as error:
        extract(b"synthetic header", graph={"photo": {"takenDateTime": NOW}})
    assert error.value.__suppress_context__


@pytest.mark.parametrize("warning", [Image.DecompressionBombWarning, UserWarning])
def test_pillow_warning_during_read_is_not_silent_absence(monkeypatch, warning):
    def open_image(*args, **kwargs):
        warnings.warn("private image details", warning)
    monkeypatch.setattr(metadata.Image, "open", open_image)
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(b"synthetic header")


def test_bomb_error_sanitized(monkeypatch):
    monkeypatch.setattr(metadata.Image, "open", MagicMock(side_effect=Image.DecompressionBombError("private")))
    with pytest.raises(PublisherError, match="^metadata_extraction_error$"):
        extract(b"synthetic header")


def test_extracted_at_defaults_to_utc_and_aware_injection_normalizes():
    before = datetime.now(timezone.utc)
    rec = metadata.extract_metadata(image_bytes(), "jpg", PATH)
    after = datetime.now(timezone.utc)
    actual = datetime.fromisoformat(rec["extractedAt"].replace("Z", "+00:00"))
    assert before <= actual <= after
    injected = datetime(2026, 12, 7, 13, 30, tzinfo=timezone(timedelta(hours=5, minutes=30)))
    assert extract(image_bytes(), extracted_at=injected)["extractedAt"] == NOW
    with pytest.raises(PublisherError, match="^invalid_photo_metadata$"):
        extract(image_bytes(), extracted_at=datetime(2026, 12, 7, 8))


def test_no_logging_of_private_synthetic_metadata(caplog, capsys):
    content = image_bytes(original=original_tags(), root={315: "private-synthetic-author"})
    rec = extract(content, graph={"name": "private-synthetic-filename", "@microsoft.graph.downloadUrl": "private-url"})
    assert "private" not in metadata.encode_metadata(rec).decode()
    assert caplog.text == ""
    assert capsys.readouterr().out == ""
