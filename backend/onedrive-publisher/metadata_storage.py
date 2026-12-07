"""Specialized sidecar storage; never extends generic photo/state path access.

Activation is an operator decision after verified public-origin closure. This
adapter does not create containers, modify ACLs, or grant cloud permissions.
"""
from azure.core import MatchConditions
from azure.core.exceptions import ResourceNotFoundError
from azure.storage.blob import ContentSettings

from config import PublisherError
from photo_metadata import encode_metadata, metadata_path, validate_metadata

MAX_METADATA_BYTES = 4096


def _field(value, name, default=None):
    return value.get(name, default) if isinstance(value, dict) else getattr(value, name, default)


def _missing_blob(error):
    # A vanished container/permission failure is NOT proof of absent metadata.
    return getattr(error, "error_code", None) == "BlobNotFound"


def _decode(raw):
    import json

    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError
            result[key] = value
        return result

    def invalid_constant(value):
        raise ValueError

    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=unique,
                          parse_constant=invalid_constant)
    except (ValueError, UnicodeError, TypeError, RecursionError):
        raise PublisherError("invalid_photo_metadata") from None


class PhotoMetadataStore:
    """Mixin requires primary-lease guard and the existing fixed $web client."""

    def _metadata_gate(self):
        if not getattr(self, "metadata_enabled", False):
            raise PublisherError("metadata_disabled")

    def _read_photo_metadata(self, photo_path):
        name = metadata_path(photo_path)
        self._metadata_gate()
        self.guard()
        blob = self.public.get_blob_client(name)
        try:
            props = blob.get_blob_properties()
        except ResourceNotFoundError as exc:
            self._check_lease()
            if _missing_blob(exc):
                return blob, None, None
            raise
        size, etag = _field(props, "size"), _field(props, "etag")
        if (type(size) is not int or not 0 < size <= MAX_METADATA_BYTES
                or not isinstance(etag, str) or not etag):
            raise PublisherError("invalid_photo_metadata")
        raw = blob.download_blob(offset=0, length=MAX_METADATA_BYTES + 1,
                                 etag=etag, match_condition=MatchConditions.IfNotModified).readall()
        if not isinstance(raw, bytes) or len(raw) != size or len(raw) > MAX_METADATA_BYTES:
            raise PublisherError("invalid_photo_metadata")
        record = validate_metadata(_decode(raw), photo_path)
        self._check_lease()
        return blob, record, etag

    def load_photo_metadata(self, photo_path):
        """None means missing Blob only; malformed/failed reads remain errors."""
        return self._read_photo_metadata(photo_path)[1]

    def publish_photo_metadata(self, photo_path, record):
        metadata_path(photo_path)  # Reject arbitrary JSON/name input before I/O.
        self._metadata_gate()
        validate_metadata(record, photo_path)
        raw = encode_metadata(record)
        if not isinstance(raw, bytes) or len(raw) > MAX_METADATA_BYTES:
            raise PublisherError("invalid_photo_metadata")
        blob, previous, etag = self._read_photo_metadata(photo_path)
        if previous is not None:
            old = {key: value for key, value in previous.items() if key != "extractedAt"}
            new = {key: value for key, value in record.items() if key != "extractedAt"}
            if old == new:
                return False  # Keep existing extraction timestamp and ETag.
        settings = ContentSettings(content_type="application/json", cache_control="no-store")
        self.guard()
        if previous is None:
            blob.upload_blob(raw, overwrite=False, content_settings=settings)
        else:
            blob.upload_blob(raw, overwrite=True, etag=etag,
                             match_condition=MatchConditions.IfNotModified,
                             content_settings=settings)
        self.guard()
        return True
