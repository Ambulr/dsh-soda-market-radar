# dsh-soda-market-radar

中文 · [English](README.md)

一个 DeepSeek Harness（DSH）插件：替你盯着你关心的 GitHub Pull Request，某个被合并、被关闭、或 CI 变红时，把一个空闲会话唤醒——不用再手动刷 PR 页面。

全程跑在你本机：不需要服务器、不需要 webhook、除了一个 GitHub token 之外不用注册任何东西。

## 它盯什么

- PR 被**合并**
- PR 被**关闭**（没合并）
- CI 变成 **failure**

三种都可以各自开关。

## 安装

把 bundle 加进你的 DSH profile，重启 DSH。重启后打开 **设置 → 市场雷达**，图形化配置。

## 配置（不用手改 JSON）

设置页里能改：

- **监控列表**——一行一个 PR：仓库（`owner/name`）、PR 号、可选说明；点「删除」移掉一行。
- **轮询间隔**和总开关。
- **哪些变化要叫醒你**。
- **GitHub token**——留空会依次尝试 `GITHUB_TOKEN` 和本机 `git credential`；这台机器往 GitHub 推过东西的话通常直接就能用。只读权限就够。
- **「立即检查」**按钮，以及一块实时状态：每个被盯的 PR 现在什么状态、最近一次变化是什么。

配置存在 `~/.dsh/dsh-market-radar.json`，想手改也行：

```json
{
  "enabled": true,
  "intervalMin": 10,
  "watch": [
    { "repo": "owner/name", "pr": 123, "what": "我的功能" }
  ],
  "notifyOn": ["merged", "closed", "ci-failure"],
  "githubToken": ""
}
```

## 它怎么工作

- 每次轮询读一遍被盯的 PR 和它的 check-runs，压成 `{state, merged, ci}`。
- 上一次的状态存在 `~/.dsh/dsh-market-radar.state.json`；只有真的迁移（合并 / 关闭 / CI 挂）才会通知。
- 通知走官方 `agent.followup()` 通道，递给最近活跃的**空闲**会话。不编事件、不改会话日志。

## 进阶：读外部采集器的结果

默认插件自己查 GitHub（`local`）。如果你的机器经常休眠、想让一个常驻的东西替你盯，可以把 `source` 指到状态文件：

```json
{
  "source": "file",
  "stateFile": "C:\\path\\to\\状态.json",
  "staleMin": 60
}
```

文件长这样：

```json
{
  "pulledAt": "2026-12-07T04:44:20Z",
  "prs": {
    "owner/name#123": { "state": "open", "merged": false, "ci": "success" }
  }
}
```

`pulledAt` 超过 `staleMin` 分钟没更新就算过期。用 `both` 可以在文件过期时回落成自己查 GitHub —— 采集器挂了只是降级，不会静默停摆。

## 限制

- **本机必须开着。** 这是本地插件，机器睡了它也跟着睡。
- **以 PR 为中心。** 盯的是你列出来的 PR，不是整个仓库；仓库级事件（新 issue、release、star）还没做。
- 盯两个以上 PR 就一定配 token，GitHub 未认证的限流很低。

## 许可

MIT
