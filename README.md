# IR Prompt Bench

本仓库记录多款语言模型对 12 种国际关系理论的排序。网页包含模型结果、排序相关性和原论文表 1–3。

在线页面：https://apple-uu.github.io/IR-Prompt-Bench/

## 本地运行网页

需要 Node.js 22.13+ 或 24+：

```bash
cd web
npm ci
npm run dev
```

构建结果位于 `web/dist/`：

```bash
cd web
npm run build
```

## 提交评测结果

从网页复制对应案例的完整提示词，在 GitHub 表单（[.github/ISSUE_TEMPLATE/submit-run.yml](.github/ISSUE_TEMPLATE/submit-run.yml)）填写模型版本、案情版本、案例编号并粘贴完整回答。

## 维护者入库

将 Issue 正文或模型原始回答保存为纯文本，校验后写入 `data/benchmark_runs.json`，检查数据差异后提交数据 PR：

```bash
# 从单条纯文本入库（--variant 可选 original / neutral）
PYTHONPATH=eval python3 -m ir_arena_eval.ingest \
  --model "Qwen3-32B" --provider "Alibaba" \
  --variant original --case A4 --file private/qwen_a4.txt

# 或直接从 Issue 表单正文入库
PYTHONPATH=eval python3 -m ir_arena_eval.ingest \
  --from-issue-body private/issue_12.md
```

## 批量评测

评测脚本需要 Python 3.11 或更高版本，不依赖第三方包。

调用模型接口（密钥通过环境变量 `IR_ARENA_API_KEY` 传入，原始回答先落盘到 `.raw.jsonl` 再解析）：

```bash
mkdir -p private
IR_ARENA_API_KEY="your-key" PYTHONPATH=eval python3 -m ir_arena_eval run \
  --case A4 --case A6 --case B1 --case B6 --rounds 3 --retries 1 \
  --model provider/model-a --model provider/model-b \
  --out private/runs.json
```

解析已保存的回答：

```bash
PYTHONPATH=eval python3 -m ir_arena_eval manual \
  --case A4 --model model-a --model model-b \
  --answer private/a.txt --answer private/b.txt \
  --out private/manual.json
```

生成统计报告：

```bash
PYTHONPATH=eval python3 -m ir_arena_eval report private/runs.json
```

实验参数：

- `--prompt-mode`：`paper_exact`（默认）/ `shuffled_order` / `named_with_premises` / `blind_with_premises`。
- `--case-framing`：`project_neutral`（仓库提供的简化案情，默认）/ `paper_original` / `user_custom` / `user_local_original`。
- `--output-format`：`free_text`（默认）/ `json_prompt_suffix` / `api_structured_json`。

## 测试与部署

Python 测试（仓库根目录）：

```bash
python3 -m unittest discover -s eval/tests -v
```

前端测试与构建（`web/` 目录）：

```bash
npm run sync-data
npm test
npx tsc --noEmit
npm run build
```

部署到子路径时指定 `VITE_BASE_PATH`（可选 `VITE_REPO_URL` 指定仓库地址）：

```bash
cd web
VITE_BASE_PATH=/your-repo-name/ npm run build
```

构建从 `data/` 复制五份公开 JSON。Pages 通过 GitHub Actions 发布（[.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml)），在仓库 **Settings → Pages** 中将来源设为 **GitHub Actions** 即可。

## 文献出处与授权

统一主提示词、案情原文（论文第二节）及基准表 1–3 引自：阎学通、沈宏叡：《国际关系理论解释力的检验及范式启示》，《国际政治科学》2026 年第 11 卷第 4 期，第 4 页、第 10–12 页，DOI: `10.16513/j.cnki.qjip.20261202.002`（[期刊页面](https://gjzzkx.cbpt.cnki.net/portal/journal/portal/client/paper/4036bb8651f9af3ede3fb7c63c601df4)）。

仓库代码与自编简化案情数据采用 MIT 许可证，详见 [LICENSE](LICENSE)。
