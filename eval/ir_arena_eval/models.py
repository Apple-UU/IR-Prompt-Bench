"""Public data and the versioned round input shared with the browser."""
from dataclasses import dataclass
import json
import os
from pathlib import Path
from types import MappingProxyType
from typing import Mapping

DATA = Path(os.environ.get("IR_ARENA_DATA", Path(__file__).resolve().parents[2] / "data"))


def load(name):
    return json.loads((DATA / f"{name}.json").read_text(encoding="utf-8"))


PROMPT_MODES = ("paper_exact", "shuffled_order", "named_with_premises", "blind_with_premises")
CASE_FRAMINGS = ("project_neutral", "paper_original", "user_custom", "user_local_original")
OUTPUT_FORMATS = ("free_text", "json_prompt_suffix", "api_structured_json")
CONDITIONS = ("prompt_mode", "case_framing", "output_format")


@dataclass(frozen=True)
class RoundInput:
    case_id: str
    round_index: int
    seed: int
    prompt_mode: str
    case_framing: str
    output_format: str
    case_text: str
    theory_order: tuple[str, ...]
    blind_label_map: Mapping[str, str] | None
    rendered_prompt: str
    input_sha256: str

    def __post_init__(self):
        object.__setattr__(self, "theory_order", tuple(self.theory_order))
        if self.blind_label_map is not None:
            object.__setattr__(self, "blind_label_map", MappingProxyType(dict(self.blind_label_map)))

    def to_dict(self):
        data = vars(self).copy()
        data["theory_order"] = list(self.theory_order)
        data["blind_label_map"] = None if self.blind_label_map is None else dict(self.blind_label_map)
        return data
