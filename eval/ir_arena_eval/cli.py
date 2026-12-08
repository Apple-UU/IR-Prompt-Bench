"""Freeze inputs, run model rounds, or record locally saved answers."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
from .models import CASE_FRAMINGS, OUTPUT_FORMATS, PROMPT_MODES
from .parser import VERSION, parse, result
from .prompts import freeze_round
from .providers import OPENROUTER, endpoint_url, request
from .snapshot import read_snapshot, snapshot
from .stats import aggregates, battle_stats, chosen, validity_rates


def json_text(data):
    return json.dumps(data, ensure_ascii=False, indent=2)


def journal_append(file, record):
    file.write(json.dumps(record, ensure_ascii=False) + "\n")
    file.flush()
    os.fsync(file.fileno())


def capture(frozen, raw, model, provider, parsed_from, sampling, reported, error, journal):
    attempt = dict(parser_version=VERSION, model_id=model, reported_model=reported, provider=provider,
                   sampling_params=sampling, timestamp=datetime.now(timezone.utc).isoformat(),
                   source=parsed_from, raw_response=raw, input_sha256=frozen.input_sha256, error=error)
    if journal is not None:
        journal_append(journal, dict(input=frozen.to_dict(), attempt=attempt))
    parsed = result("needs_review", diagnostics=[error]) if error and error != "truncated" else parse(
        raw, frozen.blind_label_map, error == "truncated")
    return dict(attempt, parsed=parsed)


def parse_args(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    report = sub.add_parser("report")
    report.add_argument("snapshot", type=Path)
    for command in ("freeze", "run", "manual"):
        action = sub.add_parser(command)
        action.add_argument("--case", action="append", required=True)
        action.add_argument("--round-index", type=int, default=0)
        action.add_argument("--seed", type=int, default=42)
        action.add_argument("--prompt-mode", choices=PROMPT_MODES, default=PROMPT_MODES[0])
        action.add_argument("--case-framing", choices=CASE_FRAMINGS, default=CASE_FRAMINGS[0])
        action.add_argument("--output-format", choices=OUTPUT_FORMATS, default=OUTPUT_FORMATS[0])
        action.add_argument("--case-file", type=Path)
        if command != "freeze":
            action.add_argument("--out", type=Path, required=True)
            action.add_argument("--model", action="append", required=True)
        if command == "manual":
            action.add_argument("--answer", action="append", type=Path, required=True)
        if command == "run":
            action.add_argument("--endpoint", default=OPENROUTER)
            action.add_argument("--rounds", type=int, default=1)
            action.add_argument("--retries", type=int, default=0)
            action.add_argument("--temperature", type=float)
            action.add_argument("--max-tokens", type=int)
            action.add_argument("--timeout", type=float, default=120)
    return parser, parser.parse_args(argv)


def report_results(entries):
    results = []
    for entry in entries:
        parsed = [chosen(p) for p in entry["participants"]]
        stats = battle_stats([p["rankings"] for p in parsed if p and p["status"] == "valid"])
        results.append(dict(input=entry["input"], **stats))
    return dict(**validity_rates(entries), battles=results, **aggregates(entries))


def main(argv=None):
    parser, args = parse_args(argv)
    try:
        if args.command == "report":
            entries = read_snapshot(args.snapshot.read_text(encoding="utf-8"))["rounds"]
            print(json_text(report_results(entries)))
            return 0
        if args.case_framing == "project_neutral" and args.case_file:
            raise ValueError("--case-file requires a user-supplied case framing")
        if len(set(args.case)) != len(args.case):
            raise ValueError("Each case may be selected once")
        if args.case_framing != "project_neutral" and len(args.case) != 1:
            raise ValueError("Use one case ID per local case file")
        local_text = args.case_file.read_bytes().decode("utf-8") if args.case_file else None
        repeats = args.rounds if args.command == "run" else 1
        if repeats < 1:
            raise ValueError("--rounds must be positive")
        rounds = [freeze_round(case, index, args.seed, args.prompt_mode, args.case_framing, args.output_format, local_text)
                  for case in args.case for index in range(args.round_index, args.round_index + repeats)]
        if args.command == "freeze":
            print(json_text(rounds[0].to_dict() if len(rounds) == 1 else [r.to_dict() for r in rounds]))
            return 0
        if not 2 <= len(args.model) <= 4 or any(not m.strip() for m in args.model) or len(set(args.model)) != len(args.model):
            raise ValueError("Choose 2–4 distinct model IDs")
        sampling = {}
        if args.command == "run":
            key = os.environ.get("IR_ARENA_API_KEY")
            if not key or not key.strip():
                raise ValueError("Set IR_ARENA_API_KEY for this invocation")
            if any(key in m for m in args.model) or any(key in r.rendered_prompt for r in rounds) or key in args.endpoint:
                raise ValueError("An API credential appears outside its credential field")
            provider = urlsplit(endpoint_url(args.endpoint)).netloc
            if not 0 < args.timeout <= 3600 or not 0 <= args.retries <= 10:
                raise ValueError("Invalid timeout or retry count")
            if args.temperature is not None:
                if not 0 <= args.temperature <= 2:
                    raise ValueError("Temperature must be between 0 and 2")
                sampling["temperature"] = args.temperature
            if args.max_tokens is not None:
                if args.max_tokens < 1:
                    raise ValueError("--max-tokens must be positive")
                sampling["max_tokens"] = args.max_tokens
        else:
            if len(rounds) != 1 or len(args.answer) != len(args.model):
                raise ValueError("Manual mode requires one case and one answer file per model")
            answers = [p.read_bytes().decode("utf-8") for p in args.answer]
        journal_path = args.out.with_suffix(args.out.suffix + ".raw.jsonl")
        entries = []
        with args.out.open("x", encoding="utf-8") as output, journal_path.open("x", encoding="utf-8") as journal:
            for frozen in rounds:
                participants = []
                for index, model in enumerate(args.model):
                    attempts = []
                    if args.command == "manual":
                        attempts.append(capture(frozen, answers[index], model, "local", "manual_paste", {}, None, None, journal))
                    else:
                        for retry in range(args.retries + 1):
                            raw, reported, error = request(args.endpoint, key, model, frozen, sampling, args.timeout)
                            attempt = capture(frozen, raw, model, provider, "cli_benchmark", sampling, reported, error, journal)
                            attempts.append(attempt)
                            if attempt["parsed"]["status"] == "valid" or error == "auth":
                                break
                    participants.append(dict(model_id=model, attempts=attempts))
                entries.append(dict(input=frozen.to_dict(), participants=participants))
            output.write(json_text(snapshot(entries)) + "\n")
        print(json_text(report_results(entries)))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    return 0
