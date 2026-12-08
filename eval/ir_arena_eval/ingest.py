"""Ingest raw LLM responses into data/benchmark_runs.json and recompute panel stats."""
import argparse
from datetime import datetime, timezone
from itertools import combinations
import json
from pathlib import Path
import re

from .models import load
from .parser import parse
from .snapshot import read_snapshot
from .stats import battle_stats, chosen

DATA_DIR = Path(__file__).resolve().parents[2] / "data"

PALETTE = [
    "#10a37f",
    "#d97706",
    "#2563eb",
    "#7c3aed",
    "#0891b2",
    "#e11d48",
    "#4f46e5",
    "#059669",
    "#ca8a04",
    "#9333ea",
]

DEFAULT_OUTPUT = DATA_DIR / "benchmark_runs.json"

PROMPT_VARIANTS = ("neutral", "original")
VARIANT_META = {
    "neutral": {
        "label": "简化案例提示词",
        "condition": {
            "prompt_mode": "paper_exact",
            "case_framing": "project_neutral",
            "output_format": "free_text",
        },
    },
    "original": {
        "label": "原文案例提示词",
        "condition": {
            "prompt_mode": "paper_exact",
            "case_framing": "paper_original",
            "output_format": "free_text",
        },
    },
}


def normalize_variant(value: str | None, *, strict: bool = False) -> str:
    if not value or not value.strip():
        if strict:
            raise ValueError("Missing prompt variant: expected 'original' (原文案例提示词) or 'neutral' (简化案例提示词).")
        return "neutral"
    low = value.strip().lower()
    if low in ("original", "paper_original", "原文案例提示词", "案情原文") or "原文" in low:
        return "original"
    if low in ("neutral", "project_neutral", "简化案例提示词", "简化案情", "改写案例提示词", "案情改写") or "简化" in low or "改写" in low:
        return "neutral"
    if strict:
        raise ValueError(f"Unknown prompt variant: {value!r}. Expected 'original' or 'neutral'.")
    return "neutral"


def slugify_model_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9._-]+", "-", name.strip().lower()).strip("-")
    if slug:
        return slug
    return "model-" + str(abs(hash(name.strip())) % 100000)


def _avg_ranks(values_by_id: dict[str, float]) -> dict[str, float]:
    items = sorted(values_by_id.items(), key=lambda kv: kv[1])
    ranks: dict[str, float] = {}
    i = 0
    while i < len(items):
        j = i
        while j + 1 < len(items) and items[j + 1][1] == items[i][1]:
            j += 1
        avg_r = (i + 1 + j + 1) / 2.0
        for k in range(i, j + 1):
            ranks[items[k][0]] = avg_r
        i = j + 1
    return ranks


def spearman_map(map_a: dict[str, float], map_b: dict[str, float], ids: list[str]) -> float:
    ra = _avg_ranks({k: map_a[k] for k in ids})
    rb = _avg_ranks({k: map_b[k] for k in ids})
    xa = [ra[k] for k in ids]
    xb = [rb[k] for k in ids]
    ma = sum(xa) / len(xa)
    mb = sum(xb) / len(xb)
    num = sum((a - ma) * (b - mb) for a, b in zip(xa, xb))
    den = (sum((a - ma) ** 2 for a in xa) * sum((b - mb) ** 2 for b in xb)) ** 0.5
    return round(num / den, 3) if den else 0.0


def empty_variant(variant: str = "neutral") -> dict:
    vk = normalize_variant(variant)
    meta = VARIANT_META[vk]
    return {
        "label": meta["label"],
        "updated_at": None,
        "condition": dict(meta["condition"]),
        "evaluated_cases": [],
        "paper_subset_means": {},
        "ensemble_means": {},
        "overall_pairwise_spearman": {},
        "case_stats": {},
        "models": [],
    }


def empty_benchmark() -> dict:
    neutral = empty_variant("neutral")
    original = empty_variant("original")
    return {
        "updated_at": None,
        "condition": dict(neutral["condition"]),
        "evaluated_cases": [],
        "paper_subset_means": {},
        "ensemble_means": {},
        "overall_pairwise_spearman": {},
        "case_stats": {},
        "models": [],
        "variants": {
            "neutral": neutral,
            "original": original,
        },
    }


def recompute_variant(data: dict, variant: str = "neutral", updated_at: str | None = None) -> dict:
    vk = normalize_variant(variant)
    meta = VARIANT_META[vk]
    theories = load("theories")
    cases_list = load("cases")
    baseline = load("paper_baseline")
    theory_ids = [t["id"] for t in theories]
    order_index = {t["id"]: t["prompt_order_index"] for t in theories}
    case_order = {c["id"]: i for i, c in enumerate(cases_list)}

    models = data.get("models", [])
    all_case_ids = sorted(
        {cid for m in models for cid in m.get("by_case", {}).keys()},
        key=lambda cid: case_order.get(cid, 999),
    )

    def paper_case_score(cid: str, tid: str) -> float:
        table = baseline["table_1"] if cid.startswith("A") else baseline["table_2"]
        return float(table["rows"][tid]["cases"][cid])

    paper_subset_means: dict[str, float] = {}
    if all_case_ids:
        for tid in theory_ids:
            vals = [paper_case_score(cid, tid) for cid in all_case_ids]
            paper_subset_means[tid] = round(sum(vals) / len(vals), 2)

    rebuilt_models = []
    for idx, m in enumerate(models):
        by_case = m.get("by_case", {})
        covered = sorted(by_case.keys(), key=lambda cid: case_order.get(cid, 999))
        if not covered:
            continue
        theory_means: dict[str, float] = {}
        for tid in theory_ids:
            vals = [
                next(item["rank"] for item in by_case[cid] if item["theory"] == tid)
                for cid in covered
            ]
            theory_means[tid] = round(sum(vals) / len(vals), 2)

        model_paper_means = {
            tid: round(sum(paper_case_score(cid, tid) for cid in covered) / len(covered), 2)
            for tid in theory_ids
        }
        top1_overall = min(theory_ids, key=lambda tid: (theory_means[tid], order_index[tid]))
        case_top1s = {
            cid: sorted(by_case[cid], key=lambda item: item["rank"])[0]["theory"]
            for cid in covered
        }
        rebuilt_models.append(
            {
                "model_id": m["model_id"],
                "display_name": m.get("display_name") or m["model_id"],
                "provider": m.get("provider") or "Custom",
                "color": m.get("color") or PALETTE[idx % len(PALETTE)],
                "evaluated_at": m.get("evaluated_at") or updated_at or datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                "valid_rounds": len(covered),
                "covered_cases": len(covered),
                "total_cases": len(all_case_ids),
                "spearman_vs_paper": spearman_map(theory_means, model_paper_means, theory_ids),
                "top1_theory": top1_overall,
                "case_top1s": case_top1s,
                "theory_means": theory_means,
                "by_case": {cid: by_case[cid] for cid in covered},
            }
        )

    case_stats: dict[str, dict] = {}
    for cid in all_case_ids:
        participants = [m for m in rebuilt_models if cid in m["by_case"]]
        if len(participants) < 2:
            continue
        rankings_list = [m["by_case"][cid] for m in participants]
        bs = battle_stats(rankings_list)
        pairs: dict[str, float] = {}
        for m1, m2 in combinations(participants, 2):
            r1 = {r["theory"]: float(r["rank"]) for r in m1["by_case"][cid]}
            r2 = {r["theory"]: float(r["rank"]) for r in m2["by_case"][cid]}
            pairs[f"{m1['model_id']}__{m2['model_id']}"] = spearman_map(r1, r2, theory_ids)
        spreads = []
        for tid in theory_ids:
            rs = [next(r["rank"] for r in m["by_case"][cid] if r["theory"] == tid) for m in participants]
            spreads.append((max(rs) - min(rs), min(rs), max(rs), tid))
        spreads.sort(key=lambda x: (-x[0], order_index[x[3]]))
        max_sp = spreads[0]
        case_stats[cid] = {
            "kendall_w": round(bs["kendall_w"], 3),
            "top1_agree": bs["top1"]["agreements"],
            "top1_pairs": bs["top1"]["comparisons"],
            "max_spread": {
                "theory": max_sp[3],
                "min_rank": max_sp[1],
                "max_rank": max_sp[2],
                "spread": max_sp[0],
            },
            "pairwise_spearman": pairs,
        }

    overall_pairs: dict[str, float] = {}
    for m1, m2 in combinations(rebuilt_models, 2):
        shared = sorted(set(m1["by_case"]).intersection(m2["by_case"]))
        if not shared:
            continue
        mean1 = {
            tid: sum(next(r["rank"] for r in m1["by_case"][cid] if r["theory"] == tid) for cid in shared) / len(shared)
            for tid in theory_ids
        }
        mean2 = {
            tid: sum(next(r["rank"] for r in m2["by_case"][cid] if r["theory"] == tid) for cid in shared) / len(shared)
            for tid in theory_ids
        }
        overall_pairs[f"{m1['model_id']}__{m2['model_id']}"] = spearman_map(mean1, mean2, theory_ids)

    ensemble_means: dict[str, float] = {}
    if rebuilt_models:
        for tid in theory_ids:
            vals = [m["theory_means"][tid] for m in rebuilt_models]
            ensemble_means[tid] = round(sum(vals) / len(vals), 2)

    today = updated_at or (datetime.now(timezone.utc).strftime("%Y-%m-%d") if rebuilt_models else None)
    return {
        "label": data.get("label") or meta["label"],
        "updated_at": today,
        "condition": data.get("condition") or dict(meta["condition"]),
        "evaluated_cases": all_case_ids,
        "paper_subset_means": paper_subset_means,
        "ensemble_means": ensemble_means,
        "overall_pairwise_spearman": overall_pairs,
        "case_stats": case_stats,
        "models": rebuilt_models,
    }


def _extract_variants(benchmark: dict) -> dict[str, dict]:
    raw_variants = benchmark.get("variants") or {}
    neutral_src = raw_variants.get("neutral") or benchmark
    original_src = raw_variants.get("original") or empty_variant("original")
    return {
        "neutral": neutral_src,
        "original": original_src,
    }


def recompute_benchmark(data: dict, updated_at: str | None = None) -> dict:
    raw_variants = _extract_variants(data)
    neutral = recompute_variant(
        raw_variants["neutral"],
        "neutral",
        updated_at=updated_at if raw_variants["neutral"].get("models") else raw_variants["neutral"].get("updated_at"),
    )
    original = recompute_variant(
        raw_variants["original"],
        "original",
        updated_at=updated_at if raw_variants["original"].get("models") else raw_variants["original"].get("updated_at"),
    )
    return {
        "updated_at": neutral["updated_at"] or original["updated_at"],
        "condition": dict(neutral["condition"]),
        "evaluated_cases": neutral["evaluated_cases"],
        "paper_subset_means": neutral["paper_subset_means"],
        "ensemble_means": neutral["ensemble_means"],
        "overall_pairwise_spearman": neutral["overall_pairwise_spearman"],
        "case_stats": neutral["case_stats"],
        "models": neutral["models"],
        "variants": {
            "neutral": neutral,
            "original": original,
        },
    }


def ingest_response(
    benchmark: dict,
    *,
    display_name: str,
    provider: str,
    case_id: str,
    raw_text: str,
    model_id: str | None = None,
    date_str: str | None = None,
    variant: str = "neutral",
    color: str | None = None,
) -> tuple[dict, dict]:
    cases_ids = {c["id"] for c in load("cases")}
    case_code = case_id.strip().upper().split()[0]
    if case_code not in cases_ids:
        raise ValueError(f"Unknown case_id: {case_id}")
    if not display_name.strip():
        raise ValueError("Model display name is required")

    parsed = parse(raw_text)
    if parsed["status"] != "valid":
        raise ValueError("Invalid ranking output: " + ", ".join(parsed["diagnostics"]))

    vk = normalize_variant(variant)
    mid = model_id.strip() if model_id and model_id.strip() else slugify_model_id(display_name)
    today = date_str or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    clean_rows = [
        {"theory": r["theory"], "rank": int(r["rank"]), "rationale": r["rationale"].strip()}
        for r in parsed["rankings"]
    ]

    variants = _extract_variants(benchmark)
    target_variant = dict(variants[vk])
    models = [dict(m, by_case=dict(m.get("by_case", {}))) for m in target_variant.get("models", [])]
    target = next((m for m in models if m["model_id"] == mid or m.get("display_name") == display_name.strip()), None)
    if target is None:
        target = {
            "model_id": mid,
            "display_name": display_name.strip(),
            "provider": provider.strip() or "Custom",
            "color": color or PALETTE[len(models) % len(PALETTE)],
            "evaluated_at": today,
            "by_case": {},
        }
        models.append(target)
    else:
        target["display_name"] = display_name.strip()
        if provider.strip():
            target["provider"] = provider.strip()
        if color:
            target["color"] = color
        target["evaluated_at"] = today

    target["by_case"][case_code] = clean_rows
    rebuilt_target = recompute_variant({**target_variant, "models": models}, vk, updated_at=today)
    other_key = "original" if vk == "neutral" else "neutral"
    other_variant = recompute_variant(variants[other_key], other_key, updated_at=variants[other_key].get("updated_at"))
    final_variants = {vk: rebuilt_target, other_key: other_variant}
    neutral = final_variants["neutral"]
    original = final_variants["original"]

    updated = {
        "updated_at": today,
        "condition": dict(neutral["condition"]),
        "evaluated_cases": neutral["evaluated_cases"],
        "paper_subset_means": neutral["paper_subset_means"],
        "ensemble_means": neutral["ensemble_means"],
        "overall_pairwise_spearman": neutral["overall_pairwise_spearman"],
        "case_stats": neutral["case_stats"],
        "models": neutral["models"],
        "variants": {
            "neutral": neutral,
            "original": original,
        },
    }
    return updated, parsed


def parse_issue_form(body: str) -> dict[str, str]:
    """Parse GitHub Issue Form markdown sections into structured submission fields."""
    sections: dict[str, str] = {}
    current_key: str | None = None
    in_raw_response = False
    buf: list[str] = []
    for line in body.replace("\r\n", "\n").splitlines():
        if not in_raw_response:
            m = re.match(r"^###\s+(.+?)\s*$", line)
            if m:
                if current_key is not None:
                    sections[current_key] = "\n".join(buf).strip()
                current_key = m.group(1).strip()
                low_key = current_key.lower()
                in_raw_response = any(tok in low_key or tok in current_key for tok in ("原始回答", "完整回答", "response"))
                buf = []
                continue
        if current_key is not None:
            buf.append(line)
    if current_key is not None:
        sections[current_key] = "\n".join(buf).strip()

    def pick(*candidates: str, exclude: tuple[str, ...] = ()) -> str:
        for c in candidates:
            for heading, value in sections.items():
                low = heading.lower()
                if exclude and any(ex in low or ex in heading for ex in exclude):
                    continue
                if c in low or c in heading:
                    return "" if value == "_No response_" else value
        return ""

    display_name = pick("模型名称", "model name", "model")
    provider = pick("厂商", "提供方", "provider")
    case_id = pick("案例编号", "case", "案例", exclude=("提示词版本", "版本", "variant"))
    variant_raw = pick("提示词版本", "措辞", "variant")
    raw_text = pick("原始回答", "回答", "response")

    if not display_name or not case_id or not raw_text:
        raise ValueError("Issue 表单缺少必填字段（模型名称、案例编号或模型原始回答）。")
    variant = normalize_variant(variant_raw.splitlines()[0].strip() if variant_raw else None, strict=True)
    return {
        "display_name": display_name.splitlines()[0].strip(),
        "provider": (provider.splitlines()[0].strip() if provider else "Community"),
        "case_id": case_id.splitlines()[0].strip(),
        "variant": variant,
        "raw_text": raw_text,
    }


def ingest_snapshot(
    benchmark: dict,
    snapshot_path: Path,
    display_names: dict[str, str] | None = None,
    variant: str = "neutral",
) -> tuple[dict, int]:
    snap = read_snapshot(snapshot_path.read_text(encoding="utf-8"))
    vk = normalize_variant(variant)
    variants = _extract_variants(benchmark)
    target_variant = dict(variants[vk])
    models = [dict(m, by_case=dict(m.get("by_case", {}))) for m in target_variant.get("models", [])]
    added = 0
    for entry in snap.get("rounds", []):
        case_id = entry["input"]["case_id"]
        for participant in entry.get("participants", []):
            parsed = chosen(participant)
            if not parsed or parsed.get("status") != "valid":
                continue
            raw_mid = participant["model_id"]
            provider = raw_mid.split("/", 1)[0] if "/" in raw_mid else "OpenRouter"
            dname = (display_names or {}).get(raw_mid) or (raw_mid.split("/", 1)[1] if "/" in raw_mid else raw_mid)
            mid = slugify_model_id(raw_mid)
            rows = [
                {"theory": r["theory"], "rank": int(r["rank"]), "rationale": r.get("rationale", "").strip()}
                for r in parsed["rankings"]
            ]
            target = next((m for m in models if m["model_id"] == mid), None)
            if target is None:
                target = {
                    "model_id": mid,
                    "display_name": dname,
                    "provider": provider,
                    "color": PALETTE[len(models) % len(PALETTE)],
                    "evaluated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
                    "by_case": {},
                }
                models.append(target)
            target["by_case"][case_id] = rows
            added += 1
    variants[vk] = {**target_variant, "models": models}
    return recompute_benchmark({**benchmark, "variants": variants}), added


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--benchmark", type=Path, default=DEFAULT_OUTPUT, help="Path to benchmark_runs.json")
    ap.add_argument("--reset", action="store_true", help="Reset benchmark_runs.json to an empty board")
    ap.add_argument("--from-snapshot", type=Path, help="Merge all valid rankings from an eval CLI snapshot JSON")
    ap.add_argument("--from-issue-body", type=Path, help="Read GitHub Issue Form markdown body from file")
    ap.add_argument("--model", help="Model display name (e.g. Qwen3-32B)")
    ap.add_argument("--model-id", help="Optional canonical model_id slug")
    ap.add_argument("--provider", default="Community", help="Model provider name")
    ap.add_argument("--case", help="Case ID (A1..A10 or B1..B10)")
    ap.add_argument("--variant", default="original", help="Prompt wording variant: original or neutral")
    ap.add_argument("--file", type=Path, help="Path to UTF-8 text/markdown file containing raw model answer")
    args = ap.parse_args(argv)

    if args.reset:
        args.benchmark.write_text(json.dumps(empty_benchmark(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Reset {args.benchmark} to empty board.")
        return 0

    existing = (
        json.loads(args.benchmark.read_text(encoding="utf-8"))
        if args.benchmark.exists()
        else empty_benchmark()
    )

    if args.from_snapshot:
        updated, count = ingest_snapshot(existing, args.from_snapshot, variant=args.variant)
        args.benchmark.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Ingested {count} valid case-model rankings ({normalize_variant(args.variant)}) from {args.from_snapshot}")
        return 0

    if args.from_issue_body:
        fields = parse_issue_form(args.from_issue_body.read_text(encoding="utf-8"))
        display_name = fields["display_name"]
        provider = fields["provider"]
        case_id = fields["case_id"]
        raw_text = fields["raw_text"]
        variant = fields["variant"]
        model_id = args.model_id
    else:
        if not (args.model and args.case and args.file):
            ap.error("Provide either --reset, --from-issue-body, or (--model, --case, --file).")
        display_name = args.model
        provider = args.provider
        case_id = args.case
        raw_text = args.file.read_text(encoding="utf-8")
        variant = args.variant
        model_id = args.model_id

    vk = normalize_variant(variant, strict=True)
    case_code = case_id.strip().upper().split()[0]
    mid_check = model_id.strip() if model_id and model_id.strip() else slugify_model_id(display_name)
    prev_variant = _extract_variants(existing)[vk]
    prev_model = next(
        (m for m in prev_variant.get("models", []) if m["model_id"] == mid_check or m.get("display_name") == display_name.strip()),
        None,
    )
    action_note = "REPLACED" if (prev_model and case_code in prev_model.get("by_case", {})) else "ADDED"

    updated, parsed = ingest_response(
        existing,
        display_name=display_name,
        provider=provider,
        case_id=case_id,
        raw_text=raw_text,
        model_id=model_id,
        variant=vk,
    )
    args.benchmark.write_text(json.dumps(updated, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    top1 = parsed["rankings"][0]["theory"]
    print(f"[{action_note}] {display_name} ({provider}) x {case_code} [{vk}] -> #1: {top1}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
