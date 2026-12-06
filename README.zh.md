# dsh-soda-market-radar

中文 · [English](README.md)

一个 DeepSeek Harness（DSH）插件：替你盯着 GitHub 上的 Pull Request 和 CI，有变化就把一个空闲会话唤醒——不用再手动刷 PR 页面。

没有服务器、不需要公网入口。插件跑在你本机的 DSH 里，按设定的间隔轮询 GitHub API，变化时用 `agent.followup()` 把一段摘要递进安静的会话。

## 它盯什么

- PR 被**合并**
- PR 被**关闭**（没合并）
- CI 变成 **failure**
- （哪些要唤醒你，自己选）

## 安装

```bash
# 在 DSH 工作区里
dsh plugin install dsh-soda-market-radar
```

或者把它作为 bundle 加进 profile 再重启 DSH。

## 配置

配置在 `~/.dsh/dsh-market-radar.json`（也可以写进 bundle 的 `cordis.patch.yml`）：

```json
{
  "enabled": true,
  "intervalMin": 10,
  "watch": [
    { "repo": "owner/name", "pr": 123, "what": "我的功能" },
    { "repo": "some-org/repo", "pr": 45 }
  ],
  "notifyOn": ["merged", "closed", "ci-failure"],
  "githubToken": ""
}
```

**token**：`githubToken` 留空时，插件依次尝试环境变量 `GITHUB_TOKEN`、`git credential fill`——只要这台机器往 GitHub 推过东西，通常直接就能用。只读权限的 token 足够。

## 它怎么工作

- 每次轮询读一遍被盯的 PR 和它的 check-runs，压成 `{state, merged, ci}`。
- 和上一次比，只有真的迁移（合并 / 关闭 / CI 挂）才会通知。
- 通知走官方 `agent.followup()` 通道，递给最近活跃的**空闲**会话。不编事件、不改会话日志。
- 状态存 `~/.dsh/dsh-market-radar.state.json`。

## 限制

- **本机必须开着。** 这是本地插件，机器睡了它也跟着睡。要「关机也盯」，得配一台定时写状态文件的服务器，插件可以改指向那个文件。
- **以 PR 为中心。** 盯的是你列出来的 PR，不是整个仓库；仓库级事件（新 issue、release、star）还没做。
- GitHub 未认证的限流很低，盯两个以上 PR 就一定配 token。

## 许可

MIT
