"""Load a web or CLI snapshot and validate its round and ranking invariants."""
import hashlib
import json
from .models import CASE_FRAMINGS, OUTPUT_FORMATS, PROMPT_MODES, RoundInput, load
from .parser import validate_rankings


def snapshot(rounds):
    return {"schema_version": 1, "rounds": rounds}


def read_snapshot(serialized):
    data = json.loads(serialized)
    ids = {item["id"] for item in load("theories")}
    try:
        if type(data["schema_version"]) is not int or data["schema_version"] != 1 or not data["rounds"]:
            raise ValueError("Invalid snapshot version or empty snapshot")
        keys = set()
        for battle in data["rounds"]:
            frozen = RoundInput(**battle["input"])
            order = frozen.theory_order
            blind = frozen.blind_label_map
            if (len(order) != len(ids) or set(order) != ids
                    or (frozen.prompt_mode == "blind_with_premises") != (blind is not None)
                    or blind is not None and (set(blind.values()) != ids or set(blind) != {f"理论 {chr(i)}" for i in range(65, 77)})
                    or frozen.prompt_mode not in PROMPT_MODES or frozen.case_framing not in CASE_FRAMINGS
                    or frozen.output_format not in OUTPUT_FORMATS
                    or not all(type(n) is int and 0 <= n <= 0xffffffff for n in (frozen.seed, frozen.round_index))):
                raise ValueError("Invalid round metadata")
            if hashlib.sha256(frozen.rendered_prompt.encode()).hexdigest() != frozen.input_sha256:
                raise ValueError("Invalid snapshot input checksum")
            key = (frozen.case_id, frozen.case_text, frozen.round_index, frozen.seed,
                   frozen.prompt_mode, frozen.case_framing, frozen.output_format)
            if key in keys:
                raise ValueError("Duplicate round")
            keys.add(key)
            participants = battle["participants"]
            names = [p["model_id"] for p in participants]
            if not 2 <= len(names) <= 4 or len(set(names)) != len(names) or not all(name.strip() for name in names):
                raise ValueError("A snapshot requires 2–4 distinct named models")
            for p in participants:
                if "manual_review" in p and (p["manual_review"]["manually_edited"] is not True or not p["attempts"]):
                    raise ValueError("Invalid manual review provenance")
                parses = [p["manual_review"]] if "manual_review" in p else []
                for attempt in p["attempts"]:
                    if (attempt["input_sha256"] != frozen.input_sha256 or attempt["model_id"] != p["model_id"]
                            or attempt["source"] not in ("api_live", "cli_benchmark", "manual_paste", "imported_json")):
                        raise ValueError("Invalid attempt provenance")
                    parses.append(attempt["parsed"])
                for parsed in parses:
                    if parsed["status"] == "valid":
                        if parsed["diagnostics"] or validate_rankings(parsed["rankings"], ids):
                            raise ValueError("Invalid ranking marked valid")
                    elif parsed["status"] != "needs_review" or not parsed["diagnostics"]:
                        raise ValueError("Invalid parsing status")
    except (AttributeError, KeyError, TypeError) as error:
        raise ValueError("Invalid snapshot structure") from error
    return data
