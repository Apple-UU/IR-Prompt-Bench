import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ir_arena_eval import cli
from ir_arena_eval.models import load
from ir_arena_eval.parser import parse
from ir_arena_eval.prompts import freeze_round
from ir_arena_eval.providers import endpoint_url
from ir_arena_eval.snapshot import read_snapshot
from ir_arena_eval.stats import aggregates, battle_stats, chosen, validity_rates

FIXTURES = load("test_fixtures/arena_fixtures")
THEORIES = load("theories")
IDS = [t["id"] for t in THEORIES]
EXAMPLES = {item["name"]: item for item in FIXTURES["parsing"]}


class SharedTests(unittest.TestCase):
    def test_exact_published_values_and_source(self):
        baseline = load("paper_baseline")
        expected = FIXTURES["paper_baseline"]
        cells = summaries = 0
        numbers = []
        for i, prefix in enumerate("AB", 1):
            table = baseline[f"table_{i}"]
            self.assertEqual((table["source"]["page"], table["source"]["table"]), (9+i, i))
            self.assertEqual(list(table["rows"]), expected["order"][i-1])
            for row in table["rows"].values():
                self.assertEqual(list(row["cases"]), [f"{prefix}{j}" for j in range(1, 11)])
                numbers.extend(row["cases"].values())
                cells += len(row["cases"])
                numbers.append(row["published_summary"])
                summaries += 1
        overall = baseline["table_3"]["published_summary"]
        self.assertEqual(list(overall), expected["order"][2])
        self.assertEqual(overall["structural_realism"], 5.15)
        numbers.extend(overall.values())
        self.assertEqual((cells, summaries+len(overall)), (expected["case_cells"], expected["published_summaries"]))
        self.assertTrue(all(v == round(v, 2) for v in numbers))
        digest = hashlib.sha256(json.dumps([round(x*100) for x in numbers], separators=(",", ":")).encode()).hexdigest()
        self.assertEqual(digest, expected["pdf_values_sha256"])

    def test_domain_records(self):
        self.assertEqual(len(IDS), 12)
        self.assertEqual([t["prompt_order_index"] for t in THEORIES], list(range(1, 13)))
        cases = load("cases")
        self.assertEqual([c["id"] for c in cases], [f"{g}{i}" for g in "AB" for i in range(1, 11)])
        for case in cases:
            self.assertTrue(all(case[field] for field in
                                ("description", "factual_sources", "time_cutoff", "domain", "nature", "era", "framing_notes")))

    def test_prompt_is_exact_and_free_text_has_no_suffix(self):
        frozen = freeze_round("A4")
        self.assertEqual(str(load("prompts")["paper_exact"]), FIXTURES["paper_exact"])
        self.assertEqual(frozen.rendered_prompt, FIXTURES["paper_exact"]+"\n\n待解释现象\n"+frozen.case_text)
        self.assertEqual(list(frozen.theory_order), IDS)

    def test_deterministic_freeze_and_independent_mapping(self):
        expected = FIXTURES["freeze"]
        current = freeze_round(**expected["settings"])
        self.assertEqual(current, freeze_round(**expected["settings"]))
        self.assertEqual(list(current.theory_order), expected["theory_order"])
        self.assertEqual(dict(current.blind_label_map), expected["blind_label_map"])
        self.assertEqual({v:k for k,v in current.blind_label_map.items()}, expected["inverse"])
        self.assertEqual(current.input_sha256, expected["input_sha256"])
        self.assertNotEqual(list(current.blind_label_map.values()), list(current.theory_order))
        with self.assertRaises(TypeError):
            current.blind_label_map["理论 A"] = "invalid"
        named = freeze_round(**{**expected["settings"], "prompt_mode": "named_with_premises"})
        self.assertEqual(named.theory_order, current.theory_order)
        for row in THEORIES:
            self.assertIn("："+row["premise"], current.rendered_prompt)
            self.assertIn(row["prompt_name"]+"："+row["premise"], named.rendered_prompt)
            self.assertNotIn(row["prompt_name"], current.rendered_prompt)

    def test_parser_fixtures(self):
        for row in FIXTURES["parsing"]:
            with self.subTest(row=row["name"]):
                parsed = parse(row["raw"], FIXTURES["freeze"]["blind_label_map"] if row["blind"] else None, row["truncated"])
                self.assertEqual(parsed["status"], row["status"], parsed)
                self.assertTrue(set(row["diagnostics"]).issubset(parsed["diagnostics"]), parsed)
        details = parse(EXAMPLES["intro_and_final"]["raw"])["rankings"][0]
        self.assertEqual(details["explanation"], "示例段落")
        self.assertTrue(details["missing_rationale"])

    def test_statistics_fixtures(self):
        for example in FIXTURES["stats"]:
            rankings = [[{"theory": t, "rank": i} for i,t in enumerate(example[k], 1)] for k in ("left", "right")]
            values = battle_stats(rankings)
            for k in ("spearman", "kendall_w", "top1"):
                self.assertEqual(values[k], example[k])

    def test_manual_snapshot_round_trip_and_bad_hash(self):
        config = FIXTURES["round_trip"]
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            paths = [directory / name for name in config["models"]]
            for path, label in zip(paths, config["parser_examples"]):
                path.write_text(EXAMPLES[label]["raw"], encoding="utf-8")
            out = directory / "arena.json"
            args = ["manual", "--case", "A4", "--out", str(out)]
            for path, model in zip(paths, config["models"]):
                args.extend(["--model", model, "--answer", str(path)])
            with contextlib.redirect_stdout(io.StringIO()) as stdout:
                self.assertEqual(cli.main(args), 0)
                report = json.loads(stdout.getvalue())
            serialized = out.read_text()
            restored = read_snapshot(serialized)
            self.assertEqual(restored, read_snapshot(json.dumps(restored, ensure_ascii=False)))
            entry = restored["rounds"][0]
            self.assertEqual([p["model_id"] for p in entry["participants"]], config["models"])
            self.assertEqual([p["attempts"][0]["source"] for p in entry["participants"]], ["manual_paste"]*2)
            self.assertEqual(report["battles"][0]["spearman"], -1)
            self.assertEqual(report, cli.report_results(restored["rounds"]))
            self.assertEqual(len(out.with_suffix(".json.raw.jsonl").read_text().splitlines()), 2)
            entry["input"]["rendered_prompt"] += " "
            with self.assertRaisesRegex(ValueError, "checksum"):
                read_snapshot(json.dumps(restored))

    def test_capture_persists_raw_before_parse(self):
        frozen = freeze_round("A1")
        with tempfile.TemporaryFile("w+", encoding="utf-8") as log:
            def inspect(raw, *args):
                log.seek(0)
                self.assertEqual(json.loads(log.readline())["attempt"]["raw_response"], raw)
                return parse(raw, *args)
            with mock.patch.object(cli, "parse", side_effect=inspect):
                attempt = cli.capture(frozen, EXAMPLES["numbered"]["raw"], "fixture-a", "local", "manual_paste", {}, None, None, log)
            self.assertEqual(attempt["parsed"]["status"], "valid")

    def test_retry_rates_and_cross_case_weighting(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "fixture.json"
            prompts = []
            def response(_endpoint, _key, model, frozen, *_args):
                prompts.append((model, frozen.input_sha256))
                example = "non_capture" if len(prompts) == 1 else "numbered"
                return EXAMPLES[example]["raw"], None, None
            with mock.patch.dict("os.environ", IR_ARENA_API_KEY="fixture-testing-token"), \
                 mock.patch.object(cli, "request", side_effect=response), contextlib.redirect_stdout(io.StringIO()):
                cli.main(["run", "--case", "A1", "--out", str(out), "--model", "fixture-a",
                          "--model", "fixture-b", "--retries", "1"])
            rounds = read_snapshot(out.read_text())["rounds"]
        self.assertEqual(validity_rates(rounds), {"total": 2, "first_attempt_valid_rate": 0.5, "after_retry_valid_rate": 1.0})
        self.assertEqual(len({digest for _,digest in prompts}), 1)
        self.assertEqual(len(rounds[0]["participants"][0]["attempts"]), 2)
        self.assertEqual(chosen(rounds[0]["participants"][0])["status"], "valid")
        summary = aggregates(rounds)
        self.assertEqual(summary["across_cases"][0]["covered_cases"], 1)
        self.assertIsNone(summary["by_case"][0]["scores"][IDS[0]]["sd"])

    def test_endpoint_requires_https(self):
        for endpoint in ("http://example.org", "https://a:b@example.org", "https://example.org/abc?q=x"):
            with self.subTest(endpoint=endpoint), self.assertRaises(ValueError):
                endpoint_url(endpoint)
