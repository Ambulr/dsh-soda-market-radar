# dsh-soda-market-radar

[中文](README.zh.md) · English

A DeepSeek Harness (DSH) plugin that watches the GitHub pull requests you care about, and wakes an idle session when one gets merged, closed, or its CI turns red — so you stop refreshing the PR page.

Runs entirely on your machine: no server, no webhook endpoint, no account to create beyond a GitHub token.

## What it notices

**Specific PRs** (one per row):

- **merged** / **closed** without merging
- CI flips to **failure**
- **new comments** / new **reviews** / new **inline review comments**
- **labels changed**
- **new commits pushed**

**Your own repositories** (optional):

- **star count changes** — by percentage: 5% is the trigger; small repos (under 20 stars) treat a single new star as news
- **new issues** — filtered by keyword, so only ones that mention your repo get through
- **new pull requests** — same keyword filter; a big repository would otherwise bury you

Each category can be switched off independently.

> ⚠️ **This full list needs the cloud collector.** "Plan 1 · plain local polling" keeps the plugin dependency-free and therefore only watches **merged / closed / CI failure**; comments, reviews, labels, stars and issues require the cloud collector (plans 2 and 3).

## Install

```bash
dsh plugin install <this-directory>
```

Or use `plugin_manager install_bundle` to add it to the current profile. Restart DSH afterwards, then open **Settings → 市场雷达** (Market Radar).

> `dsh plugin remove` has been known to wipe the profile's bundle list — back up `package.json` before uninstalling.

## Configure (no JSON editing needed)

The settings page gives you:

- **A watch list** — add a row per PR: repository (`owner/name`), PR number, optional note. Remove rows with one click.
- **Polling interval** and an enable switch.
- **Which changes should wake you.**
- **GitHub token** — leave it empty and the plugin falls back to `GITHUB_TOKEN` or your local `git credential`; on a machine that already pushes to GitHub it usually just works. Read-only scope is enough.
- A **"Check now"** button and a live panel showing each watched PR's current state and the last change it saw.

Configuration is stored in `~/.dsh/dsh-market-radar.json` if you prefer to edit it by hand:

```json
{
  "enabled": true,
  "intervalMin": 10,
  "watch": [
    { "repo": "owner/name", "pr": 123, "what": "my feature" }
  ],
  "notifyOn": ["merged", "closed", "ci-failure"],
  "githubToken": ""
}
```

## How it works

- On each tick the plugin reads every watched PR plus its check-runs, and reduces them to `{state, merged, ci}`.
- The previous state is kept in `~/.dsh/dsh-market-radar.state.json`; only a real transition (merged / closed / CI failure) produces a notification.
- A notification is delivered to the most recently active **idle** session through the official `agent.followup()` channel. It never fabricates events or rewrites session logs.

## Three ways to run it

Same code, pick what fits your machine:

| Mode | Good for | What it does |
|---|---|---|
| **Local polling** (default) | Machines that stay awake | The plugin polls GitHub itself and wakes you on changes |
| **Cloud + read on session start** | Not wanting to be interrupted mid-conversation | A cloud collector watches 24/7 and writes a state file; each session start reads it and reports what is owed |
| **Cloud + read on start + in-session polling** | Wanting to hear about changes promptly | On top of the previous mode, the plugin also watches the state file during a session and wakes you |

The latter two need a collector of your own (e.g. a Worker on Cloudflare that drains results to disk). Pick the mode in the settings page; the underlying flags are hidden.

**Nothing is reported twice**: a change is produced once by the collector and enters the `pending` queue; the session-start reminder and the in-session plugin race to consume it, and consumed items move to `log` (with `reportedBy` / `reportedAt`) as an archive.

## Keep-alive: collect even when DSH is not running

In `file` mode a collector script drains cloud events into a local file. Normally the plugin and the session-start check trigger it — which means **nothing drains while DSH is closed**, and after a reboot you may wait a long time for fresh data.

Turn on **"Autostart (keep-alive)"** and the plugin registers a **per-user** Windows scheduled task (no administrator, no UAC prompt):

- runs the collector every 30 minutes
- starts within 30 minutes of logon

**It turns itself off**: switching to plain local polling, disabling the plugin, or clearing the collector script deletes the task — no orphaned scheduler entries left running.

> Before uninstalling the plugin, flip that switch off, or run `schtasks /Delete /TN DSH-MarketRadar-Pull /F`.

## What happens if your machine is off for a long time

The cloud half keeps running (it is not on your machine): one collection pass every 30 minutes, events go to a queue. When you boot again:

1. The plugin notices its snapshot is stale and pulls once
2. It drains every event you have not been told about yet
3. **If more than 20 piled up, they are drained at once and merged into one summary** — not drip-fed over a dozen rounds

Two limits worth knowing:

- **Switching to plain local polling leaves the cloud half running** (it lives on Cloudflare, not on your machine). The cost is tiny: ~20 GitHub requests every 30 minutes against a 5000/hour budget on the same token — under 1%. Delete the trigger in the Cloudflare dashboard if you want it gone.
- **The cloud queue keeps the latest 200 events.** If more than 200 changes happen while you are away, older ones roll off. That only bites on very busy repositories.
- **If the cloud event stream is reset** (namespace swapped, KV cleared), the plugin notices that its local progress is ahead of the cloud, resets itself and says so — instead of silently receiving nothing forever.

## Advanced: read from an external collector

By default the plugin queries GitHub itself (`local` mode). If your machine sleeps a lot and you would rather have something always-on do the watching, point `source` at a state file:

```json
{
  "source": "file",
  "stateFile": "C:\\path\\to\\state.json",
  "staleMin": 60
}
```

The file must have this shape:

```json
{
  "pulledAt": "2026-12-07T04:44:20Z",
  "prs": {
    "owner/name#123": { "state": "open", "merged": false, "ci": "success" }
  }
}
```

`pulledAt` older than `staleMin` counts as stale. Use `both` to fall back to a direct GitHub query when the file goes stale — that way a broken collector degrades instead of going silent.

## Limits

- **Your machine has to be running.** This is a local plugin; if the machine sleeps, so does the radar.
- **PRs come first; only three repository-level things.** Every listed PR is watched; at repository level it watches stars / new issues / new PRs — not releases, forks, or discussions.
- **Plan 1 only covers three kinds.** Local-only mode stays dependency-free and only sees merged / closed / CI failure.
- Always configure a token if you watch more than a couple of PRs — GitHub's unauthenticated rate limit is low.

## License

MIT

## Which plan should I use

| | Plan 1 · local only | Plan 2 · cloud watches, read at session start | Plan 3 · cloud watches, also polls mid-session |
|---|---|---|---|
| Need your own server | no | yes | yes |
| Keeps watching while the machine sleeps | no | **yes** | **yes** |
| Interrupts you mid-session | yes | **no** | yes |
| Kinds it can watch | merged / closed / CI | all | all |
| Plugin needs a token | yes | no (the collector has it) | no (the collector has it) |
| Best for | always-on machine, a few PRs | do not want interruptions | want to know immediately |
| Autostart | unnecessary | recommended | recommended |

## FAQ

**Not getting notifications?** Check in this order:

1. Open the settings page — any red text? How old is "last check"?
2. Is "pending" zero or piling up? A pile means nothing consumed it (probably no idle session to wake).
3. Plans 2 and 3 also need the collector running: how fresh is the state file? The panel warns when it goes stale.
4. Plan 1: make sure a token was found — the panel says so directly.

**The state file always says "stale"?**

The collector is not updating it. Turn on "Autostart (keep-alive)" so it runs on a schedule, or run the collector once by hand and read what it complains about.

**What token permissions?**

Read-only is enough — plain metadata read on public repositories. Leave it empty and the plugin tries `GITHUB_TOKEN`, then your local `git credential`.

**Will it interrupt me?**

Plan 2 does not (it only surfaces what you missed when a session starts). Plan 3 wakes you mid-session. If that is too much, switch off the kinds you do not care about or use plan 2.

**Does it send my data anywhere?**

Plan 1 only reads from GitHub; nothing leaves your machine. Plans 2 and 3 talk to **your own** collector, not to any third-party service.

**How many PRs can it watch?**

The panel allows up to 50 (about 4 requests per PR per round). A GitHub token gives 5000 requests/hour — plenty.
