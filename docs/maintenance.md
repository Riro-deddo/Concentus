# 维护 GitHub 备用目录

[Catalog maintenance](../.github/workflows/catalog.yml) 在 `main` 分支上每天 UTC 03:17（北京时间 11:17）运行。也可在 [Actions](https://github.com/Riro-deddo/Concentus/actions/workflows/catalog.yml) 点 **Run workflow** 并选择 `main`。工作流仅处理公开的模型目录，用户本地工作台可以独立更新。

## 日常运行

1. 工作流用 Node.js 24 运行 `node --test`。测试失败时不会发布。
2. [维护脚本](../scripts/catalog.mjs) 直接读取 [OpenRouter 公开模型列表](https://openrouter.ai/api/v1/models)，只保留可识别的文本对话模型。请求不需要模型服务的密钥。工作流不会访问用户账号、任务或本机缓存。
3. 按模型 ID 排序并比较内容。仅当公开字段变化时，才把 [router.json](https://github.com/Riro-deddo/Concentus/blob/catalog/router.json) 提交到独立的 `catalog` 分支。日期记录最近一次内容变化的 UTC 时间，正常复查不会刷新日期。请勿把这个数据分支合入主分支。
4. 备用目录只包含模型 ID、名称、版本标识、上下文与输出长度、价格、创建时间、下架日期和开放权重标记。价格以美元每百万个 token 计，未知值为 `null`。目录不含评分、平台密钥、推理地址或程序代码。榜单的更新由客户端自己完成。

在本地运行 `node scripts/catalog.mjs` 可检查实时目录及已知映射，无需安装依赖，不写文件或创建提交。

## 遇到异常

| 情况 | 工作流行为 | 维护者操作 |
| --- | --- | --- |
| 上游临时不可用 | 保留旧目录，标记运行失败 | 等下次运行，或在 Actions 手动重试 |
| 目录格式失效、可识别模型不足 50 款或比上次减少超过 25% | 暂停发布并生成复核报告 | 核对上游变化，必要时修正 [字段解析](../server/feeds.mjs) 和测试 |
| [已知路由](../shared/routes.json) 中的 ID 消失 | 发布通过完整性检查的目录，并报告缺失的 ID | 核对模型改名或下架情况，明确对应版本后再改映射 |
| 写入目录被分支策略阻止 | 在工作流附件中保存通过检查的备用文件 | 下载 `catalog-review`，核对分支保护规则及写入权限 |

复核报告位于专用分支 `automation/catalog-review` 的 `docs/catalog-review.md`。内容变化时更新该文件，已有草稿 PR 会沿用同一分支。自动化不会修改主分支上的模型映射，也不会自动合并。处理完毕后，保留经过测试的修正，移除报告并删除已完成的复核分支。

工作流只使用 GitHub 内置的 `GITHUB_TOKEN`，申请 `contents: write` 和 `pull-requests: write`。若仓库[限制 GitHub Actions 创建 PR](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)，运行记录会给出[手动创建复核 PR 的链接](https://github.com/Riro-deddo/Concentus/compare/main...automation/catalog-review?expand=1)。也可以下载 `catalog-review` 附件，默认保留 14 天。工作流不会更改仓库权限。

GitHub 可能在公开仓库连续 60 天没有活动后暂停定时任务。若发现长时间没有运行记录，请按 [GitHub 说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows) 在 Actions 中重新启用。
