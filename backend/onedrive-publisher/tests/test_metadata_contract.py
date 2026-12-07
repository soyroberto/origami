"""The Node API and Python publisher share this invented contract fixture."""
import copy
import json
from pathlib import Path

import pytest
from config import PublisherError
from photo_metadata import encode_metadata, validate_metadata

FIXTURE = json.loads((Path(__file__).resolve().parents[3] /
                      "tests/fixtures/photo-metadata-v1.json").read_text())


@pytest.mark.parametrize("entry", FIXTURE["cases"], ids=lambda entry: entry["name"])
def test_shared_v1_contract(entry):
    value = copy.deepcopy(FIXTURE["base"])
    for key, replacement in entry["patch"].items():
        parts = key.split(".")
        target = value
        for part in parts[:-1]:
            target = target[part]
        target[parts[-1]] = replacement
    if entry["valid"]:
        assert validate_metadata(value, FIXTURE["base"]["photoPath"]) == value
        assert json.loads(encode_metadata(value)) == value
    else:
        with pytest.raises(PublisherError):
            validate_metadata(value, FIXTURE["base"]["photoPath"])
