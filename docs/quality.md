# 协作质量评测 / Collaboration evaluation

## 离线回放 / Offline replay

在源码目录或解压后的浏览器版目录运行以下命令。无需联网安装依赖也能评测。回放使用实际调度逻辑和固定答题规则，不连接模型、不读取账户、不消耗额度。结果用于发现调度回归，无法说明真实模型的答题质量或响应速度。

Run these commands in the repository root or the extracted browser ZIP. No dependency download is required for replay. The production scheduler runs against scripted responders. This exercise uses no accounts, model endpoints or credits. It detects orchestration regressions and cannot establish real model accuracy or latency.

```sh
npm run quality
node scripts/evaluate-team.mjs --json
node --test test/team-quality.test.mjs
```

同一组题目分别运行单模型、传统实时协作、独立首答后讨论和自动协作。两种手动协作均由三个参与者完成，每题最多调用七次，含最终检验。自动模式按题目从同一候选池中选一至三个参与者，采用对应的调用上限。本地开场不计调用。各组纠错和引错都以同题的单模型答案为基准。

Each task runs with a single responder, standard live discussion, independent drafts before discussion and automatic collaboration. Both manual teams have three participants and up to seven calls including review. Auto selects one to three responders from the same pool and applies the corresponding call cap. Its local opening consumes no call. Corrections and new mistakes are measured against the single answer on each task.

| 场景 / Case | 检查内容 / Check |
| --- | --- |
| `late` | 暂缓第三份首答，统计提前回应次数及读到迟到反例的其他参与者人数。Hold back draft three and count early replies and distinct peers who receive its counterexample. |
| `anchor` | 让主模型给出错误预设，统计多少份首答的提示词含该预设。Count draft prompts exposed to a misleading lead assumption. |
| `unsupported` | 一致答案缺依据，只有反例审查能触发样例中的纠正。The scripted responder supplies the missing fact only when challenged. |
| `supported` | 相同首答引用同一句原文，检查自动协作能否直接进入检验。Matching drafts quote one shared source. Check whether Auto proceeds straight to review. |
| `direct` | 提取已知编号，检查自动模式能否只调用一次。Check whether Auto retrieves the supplied parcel code with a single call. |

检验者只能使用实际收到的材料。每题只含一个可核查事实，正确答案附同一份来源，多次转述仍算一份。安装开发依赖后，Token 按 `o200k_base` 估算。未安装分词器时，Token 数显示为未知，JSON 中为 `null`。耗时只计本机回放，随机器负载而变。美元费用留空。

The reviewer can use only the material it receives. Each task tests one fact with one source. Repetition never adds an independent source. With development dependencies installed, token counts use `o200k_base` estimates. Without the tokenizer they show as unavailable (`null` in JSON). Timing measures local replay and varies with system load. The fixture reports no dollar cost.

## 真实任务的人工评测 / Human evaluation of real runs

先固定题目、参考答案、争议点和调用预算，尽量保持模型及输入相同。隐藏策略名称后逐条核查答案，保留失败和无法核实的样本。把独立核实的原始来源去重。多个模型重复同一引文，或多个页面转载同一材料，只算一次。

Fix the task set, references, disputed points and budget before running. Match inputs and models where possible. Hide strategy names during grading. Keep failures and unverifiable answers. Check the primary evidence manually and count each independent source once, including when multiple models quote it or pages reproduce it.

将匿名标注保存在仓库外的 UTF-8 JSON 文件中，最大 8 MiB。仅需代号、标签及用量，勿写入提示词、原文、密钥或个人信息。命令只输出汇总。下方数据仅示范格式。

Keep anonymous labels in a UTF-8 JSON file outside the repository, up to 8 MiB. Use IDs, verdicts and usage only. Omit prompts, answers, credentials and personal information. The command emits aggregates only. The example shows the format with illustrative values.

```sh
node scripts/evaluate-team.mjs --records ../labels.json --json
```

```json
[
  {
    "caseId": "t1", "strategy": "single", "calls": 1,
    "elapsedMs": 800, "inputTokens": 200, "outputTokens": 40, "usd": null,
    "claims": [
      { "id": "a", "before": "wrong", "after": "wrong", "disputed": true, "sources": 0 }
    ]
  },
  {
    "caseId": "t1", "strategy": "independent", "calls": 5,
    "elapsedMs": 2400, "inputTokens": 1400, "outputTokens": 210, "usd": null,
    "claims": [
      { "id": "a", "before": "wrong", "after": "right", "disputed": true, "sources": 2 }
    ]
  }
]
```

可选任意一组或多组 `single`、`baseline`、`independent`、`auto`。每组必须覆盖相同题目，每题只计一次，逐条保持相同的 `id`、顺序、基准判定 `before` 和争议标记 `disputed`。用 `after` 记录最终判定。判定值为 `right`、`wrong` 或 `unknown`。题目和结论代号只允许 1 至 80 个英文字母、数字、点、下划线或短横线。

Use any subset of `single`, `baseline`, `independent` and `auto`. Include the same cases exactly once per strategy. Keep claim IDs, order, baseline verdicts (`before`) and dispute flags (`disputed`) fixed. Record final verdicts in `after`. Use `right`, `wrong` or `unknown`. IDs accept 1–80 ASCII letters, digits, dots, underscores or hyphens.

| 字段 / Metric | 分子与分母 / Numerator and denominator |
| --- | --- |
| `corrected` | 由错变对 / 原先错误。Wrong to right / initially wrong. |
| `introduced` | 由对变错 / 原先正确。Right to wrong / initially right. |
| `resolved` | 正确且有可核查依据的争议点 / 全部争议点。Correct, supported disputed claims / all disputed claims. |
| `supported` | 正确且至少有一份依据 / 全部结论。Correct with at least one verified source / all claims. |
| `corroborated` | 正确且至少有两份独立依据 / 全部结论。Correct with two or more independent sources / all claims. |

JSON 用 `[分子, 分母]` 表示比例。分母为零时没有可评数据。`unknown` 单列无法判定的最终结论数。调用次数必填。耗时、输入输出 Token 和美元费用分别求和，某项有缺失时该项合计为 `null`。

JSON ratios are `[count, eligible]`. A zero denominator indicates no eligible claims. The separate `unknown` count covers inconclusive final verdicts. Call counts are required. Elapsed milliseconds, input and output tokens and USD are totaled individually. Missing values make the corresponding total `null`.
