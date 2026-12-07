/**
 * dsh-soda-market-radar — GitHub 变化的监视器（Host 半）
 *
 * 一份代码，两种采集来源：
 *   local  插件自己查 GitHub API（默认，纯本地，开箱即用）
 *   file   读另一个程序写好的状态文件（比如你自己搭的云端采集器，把结果落盘）
 *   both   先读文件，文件过期再走 local
 *
 * 数据流：采集 → 与上一轮比对 → 有真变化就 agent.followup 叫醒一个空闲会话。
 * 不编事件、不改会话日志；唤醒走 DSH 官方通道。
 *
 * 配置在 `~/.dsh/dsh-market-radar.json`（设置页可改）：
 *   enabled / source / intervalMin / staleMin / stateFile
 *   watch      要盯的 PR：[{ repo: 'owner/name', pr: 123, what: '说明' }]
 *   notifyOn   哪些变化要提醒：merged / closed / ci-failure
 *   githubToken  GitHub token；留空依次用 GITHUB_TOKEN、git 凭据
 *
 * 状态文件的格式（file 模式要读的）：
 *   { "pulledAt": "2026-12-07T04:44:20Z",
 *     "prs": { "<repo>#<pr>": { "state": "open", "merged": false, "ci": "success" } } }
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const CONFIG_FILE = path.join(DSH_HOME, 'dsh-market-radar.json');
const STATE_FILE = path.join(DSH_HOME, 'dsh-market-radar.state.json');
const ROUTE_BASE = '/dsh-market-radar';

/** 所有能被提醒的事件类型（设置页按组展示） */
const ALL_EVENT_TYPES = [
  'merged', 'closed', 'ci-failure',
  'comment', 'review', 'inline-comment',
  'labels', 'push',
  'star', 'issue', 'new-pr',
];

export const name = 'dsh-soda-market-radar';
export const inject = ['agents', 'webServer', 'connection'];

const DEFAULTS = {
  enabled: true,
  source: 'local',
  intervalMin: 10,
  staleMin: 60,
  stateFile: '',
  collectScript: '',
  autostart: false,
  pollInSession: true,
  watch: [],
  notifyOn: ALL_EVENT_TYPES.slice(),
  githubToken: '',
};

export function apply(ctx, config) {
  // 优先级：内置默认 < DSH 下发的（cordis.patch.yml 里的）< 用户配置文件。
  // 用户文件必须最后合并 —— 否则 patch 里的空默认值（watch: []）会把用户填的列表盖掉。
  const cfg = { ...DEFAULTS, ...(config || {}), ...readJson(CONFIG_FILE, {}) };
  const radar = new Radar(ctx, cfg);
  ctx.effect(() => {
    const stopLoop = radar.start();
    const stopRoutes = radar.registerRoutes();
    return () => {
      try { stopLoop?.(); } catch {}
      try { stopRoutes?.(); } catch {}
    };
  });
}

/* ---------------- 小工具 ---------------- */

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
  } catch {}
}

function agentIdOf(agent) {
  return agent?.sessionId || agent?.id || null;
}

function isSubagent(agent) {
  const id = String(agentIdOf(agent) || '');
  return /subagent|child/i.test(id) || agent?.isSubagent === true;
}

/** 把一条事件说成人话 */
/** 标题太长会把一条通知撑满屏，截一下 */
function shortTitle(t) {
  const one = String(t || '').replace(/\s+/g, ' ').trim();
  return one.length > 56 ? one.slice(0, 56) + '…' : one;
}

function describeEvent(c, type) {
  switch (type) {
    case 'merged': return '已合并';
    case 'closed': return '被关闭';
    case 'ci-failure': return 'CI 挂了';
    case 'comment': return (c.n ? '有 ' + c.n + ' 条新评论' : '有新评论');
    case 'review': return (c.n ? '有 ' + c.n + ' 条新 review' : '有新 review');
    case 'inline-comment': return (c.n ? '有 ' + c.n + ' 条行内批注' : '有新行内批注');
    case 'labels': return '标签变了';
    case 'push': return '推了新提交';
    case 'star': {
      const parts = ['star 新增 ' + (c.diff || 1) + ' 个'];
      if (c.weekTotal) parts.push('本周累计 ' + c.weekTotal);
      if (c.todayStars) parts.push('今天 ' + c.todayStars);
      return parts.join('，') + '（现在 ' + (c.to || 0) + '）';
    }
    case 'issue': return '新 issue' + (c.title ? '：' + shortTitle(c.title) : '');
    case 'new-pr': return '新 PR' + (c.title ? '：' + shortTitle(c.title) : '');
    default: return type || '有变化';
  }
}

/* ---------------- 开机自启（Windows 计划任务） ---------------- */

const TASK_NAME = 'DSH-MarketRadar-Pull';

/** 什么情况下应该让采集脚本开机自启：只在「本机要跑采集」的模式下才需要 */
function wantsAutostart(cfg) {
  if (!cfg.enabled) return false;
  const source = cfg.source || 'local';
  // local 模式插件自己查 GitHub，本机采集脚本根本没用途
  if (source === 'local') return false;
  return Boolean(cfg.autostart && cfg.collectScript);
}

function taskInstalled() {
  try {
    execFileSync('schtasks.exe', ['/Query', '/TN', TASK_NAME, '/FO', 'LIST'], {
      stdio: 'ignore',
      timeout: 15_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/** 找真正的 node：Electron 主进程里 process.execPath 是应用本身，拿它当解释器会再拉起一个 DSH */
function nodeExecutable() {
  if (!process.versions.electron) return process.execPath;   // 纯 node 环境直接用
  const candidates = [
    // DSH 自带的运行时（安装目录旁边）
    path.join(path.dirname(process.execPath), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch {}
  }
  // 找不到就把 ELECTRON_RUN_AS_NODE 交给命令自己设（wrapper 里处理）
  return null;
}

/** 计划任务直接跑 console 程序一定会闪一个窗口；写个 VBS 用 wscript 以隐藏模式拉起 */
function installHiddenLauncher(script) {
  const node = nodeExecutable();
  const cmd = node
    ? `"${node}" "${script}"`
    : `cmd /c set ELECTRON_RUN_AS_NODE=1&&"${process.execPath}" "${script}"`;
  const vbs = path.join(path.dirname(script), 'radar-pull-hidden.vbs');
  // VBS：Run 的命令串里每个 " 要写成 ""；0 = 隐藏窗口，False = 不等待。
  // 必须写 UTF-16LE + BOM —— VBScript 默认按 ANSI 读文件，UTF-8 中文路径会乱码（2026-12-07 修）
  fs.writeFileSync(
    vbs,
    Buffer.from(
      '\uFEFF' +
        "' 由 dsh-soda-market-radar 自动生成，别手改。\r\n" +
        'CreateObject("WScript.Shell").Run "' + cmd.replace(/"/g, '""') + '", 0, False\r\n',
      'utf16le',
    ),
  );
  return vbs;
}

function installTask(script) {
  // 隐藏启动器包一层：任务跑 node 本身也会弹窗，wscript 把窗口藏掉（2026-12-07 修）
  const vbs = installHiddenLauncher(script);
  const tr = 'wscript.exe "' + vbs + '"';
  execFileSync('schtasks.exe', ['/Create', '/TN', TASK_NAME, '/TR', tr, '/SC', 'MINUTE', '/MO', '30', '/RL', 'LIMITED', '/F'], {
    stdio: 'ignore',
    timeout: 30_000,
    windowsHide: true,
  });
}

function removeTask() {
  for (const name of [TASK_NAME, TASK_NAME + '-Logon']) {
    try {
      execFileSync('schtasks.exe', ['/Delete', '/TN', name, '/F'], { stdio: 'ignore', timeout: 15_000, windowsHide: true });
    } catch {}
  }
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

function publicConfig(cfg) {
  return {
    enabled: Boolean(cfg.enabled),
    source: ['local', 'file', 'both'].includes(cfg.source) ? cfg.source : 'local',
    intervalMin: Number(cfg.intervalMin) || 10,
    staleMin: Number(cfg.staleMin) || 60,
    stateFile: String(cfg.stateFile || ''),
    collectScript: String(cfg.collectScript || ''),
    autostart: Boolean(cfg.autostart),
    pollInSession: cfg.pollInSession !== false,
    watch: Array.isArray(cfg.watch) ? cfg.watch : [],
    notifyOn: Array.isArray(cfg.notifyOn) ? cfg.notifyOn : DEFAULTS.notifyOn,
    githubToken: String(cfg.githubToken || ''),
  };
}

function normalize(patch, base) {
  const next = { ...base };
  if (!patch || typeof patch !== 'object') return next;
  if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
  if (patch.source !== undefined && ['local', 'file', 'both'].includes(patch.source)) next.source = patch.source;
  if (patch.stateFile !== undefined) next.stateFile = String(patch.stateFile);
  if (patch.collectScript !== undefined) next.collectScript = String(patch.collectScript);
  if (patch.autostart !== undefined) next.autostart = Boolean(patch.autostart);
  if (patch.pollInSession !== undefined) next.pollInSession = Boolean(patch.pollInSession);
  if (patch.githubToken !== undefined) next.githubToken = String(patch.githubToken);
  if (patch.intervalMin !== undefined) {
    const v = Number(patch.intervalMin);
    if (Number.isFinite(v)) next.intervalMin = Math.min(240, Math.max(1, Math.round(v)));
  }
  if (patch.staleMin !== undefined) {
    const v = Number(patch.staleMin);
    if (Number.isFinite(v)) next.staleMin = Math.min(1440, Math.max(5, Math.round(v)));
  }
  if (Array.isArray(patch.watch)) {
    next.watch = patch.watch
      .filter((w) => w && typeof w.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(w.repo) && Number.isFinite(Number(w.pr)))
      .map((w) => ({ repo: w.repo, pr: Number(w.pr), what: String(w.what || '') }));
  }
  if (Array.isArray(patch.notifyOn)) {
    next.notifyOn = patch.notifyOn.filter((k) => ALL_EVENT_TYPES.includes(k));
  }
  return next;
}

async function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 512 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

/* ---------------- 监视器 ---------------- */

class Radar {
  constructor(ctx, cfg) {
    this.ctx = ctx;
    this.cfg = cfg;
    this.prev = readJson(STATE_FILE, { prs: {}, lastPollAt: null });
    this.lastActive = new Map();
    this.busy = false;
    this.timer = null;
    this.lastError = null;
    this.lastChanges = [];
    this.lastFireAt = null;
    this.lastSourceUsed = null;
    this.collecting = false;
    this.lastCollectAt = 0;
  }

  start() {
    this.syncAutostart();
    this.resetTimer();
    if (this.shouldTick()) this.pollNow().catch(() => {});
    return () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
    };
  }

  /**
   * 把开机自启对齐到当前模式（幂等）。
   * 切到 local 模式、关掉插件、清空采集脚本时都会走到「卸掉」那一支 ——
   * 这就是「功能切换走之后必须关掉自启」的落点。
   */
  syncAutostart() {
    if (process.platform !== 'win32') {
      this.autostartState = 'unsupported';
      return this.autostartState;
    }
    const want = wantsAutostart(this.cfg);
    let have = false;
    try { have = taskInstalled(); } catch { have = false; }
    try {
      if (want && !have) {
        installTask(this.cfg.collectScript);
        this.autostartState = 'installed';
      } else if (want && have) {
        // 任务已存在也重装一次：万一采集脚本路径改过，旧任务还指着老地方
        installTask(this.cfg.collectScript);
        this.autostartState = 'installed';
      } else if (!want && have) {
        removeTask();
        this.autostartState = 'removed';
      } else {
        this.autostartState = have ? 'installed' : 'none';
      }
    } catch (err) {
      this.autostartState = 'error';
      this.lastError = '设置开机自启失败：' + String(err?.message || err);
    }
    return this.autostartState;
  }

  /** 这个模式下插件到底要不要自己定时跑 */
  shouldTick() {
    if (!this.cfg.enabled) return false;
    const source = this.cfg.source || 'local';
    // 方案二：只有 market-watch 在开工时读，插件不轮询
    if (source !== 'local' && this.cfg.pollInSession === false) return false;
    return true;
  }

  resetTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.shouldTick()) return;   // 不需要跑就干脆不挂定时器
    this.timer = setInterval(() => {
      this.pollNow().catch((err) => {
        this.lastError = String(err?.message || err);
      });
    }, Math.max(1, this.cfg.intervalMin) * 60_000);
    if (this.timer.unref) this.timer.unref();
  }

  /** 查一轮：返回本次的变化。force=true 用于设置页的「现在查一次」（没有空闲会话也照查照消费）。 */
  async pollNow(force = false) {
    if (!this.cfg.enabled || this.busy) return { ok: true, changes: [] };
    this.markActivity();
    this.busy = true;
    try {
      const source = this.cfg.source || 'local';
      // 方案 2：只让 market-watch 在开工时读，插件不在会话里轮询这个文件
      if (source !== 'local' && this.cfg.pollInSession === false && !force) {
        return { ok: true, changes: [] };
      }

      // 没有空闲会话就别动队列：变化留在 pending 里等下次。
      // 反过来（先消费再找目标）会在「摘掉了但没人听见」时把它永久丢掉。
      const target = this.pickTarget();
      if (!target && !force) {
        return { ok: true, changes: [], skipped: '没有空闲会话，变化留在队列里' };
      }

      // file / both：读外部采集器写好的待汇报队列，谁先看到谁消费
      if (source === 'file' || source === 'both') {
        const r = this.consumePending();
        if (r.ok) {
          this.lastSourceUsed = 'file';
          this.lastError = r.error || null;
          this.lastChanges = r.taken;
          if (r.taken.length) this.notify(r.taken, target);
          return { ok: true, changes: r.taken };
        }
        if (source === 'file') {
          this.lastError = r.error;
          return { ok: false, error: r.error, changes: [] };
        }
        // both：文件不可用 → 下面走 local 兜底
      }

      const fromLocal = await this.collectLocal();
      if (!fromLocal.ok) return { ok: false, error: this.lastError, changes: [] };
      this.lastSourceUsed = 'local';
      const changes = this.diff(this.prev.prs || {}, fromLocal.prs);
      this.prev = { prs: fromLocal.prs, lastPollAt: new Date().toISOString() };
      writeJson(STATE_FILE, this.prev);
      this.lastError = null;
      this.lastChanges = changes;
      if (changes.length) this.notify(changes, target);
      return { ok: true, changes };
    } finally {
      this.busy = false;
    }
  }

  /** 异步跑一次外部采集脚本（wrangler 要 3–5 秒，绝不阻塞事件循环） */
  kickCollect() {
    if (this.collecting) return;
    if (Date.now() - this.lastCollectAt < 60_000) return;   // 一分钟内只拉一次
    this.collecting = true;
    this.lastCollectAt = Date.now();
    let child;
    try {
      child = spawn(nodeExecutable() || process.execPath, [this.cfg.collectScript], { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...(nodeExecutable() ? {} : { ELECTRON_RUN_AS_NODE: '1' }) } });
    } catch (err) {
      this.collecting = false;
      this.lastError = '触发采集失败：' + String(err?.message || err);
      return;
    }
    const done = () => { this.collecting = false; };
    child.on('close', done);
    child.on('error', (err) => {
      this.collecting = false;
      this.lastError = '采集脚本出错：' + String(err?.message || err);
    });
  }

  /**
   * file 模式的核心：从状态文件的 pending 里取走待汇报条目。
   *
   * 这个文件和 market-watch 共用，所以消费是「读 → 摘走 → 追加进 log → 写回」，
   * 并且用一个 30 秒的锁文件挡住同时读的情况。消费掉的条目进 log 存档，
   * 带 reportedBy='plugin'，这样「谁报过什么」事后查得到，也不会重复报。
   */
  consumePending() {
    const file = this.cfg.stateFile;
    if (!file) return { ok: false, error: '没配状态文件路径（file 模式必须指定）' };

    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      // 「路径写错了」和「文件内容坏了」是两件事，让人自己判断
      const missing = e && e.code === 'ENOENT';
      return {
        ok: false,
        error: missing
          ? '状态文件不存在：' + file + '（路径写错了，或者采集还没跑过第一次）'
          : '状态文件内容不是合法 JSON：' + file + '（可能写到一半被打断，删掉它让采集重建）',
      };
    }
    let cloudError = null;
    if (doc.error) {
      // 记下来但不拦着装：队列里的条目是之前成功时拉到的，照样该报。
      // 同时要放进返回值 —— 调用方会用 r.error 覆盖 this.lastError，只写字段等于白写。
      cloudError = '采集端报错：' + doc.error;
      this.lastError = cloudError;
    }

    const age = Date.now() - Date.parse(doc.pulledAt || 0);
    const staleMs = (this.cfg.staleMin || 60) * 60_000;
    if (!Number.isFinite(age) || age > staleMs) {
      // 配了采集脚本就顺手拉一次（异步，不阻塞这一轮），下一轮再来读
      if (this.cfg.collectScript) {
        this.kickCollect();
        // 不是失败：已经去拉了，这一轮空手回去，下一轮再来
        return { ok: true, taken: [], pending: true, note: '状态文件过期，已触发一次采集' };
      }
      return { ok: false, error: '状态文件过期（' + Math.round(age / 60000) + ' 分钟没更新）' };
    }

    const pending = Array.isArray(doc.pending) ? doc.pending : [];
    if (!pending.length) return { ok: true, taken: [], error: cloudError };

    // 抢状态文件锁：radar-pull 也在写同一个文件，各写各的锁会互相覆盖
    const lockFile = file + '.lock';
    let locked = false;
    try {
      try {
        const lt = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
        if (Date.now() - Number(lt.at || 0) < 30_000) return { ok: true, taken: [] };
      } catch {}
      fs.writeFileSync(lockFile, JSON.stringify({ at: Date.now(), by: 'plugin' }), 'utf8');
      locked = true;
    } catch {}

    if (!locked) return { ok: true, taken: [] };

    try {
      // 抢到锁后再读一次，避免读到别人刚写回的新内容
      let latest;
      try {
        latest = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return { ok: true, taken: [] };
      }
      const queue = Array.isArray(latest.pending) ? latest.pending : [];
      if (!queue.length) return { ok: true, taken: [] };
      if (queue.length >= 500) {
        // 队列顶格说明积压了很久、云端还在往里塞，最早的已被滚掉
        this.lastError = '待汇报队列已满（500 条），更早的变化可能被滚掉了';
      }

      // 平时一次 8 条；积压超过 20 条说明关机很久了，一次取完合并成一条摘要报
      const burst = queue.length > 20;
      const taken = burst ? queue.slice() : queue.slice(0, 8);
      const stamp = new Date().toISOString();
      latest.pending = queue.slice(taken.length);
      latest.log = (Array.isArray(latest.log) ? latest.log : [])
        .concat(taken.map((e) => ({ ...e, reportedBy: 'plugin', reportedAt: stamp })))
        .slice(-200);
      // 原子写：radar-pull 可能同时在做 read-modify-write，别让它读到半截文件
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(latest, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
      return { ok: true, taken, error: cloudError };
    } finally {
      try { fs.unlinkSync(lockFile); } catch {}
    }
  }

  /** local 模式：直连 GitHub 查一遍 */
  async collectLocal() {
    const token = resolveToken(this.cfg);
    if (!token) {
      this.lastError = '拿不到 GitHub token：在设置里填一个，或确认本机 git 凭据里有（只读权限就够）';
      return { ok: false };
    }
    const headers = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'dsh-soda-market-radar',
    };
    const prs = {};
    for (const item of (this.cfg.watch || []).slice(0, 50)) {
      const key = item.repo + '#' + item.pr;
      try {
        const base = 'https://api.github.com/repos/' + item.repo;
        const prRes = await fetch(base + '/pulls/' + item.pr, { headers });
        if (!prRes.ok) continue;
        const pr = await prRes.json();
        let ci = 'none';
        if (pr.head && pr.head.sha) {
          try {
            const ciRes = await fetch(base + '/commits/' + pr.head.sha + '/check-runs', { headers });
            if (ciRes.ok) ci = summarizeCi(await ciRes.json());
          } catch {}
        }
        prs[key] = { state: pr.state, merged: Boolean(pr.merged_at), ci, title: pr.title || '' };
      } catch {
        continue;
      }
    }
    if (!Object.keys(prs).length) {
      this.lastError = 'local 模式什么都没查到（检查监控列表和 token 权限）';
      return { ok: false };
    }
    return { ok: true, prs };
  }

  /** 比较两轮状态，挑出该提醒的变化 */
  diff(prevPrs, nextPrs) {
    const out = [];
    const watch = this.cfg.watch || [];
    for (const [key, cur] of Object.entries(nextPrs)) {
      const prev = prevPrs[key];
      if (!prev) continue;
      let kind = null;
      if (cur.merged && !prev.merged) kind = 'merged';
      else if (cur.state !== prev.state) kind = 'closed';
      else if (cur.ci === 'failure' && prev.ci !== 'failure') kind = 'ci-failure';
      if (!kind) continue;
      if (!(this.cfg.notifyOn || []).includes(kind)) continue;
      const [repo, pr] = key.split('#');
      const item = watch.find((w) => w.repo === repo && String(w.pr) === pr);
      out.push({ key, repo, pr: Number(pr), what: item ? item.what : '', kind, from: prev, to: cur });
    }
    return out;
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
      const service = this.ctx?.agents || (typeof this.ctx?.get === 'function' ? this.ctx.get('agents') : null);
      if (service && typeof service.list === 'function') list = service.list() || [];
    } catch (error) {
      this.lastError = String(error?.message || error);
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

  notify(changes, targetArg) {
    const target = targetArg || this.pickTarget();
    if (!target) return false;
    const lines = changes.map((c) => {
      const type = c.type || c.kind || '';
      const text = describeEvent(c, type);
      // 「repo#123 说明」比「#123 说明　repo」好认：一眼知道是哪儿的
      const head = c.pr ? (c.repo || '') + '#' + c.pr : (c.repo || '');
      const what = c.what ? '（' + c.what + '）' : '';
      return head + what + '　' + text;
    });
    // 关机很久回来会积压几十条：合并成一条摘要，别一条一条砸过去
    const text = changes.length > 5
      ? ['[市场雷达] 攒了 ' + changes.length + ' 条变化（你可能离开了一段时间），前面几条：',
          ...lines.slice(0, 8),
          changes.length > 8 ? '……还有 ' + (changes.length - 8) + ' 条，都记在 log 里' : '',
          '',
          '要不要看一眼？'].filter(Boolean).join('\n')
      : ['[市场雷达] GitHub 有变化：', ...lines, '', '要不要看一眼？'].join('\n');
    try {
      if (typeof target.followup === 'function') {
        // 2026-12-07 修：DSH 的 followup 签名是 followup(message: UserMessage)，
        // 传裸字符串时 inbox 里存的就不是消息对象，驱动器去读 source.kind 直接
        // 抛「Cannot read properties of undefined (reading 'kind')」，把整轮打成
        // 空错误轮（UI 显示「处理失败」）。必须包成带 role/content/source 的消息。
        target.followup({
          role: 'user',
          content: [{ type: 'text', text }],
          // source.kind 不能给 'user' —— 那会让界面把它渲染成「主人自己发的消息」。
          // 用 'proactive' + form 'notice' + summary，界面按通知渲染，标签就是 summary
          // （照 dsh-auto-wake 的写法，那边标签显示「自动唤醒」）。
          source: { kind: 'proactive', form: 'notice', summary: '市场雷达' },
        });
        this.lastFireAt = Date.now();
      }
    } catch (error) {
      this.lastError = String(error?.message || error);
    }
  }

  /* ---------------- 路由 ---------------- */

  snapshot() {
    const watched = (this.cfg.watch || []).map((w) => ({
      ...w,
      current: (this.prev.prs || {})[w.repo + '#' + w.pr] || null,
    }));
    return {
      ok: true,
      config: publicConfig(this.cfg),
      defaults: publicConfig(DEFAULTS),
      lastPollAt: this.prev.lastPollAt || null,
      lastSource: this.lastSourceUsed,
      lastChanges: this.lastChanges.slice(-8),
      lastFireAt: this.lastFireAt,
      busy: this.busy,
      lastError: this.lastError,
      watched,
      fileAgeMin: this.fileAgeMin(),
      pendingCount: this.filePendingCount(),
      autostartState: this.autostartState || 'unknown',
      logTail: (() => {
        try {
          const f = this.cfg.stateFile ? this.cfg.stateFile + '.log' : '';
          if (!f || !fs.existsSync(f)) return [];
          return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-3);
        } catch { return []; }
      })(),
      repos: (() => { const d = this.fileDoc(); return d && d.repos ? d.repos : {}; })(),
      lastEventId: (() => { const d = this.fileDoc(); return d && typeof d.lastEventId === 'number' ? d.lastEventId : null; })(),
      logRecent: this.fileLogRecent(),
    };
  }

  /** 状态文件里还欠着几条没报 */
  filePendingCount() {
    const doc = this.fileDoc();
    return doc && Array.isArray(doc.pending) ? doc.pending.length : null;
  }

  /** 状态文件里最近报过的几条（log 存档的尾巴） */
  fileLogRecent() {
    const doc = this.fileDoc();
    return doc && Array.isArray(doc.log) ? doc.log.slice(-5) : [];
  }

  fileDoc() {
    if (!this.cfg.stateFile) return null;
    try {
      return JSON.parse(fs.readFileSync(this.cfg.stateFile, 'utf8'));
    } catch {
      return null;
    }
  }

  fileAgeMin() {
    if (!this.cfg.stateFile) return null;
    try {
      const doc = JSON.parse(fs.readFileSync(this.cfg.stateFile, 'utf8'));
      const age = Date.now() - Date.parse(doc.pulledAt || 0);
      return Number.isFinite(age) ? Math.round(age / 60000) : null;
    } catch {
      return null;
    }
  }

  service(key) {
    try {
      if (typeof this.ctx?.get === 'function') {
        const value = this.ctx.get(key);
        if (value) return value;
      }
    } catch {}
    return this.ctx?.[key];
  }

  rejectUntrusted(req, res) {
    try {
      const conn = this.service('connection');
      if (!conn || typeof conn.requestRejection !== 'function') return false;
      const code = conn.requestRejection(req);
      if (code === undefined || code === null || code === false) return false;
      res.statusCode = typeof code === 'number' ? code : 403;
      res.end();
      return true;
    } catch {
      return false;
    }
  }

  sendJson(res, code, payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(body.length),
    });
    res.end(body);
  }

  registerRoutes() {
    const server = this.service('webServer');
    if (!server || typeof server.register !== 'function') {
      this.ctx?.logger?.warn?.('[market-radar] 当前 profile 没有 webServer：设置页不可用（监视本身照常）');
      return () => {};
    }
    const wrap = (route) => {
      const inner = route.handler;
      return {
        ...route,
        handler: async (req, res) => {
          if (this.rejectUntrusted(req, res)) return;
          try {
            return await inner(req, res);
          } catch (error) {
            this.sendJson(res, 500, { ok: false, error: String(error?.message || error) });
          }
        },
      };
    };
    const disposers = [];
    disposers.push(server.register(wrap({
      kind: 'exact',
      path: ROUTE_BASE + '/config',
      handler: (req, res) => this.handleConfig(req, res),
    })));
    disposers.push(server.register(wrap({
      kind: 'exact',
      path: ROUTE_BASE + '/state',
      handler: (req, res) => this.sendJson(res, 200, this.snapshot()),
    })));
    disposers.push(server.register(wrap({
      kind: 'exact',
      path: ROUTE_BASE + '/poll',
      handler: async (req, res) => {
        if (String(req.method || 'GET').toUpperCase() !== 'POST') {
          this.sendJson(res, 405, { ok: false, error: 'method not allowed' });
          return;
        }
        const r = await this.pollNow(true);
        this.sendJson(res, 200, { ok: r.ok, error: r.error || null, changes: (r.changes || []).length, pending: Boolean(r.pending), source: this.lastSourceUsed });
      },
    })));
    return () => {
      for (const dispose of disposers) {
        try { dispose?.(); } catch {}
      }
    };
  }

  async handleConfig(req, res) {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET') {
      this.sendJson(res, 200, { ok: true, config: publicConfig(this.cfg), defaults: publicConfig(DEFAULTS) });
      return;
    }
    if (method !== 'POST') {
      this.sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object') {
      this.sendJson(res, 400, { ok: false, error: 'invalid json' });
      return;
    }
    if (body.action === 'reset') {
      this.cfg = normalize({}, DEFAULTS);
      writeJson(CONFIG_FILE, publicConfig(this.cfg));
      this.resetTimer();
      this.syncAutostart();
      this.sendJson(res, 200, { ok: true, config: publicConfig(this.cfg) });
      return;
    }
    const prevSource = this.cfg.source;
    this.cfg = normalize(body.patch || body, this.cfg);
    if (prevSource !== this.cfg.source) {
      // 换了采集来源：本地比对的基线作废，重新建立，免得跨模式比出假变化
      this.prev = { prs: {}, lastPollAt: null };
      writeJson(STATE_FILE, this.prev);
      this.lastChanges = [];
      this.lastError = null;
    }
    writeJson(CONFIG_FILE, publicConfig(this.cfg));
    this.resetTimer();
    this.syncAutostart();
    this.sendJson(res, 200, { ok: true, config: publicConfig(this.cfg) });
  }
}
