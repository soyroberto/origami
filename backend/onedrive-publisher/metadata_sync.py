"""Optional metadata work inside existing bounded/restartable copy batches.

No new job, credentials, source writes, geocoding or photo upload occurs here.
The engine isolates ordinary metadata errors but propagates lease/deadline loss.
"""
from config import PublisherError
from photo_metadata import extract_metadata


def prepare_photo_metadata(store, graph, row, photo_path, content=None):
    previous = store.load_photo_metadata(photo_path)
    if previous is not None:
        return None
    if content is None:
        facets_reader = getattr(graph, "photo_facets", None)
        if callable(facets_reader):
            facets = facets_reader(row)
            value = extract_metadata(None, row["ext"], photo_path, graph_item=facets)
            if value["capture"] is not None and value["location"] is not None:
                return value  # Both requested fields are available without original bytes.
        # Existing copies need their original EXIF, not the HEIC-derived JPEG.
        # This inherited download re-proves source version/size/ancestry and
        # carries the same invocation deadline, retries and read-only access.
        content = graph.download(row, row["ext"])
    if not isinstance(content, bytes) or len(content) != row["size"]:
        raise PublisherError("download_item_changed")
    return extract_metadata(content, row["ext"], photo_path,
                            graph_item=getattr(graph, "last_photo_metadata", None))
