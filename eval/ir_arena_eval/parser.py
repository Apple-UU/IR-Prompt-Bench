"""Extract only JSON rankings or ranks within an explicit ranking section."""
import json
import re
import unicodedata
from .models import load

VERSION = "1.0.0"
FIELDS = ("explanation", "discrepancy", "rationale")
NUMERALS = "一 二 三 四 五 六 七 八 九 十 十一 十二".split()
NUMBER = r"(?:[0-9]+|十[一二]?|[一二三四五六七八九])"
RANK = rf"第\s*({NUMBER})\s*(?:名|位)"
LIST = rf"^(?:[-+*]\s+)?(?:{RANK}\s*[:.)、-]?\s*|({NUMBER})\s*[.)、:]\s*)(.+)$"
HEADING = re.compile(r"^(?:#{1,6}\s*|\s*)?(?:(?:[0-9]+|[一二三四五六七八九十]+)[.)、]\s*)?(?:(?:理论解释力|解释力|最终|综合|一致性|理论|排名与|从高到低的|十二种理论|12种理论|理论解释的)\s*)*(?:排序|排名|final ranking|ranking)(?:结果|列表|如下|及理由|与理由|[（(][^）)]*[）)])*\s*(?:[:：]\s*(.*))?$", re.I)
TIE = re.compile(r"并列|同列|\btied\b|^\s*[^:\n=]+=\s*[^=\n]+$", re.I | re.M)
TIE_ALLOWED = re.compile(r"(?:无|没有|不分|不设|不含|不允许|不接受|不要有)\s*并列|并列为零|no ties?", re.I)
FIELD_NAMES = {"理论解释": "explanation", "解释": "explanation", "不符之处": "discrepancy",
               "差异": "discrepancy", "排序理由": "rationale", "排名理由": "rationale", "理由": "rationale"}


def clean(value):
    return re.sub(r"[\u200b\ufeff*_~\x60]", "", unicodedata.normalize("NFKC", value)).strip()


def normalized(value):
    return re.sub(r"\s+", " ", clean(value)).strip(" []()【】").lower()


def rank_number(value):
    return NUMERALS.index(value) + 1 if value in NUMERALS else int(value) if value.isascii() and value.isdecimal() else None


def result(status, rankings=(), diagnostics=()):
    return {"status": status, "rankings": list(rankings), "diagnostics": list(dict.fromkeys(diagnostics)), "parser_version": VERSION}


def validate_rankings(rows, ids):
    errors = []
    names = [row["theory"] for row in rows]
    ranks = [row["rank"] for row in rows]
    if any(name not in ids for name in names):
        errors.append("unknown_theory")
    if len(set(names)) < len(names):
        errors.append("duplicate_theory")
    if any(name not in names for name in ids):
        errors.append("missing_theory")
    if len(set(ranks)) < len(ranks):
        errors.append("duplicate_rank")
    if not all(type(rank) in (int, float) and rank == int(rank) and 1 <= rank <= len(ids) for rank in ranks):
        errors.append("invalid_rank")
    if set(ranks) != set(range(1, len(ids) + 1)):
        errors.append("missing_rank")
    if len(rows) != len(ids):
        errors.append("wrong_count")
    return errors


def parse(raw, blind_label_map=None, truncated=False):
    if truncated:
        return result("needs_review", diagnostics=["truncated"])
    theories = load("theories")
    ids = [t["id"] for t in theories]
    def compact(s):
        return re.sub(r"[\s·•的]+", "", s)

    aliases = {normalized(a): t["id"] for t in theories for a in [t["id"], *t["aliases"]]}
    for t in theories:
        for a in t["aliases"]:
            k = compact(normalized(a))
            aliases.setdefault(k, t["id"])
    blind = {normalized(k).replace(" ", ""): v for k, v in (blind_label_map or {}).items()}
    errors = []

    def resolve(label):
        raw_clean = clean(label)
        label = normalized(raw_clean)
        if label in ("现实主义", "realism"):
            errors.append("ambiguous_theory")
            return None
        combined = re.fullmatch(r"(理论\s*[a-l])\s*(?:[(:【]\s*)?([^):】]+)[)】]?", label)
        if combined and blind:
            mapped = blind.get(combined[1].replace(" ", ""))
            if aliases.get(normalized(combined[2])) != mapped:
                errors.append("blind_label_conflict")
                return None
            return mapped
        mapped = blind.get(label.replace(" ", "")) if blind else aliases.get(label)
        if mapped is None and not blind:
            stripped_paren = normalized(re.sub(r"\([^)]*\)|（[^）]*）", "", raw_clean))
            mapped = aliases.get(stripped_paren)
            if mapped is None:
                mapped = aliases.get(compact(stripped_paren))
        if mapped is None:
            errors.append("unknown_theory")
        return mapped

    def row(label, rank, detail):
        theory = resolve(label)
        if theory is None:
            return None
        data = {field: detail.get(field, "").strip() if isinstance(detail.get(field), str) else "" for field in FIELDS}
        return dict(theory=theory, rank=rank, **data, missing_rationale=not data["rationale"])

    def json_rows(payload):
        if isinstance(payload, dict):
            if payload.get("ties") is True:
                errors.append("tie")
            payload = payload.get("rankings")
        if not isinstance(payload, list):
            errors.append("invalid_json")
            return []
        rows = []
        for item in payload:
            if not isinstance(item, dict) or not isinstance(item.get("theory"), str):
                errors.append("invalid_item")
                continue
            label = item["theory"]
            if "label" in item:
                if not isinstance(item["label"], str):
                    errors.append("invalid_item")
                    continue
                label = item["label"] + "(" + label + ")" if blind else label
            rank = item.get("rank")
            if type(rank) not in (int, float) or not 1 <= rank <= len(ids) or rank % 1:
                errors.append("invalid_rank")
                continue
            item_row = row(label, int(rank), item)
            if item_row:
                rows.append(item_row)
        return rows

    details = {}

    def text_rows(section):
        if TIE.search(TIE_ALLOWED.sub("", section)):
            errors.append("tie")
        rows = []
        for line in section.splitlines():
            line = line.strip()
            if not line:
                continue
            match = re.match(LIST, line)
            if match:
                candidates = [(rank_number(match[1] or match[2]), match[3])]
            elif "|" in line:
                cells = [s.strip() for s in line.strip("|").split("|")]
                rank_match = re.fullmatch(RANK, cells[0])
                rank = rank_number(rank_match[1] if rank_match else cells[0])
                if rank is None or len(cells) < 2:
                    continue
                candidates = [(rank, "：".join(cells[1:3]))]
            else:
                if line.startswith((">", "＞")):
                    continue
                arrow = re.split(r"\s*(?:→|＞|>|->)\s*", line)
                if len(arrow) < 2 or any(not part.strip() for part in arrow):
                    continue
                candidates = list(enumerate(arrow, 1))
            for rank, candidate in candidates:
                candidate = re.sub(rf"^{RANK}\s*[:：.)、-]?\s*", "", candidate.strip())
                m_split = re.match(r"^([^:：。—–()]*(?:\([^)]*\)[^:：。—–()]*)*?)\s*([:：。]|—+|–+|\s+-\s+)\s*(.*)$", candidate)
                label, sep, reason = (m_split[1], m_split[2], m_split[3]) if m_split else (candidate, "", "")
                item = row(label, rank, {"rationale": reason} if sep else {})
                if item:
                    for field in FIELDS:
                        if not item[field]:
                            item[field] = details.get(item["theory"], {}).get(field, "")
                    item["missing_rationale"] = not item["rationale"]
                    rows.append(item)
        return rows

    stripped = raw.strip().lstrip("\ufeff")
    marker = chr(96) * 3
    fence = re.compile(marker + r"(?:json\s*|\s*(?=[{\[]))([\s\S]*?)" + marker, re.I)
    blocks = fence.findall(stripped)
    json_inputs = [stripped] if stripped.startswith(("{", "[")) else blocks
    if marker + "json" in stripped.lower() and not blocks:
        errors.append("truncated")
    sections = []
    current = None
    current_theory = None
    for original in fence.sub("", stripped).splitlines():
        line = clean(original)
        heading = HEADING.fullmatch(line)
        if heading:
            current = []
            sections.append(current)
            if heading[1]:
                current.append(heading[1])
        elif line.startswith("#"):
            current = None
        elif current is not None:
            current.append(line)
        if not sections:
            heading_text = re.sub(r"^(?:#+\s*|(?:[0-9]+|[一二三四五六七八九十]+)[.)、]\s*)+", "", line)
            label, _, description = heading_text.partition(":")
            key = normalized(label)
            theory = blind.get(key.replace(" ", "")) if blind else aliases.get(key)
            if theory:
                current_theory = theory
                details.setdefault(theory, {})
                if description.strip():
                    details[theory]["explanation"] = description.strip()
            elif current_theory and label in FIELD_NAMES and description.strip():
                details[current_theory][FIELD_NAMES[label]] = description.strip()

    candidates = []
    for value in json_inputs:
        try:
            candidates.append(json_rows(json.loads(value)))
        except (ValueError, RecursionError):
            errors.append("invalid_json")
    if not stripped.startswith(("{", "[")):
        for section in sections:
            ranked = text_rows("\n".join(section))
            if ranked or not json_inputs:
                candidates.append(ranked)
    if not candidates:
        return result("needs_review", diagnostics=errors or ["no_ranking_section"])
    primary = candidates[0]
    for rows in candidates:
        errors.extend(validate_rankings(rows, ids))
        if sorted((row["theory"], row["rank"]) for row in rows) != sorted((row["theory"], row["rank"]) for row in primary):
            errors.append("conflicting_rankings")
    for item in primary:
        for field in FIELDS:
            if not item[field]:
                item[field] = details.get(item["theory"], {}).get(field, "")
        item["missing_rationale"] = not item["rationale"]
    return result("needs_review" if errors else "valid", sorted(primary, key=lambda item: item["rank"]), errors)
