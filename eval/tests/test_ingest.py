import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ir_arena_eval.ingest import empty_benchmark, ingest_response, main, parse_issue_form

FIXTURES = json.loads(
    (Path(__file__).resolve().parents[2] / "data" / "test_fixtures" / "arena_fixtures.json").read_text(encoding="utf-8")
)


def _raw(name: str) -> str:
    return next(item["raw"] for item in FIXTURES["parsing"] if item["name"] == name)


class IngestTests(unittest.TestCase):
    def test_ingest_updates_models_and_computes_case_stats(self):
        board = empty_benchmark()
        board, p1 = ingest_response(
            board,
            display_name="Model Alpha",
            provider="Lab A",
            case_id="A4",
            raw_text=_raw("numbered"),
            date_str="2026-12-08",
        )
        self.assertEqual(p1["status"], "valid")
        self.assertEqual(board["evaluated_cases"], ["A4"])
        self.assertEqual(len(board["models"]), 1)
        self.assertEqual(board["case_stats"], {})

        board, _ = ingest_response(
            board,
            display_name="Model Beta",
            provider="Lab B",
            case_id="A4",
            raw_text=_raw("reverse"),
            date_str="2026-12-08",
        )
        self.assertEqual(len(board["models"]), 2)
        self.assertIn("A4", board["case_stats"])
        self.assertEqual(board["case_stats"]["A4"]["kendall_w"], 0.0)
        self.assertEqual(board["case_stats"]["A4"]["top1_agree"], 0)
        self.assertEqual(board["case_stats"]["A4"]["top1_pairs"], 1)
        self.assertEqual(board["overall_pairwise_spearman"]["model-alpha__model-beta"], -1.0)

    def test_ingest_rejects_invalid_output(self):
        with self.assertRaises(ValueError):
            ingest_response(
                empty_benchmark(),
                display_name="Bad Model",
                provider="Lab",
                case_id="A4",
                raw_text=_raw("tie"),
            )

    def test_ingest_supports_neutral_and_original_variants_independently(self):
        board = empty_benchmark()
        board, _ = ingest_response(
            board,
            display_name="Model Alpha",
            provider="Lab A",
            case_id="A4",
            raw_text=_raw("numbered"),
            date_str="2026-12-08",
            variant="neutral",
        )
        board, _ = ingest_response(
            board,
            display_name="Model Alpha",
            provider="Lab A",
            case_id="A4",
            raw_text=_raw("reverse"),
            date_str="2026-12-08",
            variant="original",
        )
        self.assertEqual(board["variants"]["neutral"]["models"][0]["case_top1s"]["A4"], "geopolitics")
        self.assertEqual(board["variants"]["original"]["models"][0]["case_top1s"]["A4"], "symbiosis_theory")
        self.assertEqual(board["models"][0]["case_top1s"]["A4"], "geopolitics")

    def test_parse_issue_form_preserves_markdown_headings_and_strict_variant(self):
        issue_md = (
            "### 模型名称\n\nQwen3-32B\n\n"
            "### 模型提供方\n\nAlibaba\n\n"
            "### 案例提示词版本\n\n原文案例提示词\n\n"
            "### 案例编号\n\nB1 · 美国对伊朗动武\n\n"
            "### 模型完整原始回答\n\n"
            "### 一、理论分析\n部分内容\n\n### 最终排序\n" + _raw("numbered").split("\n", 1)[1]
        )
        parsed = parse_issue_form(issue_md)
        self.assertEqual(parsed["display_name"], "Qwen3-32B")
        self.assertEqual(parsed["provider"], "Alibaba")
        self.assertEqual(parsed["variant"], "original")
        self.assertTrue(parsed["case_id"].startswith("B1"))
        self.assertIn("### 一、理论分析", parsed["raw_text"])
        self.assertIn("### 最终排序", parsed["raw_text"])

        bad_variant_md = issue_md.replace("原文案例提示词", "未知版本")
        with self.assertRaises(ValueError):
            parse_issue_form(bad_variant_md)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bench = tmp_path / "benchmark_runs.json"
            issue_file = tmp_path / "issue.md"
            issue_file.write_text(issue_md, encoding="utf-8")
            self.assertEqual(main(["--benchmark", str(bench), "--from-issue-body", str(issue_file)]), 0)
            saved = json.loads(bench.read_text(encoding="utf-8"))
            self.assertEqual(saved["variants"]["original"]["evaluated_cases"], ["B1"])
            self.assertEqual(saved["variants"]["original"]["models"][0]["display_name"], "Qwen3-32B")

            self.assertEqual(main(["--benchmark", str(bench), "--reset"]), 0)
            reset_data = json.loads(bench.read_text(encoding="utf-8"))
            self.assertEqual(reset_data["models"], [])
            self.assertEqual(reset_data["variants"]["original"]["models"], [])


if __name__ == "__main__":
    unittest.main()
