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
| `unsupported` | 所有首答都同意一项错误结论，只有反例审查才能带来纠正。All drafts agree on a wrong answer. The scripted responder supplies the missing fact only when challenged. |
| `supported` | 相同首答引用同一句原文，检查自动协作能否直接进入检验。Matching drafts quote one shared source. Check whether Auto proceeds straight to review. |
| `direct` | 提取已知编号，检查自动模式能否只调用一次。Check whether Auto retrieves the supplied parcel code with a single call. |
| `two-records` | 出库扫描和到货清点分别证明同一数量。A dispatch scan and a receiving count independently support the same quantity. |
| `reprint` | 两个文件名不同，正文相同，只计一份。Two differently named copies of the same notice count once. |
| `unresolved` | 两份时间表互相矛盾，缺少裁决依据，保留未决状态。Two timetables disagree. Without a deciding record, the result stays open. |

v0.33.5 将 8 道固定题分别交给四种策略，共 32 次回放。最后三题按参与者分配材料。检验者只能引用实际收到的摘录。独立首答和自动协作还会调用客户端的依据匹配逻辑，核对 `matchedDocuments`。例如两份时间表都匹配到了原文，却不能共同证明一个时间，因此 `sources` 为 0，结论记为 `unknown`。独立来源由样例预先标注，实际使用时仍需核实材料的出处和可信度。

In v0.33.5 each of the four strategies runs all eight fixtures, for 32 replays. The last three assign documents to individual participants. Reviewers can quote only the passages they receive. Independent and Auto also check `matchedDocuments` with the client’s evidence matcher. In the timetable case both excerpts match, but they support no common time, so `sources` is zero and the result is `unknown`. Fixtures specify source independence in advance. Real sources still require human verification.

命令还会单独运行 7 项调用检查，结果写入 `checks`，不计入四种策略的汇总。翻译、编程提问和否定句不追加复核，明确要求 JSON 且首答不合格时追加一次。共享或定向附件中的交接示例须原样保留，服务商确认截断时仍须接力。检查未通过时命令会报错退出。

Seven additional dispatch checks appear under `checks`, outside the four strategy totals. Translation, programming questions and negation must avoid an extra review. An explicit JSON request with invalid initial output must trigger one authorized review. Relay must preserve literal examples in shared and individually assigned attachments while still continuing after a confirmed cutoff. A failed check exits with an error.

安装开发依赖后，Token 按 `o200k_base` 估算。未安装分词器时，Token 数显示为未知，JSON 中为 `null`。耗时只计本机回放，随机器负载而变。美元费用留空。

With development dependencies installed, token counts use `o200k_base` estimates. Without the tokenizer they show as unavailable (`null` in JSON). Timing measures local replay and varies with system load. The fixture reports no dollar cost.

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

## v0.33.1 本机实测 / Local comparison

同一台 Windows 电脑使用已登录的 Codex 和本机 Qwen2.5-Coder 1.5B（CPU）。每个版本各跑 6 组，两种模式各做一次，交换先后顺序。题目依次为公告信息提取、库存核算、套餐比较、候选版本筛选、灰度回滚、异步请求乱序排查。每题 5 项，匿名复核最终回答，格式与内容均计分。

The same Windows PC ran six pairs per version with a signed-in Codex client and local Qwen2.5-Coder 1.5B on CPU. Each mode ran once per task, alternating which went first. Tasks covered announcement extraction, stock arithmetic, plan pricing, release selection, a rollout threshold and an asynchronous race. An anonymized review scored each final answer on five criteria including content and format.

| 版本 / Version | 模式 / Mode | 检查通过 / Criteria met | 平均耗时 / Mean seconds | 总 Token / Total tokens | 调用 / Calls |
| --- | --- | ---: | ---: | ---: | ---: |
| 0.33.0 | 自动 / Auto | 23/30 | 14.65 | 112,328 | 18 |
| 0.33.1 | 自动 / Auto | 29/30 | 14.67 | 128,351 | 18 |
| 0.33.0 | 普通并行 / Team | 29/30 | 29.20 | 213,147 | 45 |
| 0.33.1 | 普通并行 / Team | 28/30 | 29.40 | 282,078 | 47 |

千问排在首位，Codex 排在第二位。普通并行固定 Codex 终审，主持人从上版默认千问变为本版自动选择的 Codex。两个模式分别从空档案开始。自动模式改选 Codex 完成两道简单题，改正 JSON 格式和库存数。普通并行分工回退从 6 次降到 0 次，未产生新发言的调用从 11 次降到 6 次，总调用反而增加了 2 次。复核分支另用受控样例测试，这组真实任务没有触发额外复核。

Qwen came first on the shortlist, followed by Codex. Team kept Codex as reviewer. Its lead changed from Qwen by default to Codex by automatic selection. Each mode started with empty profiles. Auto switched the two direct tasks to Codex, fixing the JSON format and stock count. Team fell back to default assignments zero times compared with six previously. Calls without a new contribution dropped from eleven to six, while total calls increased by two. Optional review was tested separately with controlled fixtures. It did not fire in these live runs.

耗时从选模到最终回答，排除预热。新调度器沿用旧版的本机单次调用接口连接 Codex。输入和输出按客户端回报相加，含上下文和可能的缓存。样本很小，不能把百分比当作普遍提速或省钱保证。

Wall time covers routing through final delivery, excluding warm-up. The new scheduler used the previous local single-call interface to reach Codex. Counts sum reported input and output including context and possible cache hits. This small sample cannot establish general speed or billing improvements.
