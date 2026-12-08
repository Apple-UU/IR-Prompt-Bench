"""Deterministic Fisher–Yates using FNV-1a and xorshift32."""
import hashlib
import json
from .models import CASE_FRAMINGS, OUTPUT_FORMATS, PROMPT_MODES, RoundInput, load

MASK = 0xffffffff


def permutation(ids, case_id, round_index, seed, stream):
    state = 2166136261
    key = json.dumps([case_id, round_index, seed, stream], ensure_ascii=False, separators=(",", ":"))
    for byte in key.encode():
        state = ((state ^ byte) * 16777619) & MASK
    state = state or 0x6d2b79f5
    result = list(ids)
    for index in range(len(result) - 1, 0, -1):
        bound = index + 1
        limit = (2**32 - 1) // bound * bound
        while True:
            state ^= (state << 13) & MASK
            state ^= state >> 17
            state ^= (state << 5) & MASK
            if state <= limit:
                break
        swap = (state - 1) % bound
        result[index], result[swap] = result[swap], result[index]
    return result


def freeze_round(case_id, round_index=0, seed=42, prompt_mode="paper_exact",
                 case_framing="project_neutral", output_format="free_text", case_text=None):
    if (not isinstance(case_id, str) or not case_id.strip()
            or any(type(n) is not int or not 0 <= n <= MASK for n in (round_index, seed))
            or prompt_mode not in PROMPT_MODES or case_framing not in CASE_FRAMINGS
            or output_format not in OUTPUT_FORMATS):
        raise ValueError("Invalid round settings")
    if case_framing == "project_neutral":
        case = next((c for c in load("cases") if c["id"] == case_id), None)
        if case is None:
            raise ValueError("Unknown project case")
        case_text = case["description"]
    if not isinstance(case_text, str) or not case_text.strip():
        raise ValueError("Case text is required")
    theories = {t["id"]: t for t in sorted(load("theories"), key=lambda t: t["prompt_order_index"])}
    ids = list(theories)
    order = ids if prompt_mode == "paper_exact" else permutation(ids, case_id, round_index, seed, "order")
    blind = None
    if prompt_mode == "blind_with_premises":
        blind = {f"理论 {chr(65 + index)}": theory for index, theory in
                 enumerate(permutation(ids, case_id, round_index, seed, "labels"))}
    inverse = {theory: label for label, theory in (blind or {}).items()}
    names = [theories[t]["prompt_name"] for t in ids]
    prompts = load("prompts")
    template = prompts["paper_exact"]
    paper_names = "、".join(names[:-1]) + "和" + names[-1]
    if prompt_mode in ("named_with_premises", "blind_with_premises"):
        labels = [inverse.get(t, theories[t]["prompt_name"]) for t in order]
        statements = "\n".join(f"{label}：{theories[t]['premise']}" for label, t in zip(labels, order))
        instruction = template.replace(paper_names, "下列各项理论及其核心命题")
        instruction += "\n\n核心命题\n" + statements
    elif prompt_mode == "shuffled_order":
        labels = [theories[t]["prompt_name"] for t in order]
        instruction = template.replace(paper_names, "、".join(labels[:-1]) + "和" + labels[-1])
    else:
        instruction = template
    rendered = instruction + "\n\n待解释现象\n" + case_text
    if output_format == "json_prompt_suffix":
        example = inverse[order[0]] if blind else theories[order[0]]["prompt_name"]
        rendered += "\n\n" + prompts["json_prompt_suffix"].replace("{theory_label}", example)
    return RoundInput(case_id, round_index, seed, prompt_mode, case_framing, output_format,
                      case_text, tuple(order), blind, rendered, hashlib.sha256(rendered.encode()).hexdigest())
