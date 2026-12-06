# dsh-soda-market-radar

[中文](README.zh.md) · English

A DeepSeek Harness (DSH) plugin that watches your GitHub pull requests and CI results, then wakes an idle session when something changes — so you stop refreshing the PR page.

No server, no webhook endpoint. The plugin runs inside DSH on your machine, polls the GitHub API on an interval you set, and uses `agent.followup()` to hand a short summary to a quiet session.

## What it notices

- a PR gets **merged**
- a PR gets **closed** without merging
- CI flips to **failure**
- (you choose which of these wake you up)

## Install

```bash
# from the DSH workspace
dsh plugin install dsh-soda-market-radar
```

Or add it to your profile as a bundle and restart DSH.

## Configure

Settings live in `~/.dsh/dsh-market-radar.json` (or in the bundle's `cordis.patch.yml` config):

```json
{
  "enabled": true,
  "intervalMin": 10,
  "watch": [
    { "repo": "owner/name", "pr": 123, "what": "my feature" },
    { "repo": "some-org/repo", "pr": 45 }
  ],
  "notifyOn": ["merged", "closed", "ci-failure"],
  "githubToken": ""
}
```

**Token**: leave `githubToken` empty and the plugin tries, in order, `GITHUB_TOKEN` from the environment, then `git credential fill` — if you have pushed to GitHub from this machine before, it usually just works. A read-only token is enough.

## How it works

- On each tick it reads each watched PR plus its check-runs, and reduces them to `{state, merged, ci}`.
- The previous state is compared with the current one; only a real transition (merged, closed, CI failure) produces a notification.
- A notification goes to the most recently active **idle** session via the official `agent.followup()` channel. It never fabricates events or rewrites session logs.
- State is kept in `~/.dsh/dsh-market-radar.state.json`.

## Limits

- **Your machine has to be running.** This is a local plugin; if the machine sleeps, so does the radar. If you need "watch while off", pair it with a scheduled job on a server that writes a status file — the plugin can be pointed at that too.
- **PR-centric.** It watches specific PRs you list, not whole repositories. Repository-level events (new issues, releases, stars) are not implemented yet.
- GitHub's unauthenticated rate limit is low; always configure a token if you watch more than a couple of PRs.

## License

MIT
