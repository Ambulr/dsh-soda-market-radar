/**
 * dsh-soda-market-radar — GitHub 变化的监视器（Host 半）
 *
 * 干什么：按你自己配的清单，定期查 GitHub 上的 Pull Request / CI 结果，
 * 状态一变就顺着官方通道（agent.followup）唤醒一个空闲会话，让模型自己决定要不要处理。
 * 不依赖任何外部服务 —— 只要本机开着、DSH 在跑，它就能工作。
 *
 * 为什么自己轮询而不是 webhook：插件跑在本机，没有公网入口；轮询最省事，
 * 5–10 分钟一次对「等 PR 合并」这种节奏完全够，GitHub API 的免费额度也撑得住。
 *
 * 配置写在 `~/.dsh/dsh-market-radar.json`（设置页或手改都行）：
 *   {
 *     "enabled": true,
 *     "intervalMin": 10,
 *     "watch": [
 *       { "repo": "owner/name", "pr": 12, "what": "某功能" },
 *       { "repo": "owner/other", "pr": 34 }
 *     ],
 *     "notifyOn": ["merged", "closed", "ci-failure", "issue", "star"]
 *   }
 *
 * token 的取法（按顺序）：配置里的 githubToken → 环境变量 GITHUB_TOKEN →
 * git credential（本机推过 GitHub 就能直接用）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const CONFIG_FILE = path.join(DSH_HOME, 'dsh-market-radar.json');
const STATE_FILE = path.join(DSH_HOME, 'dsh-market-radar.state.json');

export const name = 'dsh-soda-market-radar';
export const inject = ['agents'];

const DEFAULTS = {
  enabled: true,
  intervalMin: 10,
  /** 一次最多查多少个 PR（防止被自己配爆） */
  maxWatch: 30,
  watch: [],
  notifyOn: ['merged', 'closed', 'ci-failure'],
  githubToken: '',
};

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...readJson(CONFIG_FILE, {}), ...(config || {}) };
  const radar = new Radar(ctx, cfg);
  ctx.effect(() => radar.start());
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
  } catch {
    /* 只读环境就跳过 */
  }
}

function agentIdOf(agent) {
  return agent?.sessionId || agent?.id || null;
}

function isSubagent(agent) {
  const id = String(agentIdOf(agent) || '');
  return /subagent|child/i.test(id) || agent?.isSubagent === true;
}

function resolveToken(cfg) {
  if (cfg.githubToken) return String(cfg.githubToken);
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    const out = execFileSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
      timeout: 5000,
    });
    return (out.match(/^password=(.+)$/m) || [])[1] || '';
  } catch {
    return '';
  }
}

function summarizeCi(data) {
  const runs = (data && data.check_runs) || [];
  if (!runs.length) return 'none';
  if (runs.some((r) => r.status !== 'completed')) return 'pending';
  return runs.every((r) => r.conclusion === 'success') ? 'success' : 'failure';
}

/** 把一次 PR 的当前状态压成可比较的小对象 */
async function readPr(headers, item) {
  const base = 'https://api.github.com/repos/' + item.repo;
  const prRes = await fetch(base + '/pulls/' + item.pr, { headers });
  if (!prRes.ok) return null;
  const pr = await prRes.json();
  let ci = 'none';
  if (pr.head && pr.head.sha) {
    try {
      const ciRes = await fetch(base + '/commits/' + pr.head.sha + '/check-runs', { headers });
      if (ciRes.ok) ci = summarizeCi(await ciRes.json());
    } catch {
      /* 忽略 */
    }
  }
  return { state: pr.state, merged: Boolean(pr.merged_at), ci };
}

class Radar {
  constructor(ctx, cfg) {
    this.ctx = ctx;
    this.cfg = cfg;
    this.state = readJson(STATE_FILE, { prs: {}, lastPollAt: null });
    this.lastActive = new Map();
    this.busy = false;
    this.timer = null;
  }

  start() {
    const run = () => {
      this.tick().catch(() => {});
    };
    run();
    this.timer = setInterval(run, Math.max(1, this.cfg.intervalMin) * 60_000);
    if (this.timer.unref) this.timer.unref();
    return () => {
      clearInterval(this.timer);
      this.timer = null;
    };
  }

  async tick() {
    if (!this.cfg.enabled || this.busy) return;
    this.markActivity();

    const token = resolveToken(this.cfg);
    if (!token) return;
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'dsh-soda-market-radar',
    };

    this.busy = true;
    try {
      const items = (this.cfg.watch || []).slice(0, this.cfg.maxWatch);
      const next = { ...this.state.prs };
      const changes = [];

      for (const item of items) {
        if (!item || !item.repo || !item.pr) continue;
        const key = item.repo + '#' + item.pr;
        let cur = null;
        try {
          cur = await readPr(headers, item);
        } catch {
          continue;
        }
        if (!cur) continue;
        const prev = this.state.prs[key];
        next[key] = cur;
        if (!prev) continue;
        const kind =
          cur.merged && !prev.merged ? 'merged'
          : cur.state !== prev.state ? 'closed'
          : cur.ci !== prev.ci ? 'ci-' + cur.ci
          : null;
        if (kind && this.wants(kind)) {
          changes.push({ key, kind, from: prev, to: cur, what: item.what || '' });
        }
      }

      this.state = { ...this.state, prs: next, lastPollAt: new Date().toISOString() };
      writeJson(STATE_FILE, this.state);

      if (changes.length) this.notify(changes);
    } finally {
      this.busy = false;
    }
  }

  wants(kind) {
    const list = this.cfg.notifyOn || [];
    if (list.includes(kind)) return true;
    if (kind.startsWith('ci-') && list.includes('ci-failure')) {
      return kind === 'ci-failure';
    }
    return false;
  }

  markActivity() {
    const now = Date.now();
    for (const agent of this.liveAgents()) {
      const id = agentIdOf(agent);
      if (!id) continue;
      if (agent.status !== 'idle') this.lastActive.set(id, now);
      else if (!this.lastActive.has(id)) this.lastActive.set(id, now);
    }
  }

  liveAgents() {
    let list = [];
    try {
      const service = this.ctx?.agents;
      if (service && typeof service.list === 'function') list = service.list() || [];
    } catch {
      /* 忽略 */
    }
    return list.filter((agent) => agent && !isSubagent(agent));
  }

  pickTarget() {
    const idle = this.liveAgents().filter((agent) => agent.status === 'idle' && agentIdOf(agent));
    if (!idle.length) return null;
    idle.sort((a, b) => {
      const ta = this.lastActive.get(agentIdOf(a)) ?? 0;
      const tb = this.lastActive.get(agentIdOf(b)) ?? 0;
      return tb - ta;
    });
    return idle[0];
  }

  notify(changes) {
    const target = this.pickTarget();
    if (!target) return;
    const lines = changes.map((c) => {
      const head = '#' + c.key.split('#')[1] + ' ' + (c.what ? c.what + ' ' : '');
      const tail = c.kind === 'merged' ? '已合并' : c.kind === 'closed' ? '被关闭' : 'CI ' + c.to.ci;
      return head + '：' + JSON.stringify(c.from) + ' → ' + JSON.stringify(c.to) + '（' + tail + '）';
    });
    const text = ['[市场雷达] GitHub 有变化：', ...lines, '', '要不要看一眼？'].join('\n');
    try {
      if (typeof target.followup === 'function') target.followup(text);
    } catch {
      /* 忽略 */
    }
  }
}
