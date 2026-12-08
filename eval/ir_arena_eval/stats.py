"""Statistics for complete rank permutations and repeated rounds."""
from collections import defaultdict
from itertools import combinations
from statistics import mean, stdev
from .models import CONDITIONS, load
from .parser import validate_rankings


def permutation_map(rankings):
    ids = [row["id"] for row in load("theories")]
    if validate_rankings(rankings, ids):
        raise ValueError("A complete rank permutation is required")
    return {row["theory"]: row["rank"] for row in rankings}


def battle_stats(rankings):
    votes = [permutation_map(rows) for rows in rankings]
    count = len(votes)
    pairs = list(combinations(votes, 2))
    result = dict(valid_models=count, spearman=None, kendall_w=None,
                  top1={"agreements": 0, "comparisons": len(pairs)}, max_disagreement=None)
    if not pairs:
        return result
    ids = list(votes[0])
    n = len(ids)
    result["top1"]["agreements"] = sum(
        next(k for k in ids if a[k] == 1) == next(k for k in ids if b[k] == 1) for a, b in pairs)
    if count == 2:
        result["spearman"] = 1 - 6 * sum((votes[0][t] - votes[1][t])**2 for t in ids) / (n * (n*n - 1))
    sums = [sum(v[t] for v in votes) for t in ids]
    result["kendall_w"] = 3 * sum((2*s - count*(n+1))**2 for s in sums) / (count*count*(n**3-n))
    spread = {t: max(v[t] for v in votes) - min(v[t] for v in votes) for t in ids}
    largest = max(spread.values())
    result["max_disagreement"] = {"spread": largest, "theories": sorted(t for t in ids if spread[t] == largest)}
    return result


def chosen(participant):
    attempts = participant["attempts"]
    return participant.get("manual_review") or (attempts[-1]["parsed"] if attempts else None)


def aggregates(rounds):
    groups = defaultdict(list)
    for entry in rounds:
        frozen = entry["input"]
        condition = tuple(frozen[field] for field in CONDITIONS)
        groups[condition].append(entry)
    by_case = []
    across_cases = []
    for condition, entries in groups.items():
        recorded = defaultdict(lambda: defaultdict(list))
        total_cases = {(e["input"]["case_id"], e["input"]["case_text"]) for e in entries}
        models = {p["model_id"] for e in entries for p in e["participants"]}
        for entry in entries:
            frozen = entry["input"]
            case = frozen["case_id"], frozen["case_text"]
            for participant in entry["participants"]:
                parsed = chosen(participant)
                if parsed and parsed["status"] == "valid":
                    recorded[participant["model_id"]][case].append(permutation_map(parsed["rankings"]))
        shared = set.intersection(*(set(recorded[m]) for m in models)) if models else set()
        for model in sorted(models):
            condition_info = dict(zip(CONDITIONS, condition))
            per_case = {}
            for (case, case_text), votes in sorted(recorded[model].items()):
                values = {t: [vote[t] for vote in votes] for t in votes[0]}
                per_case[case, case_text] = {t: mean(v) for t, v in values.items()}
                by_case.append(dict(model_id=model, case_id=case, case_text=case_text, **condition_info,
                                    valid_rounds=len(votes), scores={t: {"mean": mean(v), "sd": stdev(v) if len(v) > 1 else None}
                                                                    for t, v in values.items()}))
            scores = {t: mean(per_case[c][t] for c in sorted(shared))
                      for t in per_case[min(shared)]} if shared else {}
            # Competition ranks skip the positions occupied by ties.
            competition = {t: 1 + sum(v < scores[t] for v in scores.values()) for t in scores}
            across_cases.append(dict(model_id=model, **condition_info, covered_cases=len(shared), total_cases=len(total_cases),
                                     valid_rounds=sum(len(recorded[model][c]) for c in shared),
                                     scores={t: {"mean": score, "rank": competition[t]} for t, score in scores.items()}))
    return {"by_case": by_case, "across_cases": across_cases}


def validity_rates(rounds):
    participants = [p for item in rounds for p in item["participants"] if p["attempts"]]
    total = len(participants)
    first = sum(p["attempts"][0]["parsed"]["status"] == "valid" for p in participants)
    after = sum(any(a["parsed"]["status"] == "valid" for a in p["attempts"]) for p in participants)
    return dict(total=total, first_attempt_valid_rate=first/total if total else None,
                after_retry_valid_rate=after/total if total else None)
