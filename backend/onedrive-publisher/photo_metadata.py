"""Bounded v1 metadata from originals, with no IO, geocoding or pixel conversion.

Call before web_content() strips HEIF EXIF. None explicitly opts into Graph-only
extraction; unreadable bytes never mean that an original has no metadata.
Validation proves shape/path, not manifest membership (the caller owns that).
"""
from datetime import datetime, timezone
from io import BytesIO
import json
import math
from numbers import Real
import re
import warnings
import zlib

from PIL import Image
import pillow_heif

from config import MANAGED_PATH, PublisherError

pillow_heif.register_heif_opener(thumbnails=False, depth_images=False, aux_images=False)

MAX_METADATA_BYTES = 4096
MAX_IMAGE_BYTES = 50 * 1024 * 1024
MAX_IMAGE_PIXELS = 60_000_000
# Nine digits preserve camera fractions and Graph's seven-digit timestamps.
_VALUE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,9})?)?)?\Z")
_OFFSET = re.compile(r"([+-])([0-9]{2}):([0-9]{2})\Z")
_EXIF_DATE = re.compile(r"[0-9]{4}:[0-9]{2}:[0-9]{2}(?: [0-9]{2}:[0-9]{2}(?::[0-9]{2})?)?\Z")
_KEYS = {"version", "photoPath", "capture", "location", "place", "extractedAt"}
_FORMATS = {"jpg": "JPEG", "jpeg": "JPEG", "png": "PNG", "gif": "GIF",
            "webp": "WEBP", "avif": "AVIF", "heic": "HEIF", "heif": "HEIF"}


def metadata_path(photo_path):
    """Derive the sole metadata sibling of a validated public photo path."""
    if not isinstance(photo_path, str) or not MANAGED_PATH.fullmatch(photo_path):
        raise PublisherError("unsafe_metadata_path")
    parent, name = photo_path.rsplit("/", 1)
    return f"{parent}/metadata/{name}.json"


def _precision(value):
    if not isinstance(value, str) or not _VALUE.fullmatch(value):
        raise ValueError
    precision = "date" if len(value) == 10 else "minute" if len(value) == 16 else "second"
    # Validate the calendar without rounding or dropping the stored fraction.
    datetime.fromisoformat(value[:19])
    return precision


def _capture_valid(capture):
    if not isinstance(capture, dict) or set(capture) != {"value", "precision", "utcOffsetMinutes", "source"}:
        raise ValueError
    precision = _precision(capture["value"])
    offset = capture["utcOffsetMinutes"]
    if (capture["precision"] != precision or capture["source"] not in ("exif", "onedrive-photo")
            or (offset is not None and (type(offset) is not int or not -1440 < offset < 1440))
            or (precision == "date" and offset is not None)):
        raise ValueError


def _coordinate(value, maximum):
    # JSON coordinates cannot be booleans, strings, rationals, NaN or Infinity.
    if type(value) not in (int, float) or not math.isfinite(value) or not -maximum <= value <= maximum:
        raise ValueError
    return value


def _location_valid(location):
    if (not isinstance(location, dict) or set(location) != {"latitude", "longitude", "source"}
            or location["source"] not in ("exif", "onedrive-location")):
        raise ValueError
    _coordinate(location["latitude"], 90)
    _coordinate(location["longitude"], 180)


def _utc_valid(value):
    if not isinstance(value, str):
        raise ValueError
    # Stored timestamps must declare UTC; RFC3339 -00:00 means unknown, not UTC.
    if value.endswith("Z"):
        local = value[:-1]
    elif value.endswith("+00:00"):
        local = value[:-6]
    else:
        raise ValueError
    if _precision(local) != "second":
        raise ValueError


def _serialize(record):
    payload = json.dumps(record, ensure_ascii=False, allow_nan=False, sort_keys=True,
                         separators=(",", ":")).encode("utf-8")
    if len(payload) > MAX_METADATA_BYTES:
        raise PublisherError("metadata_size_bound")
    return payload


def validate_metadata(record, expected_photo_path=None):
    """Validate exact v1 keys, calendar, coordinates, association and 4KiB bound.

    Returns the same validated record, without changing unknowns or time zones.
    UTC extractedAt accepts Z or +00:00. Capture offsets are integer minutes
    strictly inside +/-24 hours. Second precision may have 1-9 fractional digits.
    """
    try:
        if not isinstance(record, dict) or set(record) != _KEYS or type(record["version"]) is not int or record["version"] != 1:
            raise ValueError
        metadata_path(record["photoPath"])
        if expected_photo_path is not None:
            metadata_path(expected_photo_path)
            if record["photoPath"] != expected_photo_path:
                raise PublisherError("metadata_photo_mismatch")
        if record["capture"] is not None:
            _capture_valid(record["capture"])
        if record["location"] is not None:
            _location_valid(record["location"])
        if record["place"] is not None:
            raise ValueError
        _utc_valid(record["extractedAt"])
        _serialize(record)
        return record
    except PublisherError:
        raise
    except (ValueError, TypeError, OverflowError, UnicodeError):
        raise PublisherError("invalid_photo_metadata") from None


def encode_metadata(record):
    """Return deterministic compact UTF-8 JSON, never NaN, <=4096 bytes."""
    validate_metadata(record)
    return _serialize(record)


def _text(value):
    if isinstance(value, bytes):
        try:
            value = value.decode("ascii")
        except UnicodeError:
            return None
    return value.strip().rstrip("\x00").strip() if isinstance(value, str) else None


def _offset(value):
    match = _OFFSET.fullmatch(value) if isinstance(value, str) else None
    if not match or int(match[2]) > 23 or int(match[3]) > 59:
        raise ValueError
    minutes = int(match[2]) * 60 + int(match[3])
    # Treat a declared RFC3339 unknown offset conservatively even in EXIF.
    return None if value == "-00:00" else (-minutes if match[1] == "-" else minutes)


def _exif_capture(exif, original):
    raw = _text(original.get(36867, exif.get(36867)))  # DateTimeOriginal only
    if raw is None or not _EXIF_DATE.fullmatch(raw):
        return None
    value = raw[:10].replace(":", "-") + ("T" + raw[11:] if len(raw) > 10 else "")
    try:
        precision = _precision(value)
    except ValueError:
        return None
    if precision == "second":
        subsecond = _text(original.get(37521, exif.get(37521)))  # SubSecTimeOriginal
        if subsecond and re.fullmatch(r"[0-9]{1,9}", subsecond):
            value += "." + subsecond
    offset = None
    if precision != "date":
        try:
            offset = _offset(_text(original.get(36881, exif.get(36881))))  # OffsetTimeOriginal
        except ValueError:
            pass  # Never borrow a different timestamp's offset or infer one from GPS.
    return {"value": value, "precision": precision, "utcOffsetMinutes": offset, "source": "exif"}


def _dms(value, reference, maximum, positive, negative):
    reference = _text(reference)
    if reference not in (positive, negative) or not isinstance(value, (list, tuple)) or len(value) != 3:
        raise ValueError
    components = []
    for part in value:
        if isinstance(part, bool) or not isinstance(part, Real):
            raise ValueError
        part = float(part)
        if not math.isfinite(part) or part < 0:
            raise ValueError
        components.append(part)
    degrees, minutes, seconds = components
    if degrees > maximum or minutes >= 60 or seconds >= 60:
        raise ValueError
    result = degrees + minutes / 60 + seconds / 3600
    if result > maximum:
        raise ValueError
    return -result if reference == negative else result


def _exif_location(gps):
    try:
        latitude = _dms(gps.get(2), gps.get(1), 90, "N", "S")
        longitude = _dms(gps.get(4), gps.get(3), 180, "E", "W")
        return {"latitude": latitude, "longitude": longitude, "source": "exif"}
    except (ValueError, TypeError, OverflowError, ZeroDivisionError):
        return None


def _png_exif(content):
    """Read bounded PNG chunks, including eXIf after IDAT, without load()."""
    position, exif = 8, None
    while position + 12 <= len(content):
        size = int.from_bytes(content[position:position + 4], "big")
        kind = content[position + 4:position + 8]
        end = position + 12 + size
        if end > len(content):
            raise ValueError
        if kind == b"eXIf":
            if exif is not None:
                raise ValueError
            data = content[position + 8:position + 8 + size]
            crc = int.from_bytes(content[position + 8 + size:end], "big")
            if zlib.crc32(data, zlib.crc32(kind)) != crc:
                raise ValueError
            exif = data
        position = end
        if kind == b"IEND":
            if size != 0:
                raise ValueError
            return exif
    raise ValueError  # Truncated chunk or missing terminator is a read failure.


def _read_original(content, ext):
    try:
        if not isinstance(content, bytes) or len(content) > MAX_IMAGE_BYTES:
            raise ValueError
        with warnings.catch_warnings():
            # Pillow can warn and skip corrupt EXIF instead of raising.
            warnings.simplefilter("error")
            with BytesIO(content) as stream, Image.open(stream, formats=[_FORMATS[ext]]) as image:
                if image.width <= 0 or image.height <= 0 or image.width * image.height > MAX_IMAGE_PIXELS:
                    raise ValueError
                raw = _png_exif(content) if ext == "png" else image.info.get("exif")
                if raw is None:
                    return None, None
                if not isinstance(raw, bytes):
                    raise ValueError
                tiff = raw[6:] if raw.startswith(b"Exif\x00\x00") else raw
                if len(tiff) < 8 or not tiff.startswith((b"II\x2a\x00", b"MM\x00\x2a")):
                    raise ValueError
                exif = Image.Exif()
                exif.load(raw)
                original = exif.get_ifd(34665)
                gps = exif.get_ifd(34853)
                # Evaluate lazy tags inside the warning/error boundary.
                return _exif_capture(exif, original), _exif_location(gps)
    except Exception:
        raise PublisherError("metadata_extraction_error") from None


def _graph_capture(item):
    photo = item.get("photo")
    raw = photo.get("takenDateTime") if isinstance(photo, dict) else None
    if not isinstance(raw, str):
        return None
    offset = None
    value = raw
    try:
        if raw.endswith("Z"):
            value, offset = raw[:-1], 0
        elif len(raw) > 10 and raw[-6] in "+-":
            value, offset = raw[:-6], _offset(raw[-6:])
        precision = _precision(value)
        record = {"value": value, "precision": precision, "utcOffsetMinutes": offset,
                  "source": "onedrive-photo"}
        # A timezone suffix on a date-only value is not a capture timezone.
        if precision == "date" and value != raw:
            return None
        _capture_valid(record)
        return record
    except (ValueError, TypeError, OverflowError):
        return None


def _graph_location(item):
    location = item.get("location")
    if not isinstance(location, dict):
        return None
    try:
        record = {"latitude": location.get("latitude"), "longitude": location.get("longitude"),
                  "source": "onedrive-location"}
        _location_valid(record)
        return record
    except (ValueError, TypeError, OverflowError):
        return None


def extract_metadata(content, ext, photo_path, graph_item=None, extracted_at=None):
    """Extract original EXIF first, then independently fall back to Graph facets.

    ext describes ORIGINAL bytes, while photo_path identifies the PUBLIC image.
    None content explicitly means Graph-only; b''/corrupt images raise a safe,
    retryable metadata_extraction_error even when Graph has valid data.
    extracted_at may be a UTC string or aware datetime; naive datetimes fail.
    """
    metadata_path(photo_path)
    if not isinstance(ext, str) or ext.lower().lstrip(".") not in _FORMATS:
        raise PublisherError("metadata_extraction_error")
    ext = ext.lower().lstrip(".")
    capture, location = _read_original(content, ext) if content is not None else (None, None)
    item = graph_item if isinstance(graph_item, dict) else {}
    if capture is None:
        capture = _graph_capture(item)
    if location is None:
        location = _graph_location(item)
    if extracted_at is None:
        extracted_at = datetime.now(timezone.utc)
    if isinstance(extracted_at, datetime):
        if extracted_at.tzinfo is None or extracted_at.utcoffset() is None:
            raise PublisherError("invalid_photo_metadata")
        extracted_at = extracted_at.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    return validate_metadata({"version": 1, "photoPath": photo_path, "capture": capture,
                              "location": location, "place": None, "extractedAt": extracted_at},
                             expected_photo_path=photo_path)
