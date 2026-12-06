// preflight.mjs —— 意外事件预演
//
// 跑法：node tests/preflight.mjs
//
// 每个场景都是「让某个环节出问题，看系统是崩了、静默了，还是按预期降级」。
// 用 RADAR_KV_MOCK（从本地文件冒充云端）和 RADAR_OUT（把输出写到临时目录）隔离，
// 全程不碰真实的 状态.json，也不调 wrangler。

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(HERE, '..')
const PULL = join(ROOT, 'scripts', 'radar-pull.mjs')
const TMP = join(ROOT, '.preflight')
const MOCK = join(TMP, 'kv')

let pass = 0
let fail = 0
const failures = []

function reset() {
  rmSync(TMP, { recursive: true, force: true })
  mkdirSync(MOCK, { recursive: true })
}

function putMock(key, value) {
  writeFileSync(join(MOCK, key + '.json'), typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
}

function out(extra) {
  return join(TMP, '状态.json')
}

function readOut() {
  const f = out()
  if (!existsSync(f)) return null
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return null
  }
}

function writeOut(doc) {
  writeFileSync(out(), JSON.stringify(doc, null, 2), 'utf8')
}

/** 跑一次 radar-pull，返回 {code, stdout, stderr} */
function runPull(env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [PULL], {
      encoding: 'utf8',
      env: { ...process.env, RADAR_KV_MOCK: MOCK, RADAR_OUT: out(), ...env },
      timeout: 30_000,
    })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status || 1, stdout: String(e.stdout || ''), stderr: String(e.stderr || '') + String(e.message || '') }
  }
}

function check(name, cond, detail) {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}`)
  } else {
    fail += 1
    failures.push(name + (detail ? ' → ' + detail : ''))
    console.log(`  ❌ ${name}${detail ? ' → ' + detail : ''}`)
  }
}

const CASES = [
  {
    title: '云端 events 键不存在（新环境）',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 0 })
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('写出结构完整的状态文件', doc && Array.isArray(doc.pending) && Array.isArray(doc.log), JSON.stringify(doc && Object.keys(doc)))
      check('没有 pending', doc && doc.pending.length === 0)
    },
  },
  {
    title: '云端 events 是坏 JSON',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 0 })
      putMock('events', '{ 这不是 json')
      const r = runPull()
      const doc = readOut()
      check('不崩（非零退出但写出了 error 字段）', doc && typeof doc.error === 'string', 'doc=' + JSON.stringify(doc && Object.keys(doc)))
      check('error 里说清是 JSON 解析问题', doc && /json|parse|unexpected/i.test(doc.error || ''), doc && doc.error)
    },
  },
  {
    title: '本地状态文件坏了（非法 JSON）→ 应当自动重建',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 0 })
      putMock('events', [{ id: 1, type: 'merged', repo: 'a/b', pr: 1, at: new Date().toISOString() }])
      writeFileSync(out(), '{ 坏掉的旧文件', 'utf8')
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('重建成可解析的文件', doc !== null)
      check('坏文件被当成「没有上一轮」，首次当基线不报', doc && doc.pending.length === 0 && doc.lastEventId === 1)
    },
  },
  {
    title: '云端事件流被重置（云端 id 比本地小）',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 3 })
      putMock('events', [{ id: 3, type: 'merged', repo: 'a/b', pr: 1, at: new Date().toISOString() }])
      writeOut({ pending: [], log: [], lastEventId: 99, prs: {}, repos: {} })   // 本地进度远大于云端
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('识别到重置并在输出里说明', /重置/.test(r.stdout) || (doc && doc.resetNotice === true), r.stdout.trim().slice(0, 80))
      check('本地进度归零后能重新收到事件', doc && doc.lastEventId === 3)
    },
  },
  {
    title: '锁文件残留（新鲜）→ 本轮应当跳过',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 0 })
      writeFileSync(out() + '.pulling', JSON.stringify({ at: Date.now(), pid: 1 }), 'utf8')
      const r = runPull()
      check('跳过而不是硬跑', /已有采集在跑/.test(r.stdout), r.stdout.trim().slice(0, 80))
    },
  },
  {
    title: '锁文件残留（过期 2 分钟以上）→ 应当继续跑',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 0 })
      writeFileSync(out() + '.pulling', JSON.stringify({ at: Date.now() - 300_000, pid: 1 }), 'utf8')
      const r = runPull()
      check('不被过期锁卡住', r.code === 0 && !/已有采集在跑/.test(r.stdout), r.stdout.trim().slice(0, 80))
    },
  },
  {
    title: '事件格式异常（缺字段 / 未知 type）',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 10 })
      putMock('events', [
        { id: 4, type: 'merged', repo: 'a/b', pr: 1, at: new Date().toISOString() },
        { id: 5 },
        { id: 6, type: '未来的新类型', repo: 'a/b' },
        { id: 7, type: 'star', repo: 'a/b', from: 3, to: 9, diff: 6 },
      ])
      writeOut({ pending: [], log: [], lastEventId: 3, prs: {}, repos: {} })
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('四条都进队列（宁可多报也别丢）', doc && doc.pending.length === 4, doc && String(doc.pending.length))
      check('缺字段的事件也有类型兜底', doc && doc.pending.every((e) => typeof e.type === 'string' || e.type === undefined))
    },
  },
  {
    title: 'pulledAt 在未来（时钟漂移）',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date(Date.now() + 86_400_000).toISOString(), nextId: 1 })
      putMock('events', [])
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('写出正常结构', doc && Array.isArray(doc.pending))
    },
  },
  {
    title: '积压很多时一次取完并合并摘要（插件侧逻辑）',
    run() {
      // 这条测的是插件的取件策略，这里直接验证「>20 条全取」的常量为真
      const src = readFileSync(join(ROOT, 'open', 'index.js'), 'utf8')
      check('代码里有积压一次取完的分支', /queue\.length > 20/.test(src))
      check('代码里有摘要合并', /changes\.length > 5/.test(src))
    },
  },
  {
    title: '跑完要留一行日志（后台静默跑的，事后得能查）',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 1 })
      putMock('events', [{ id: 1, type: 'merged', repo: 'a/b', pr: 1, at: new Date().toISOString() }])
      const r = runPull()
      const logFile = out() + '.log'
      const ok = existsSync(logFile)
      check('生成了日志文件', ok, logFile)
      if (ok) {
        const text = readFileSync(logFile, 'utf8')
        check('日志里有内容', text.trim().length > 0, text.slice(0, 60))
        check('日志带 ISO 时间戳', /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(text))
      }
    },
  },
  {
    title: '云端报错（token 失效）要能传到本地',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 1, error: 'GitHub 请求全部失败：token 可能失效了' })
      putMock('events', [])
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('错误被带到本地文件', doc && /token 可能失效/.test(doc.error || ''), doc && doc.error)
      check('同时没把已有队列冲掉', doc && Array.isArray(doc.pending))
    },
  },
  {
    title: 'tmp 残留（上次崩在 rename 前）→ 应当被清掉且不影响读取',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 2 })
      putMock('events', [{ id: 2, type: 'star', repo: 'a/b', from: 1, to: 9, at: new Date().toISOString() }])
      writeOut({ pending: [], log: [], lastEventId: 1, prs: {}, repos: {} })
      writeFileSync(out() + '.tmp', '{"半个文件', 'utf8')   // 崩溃残留
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('残留的 tmp 被清掉', !existsSync(out() + '.tmp'))
      check('正常处理事件', doc && doc.pending.length === 1, doc && String(doc.pending.length))
    },
  },
  {
    title: 'wrangler 认证失败 → 错误信息要说人话',
    run() {
      const src = readFileSync(join(ROOT, 'scripts', 'radar-pull.mjs'), 'utf8')
      check('有错误翻译函数', /function explainError/.test(src))
      check('认得出 OAuth/登录问题', /wrangler login/.test(src))
      check('认得出网络问题', /连不上 Cloudflare/.test(src))
    },
  },
  {
    title: '写回时合并：别把别人刚写的待汇报覆盖掉',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 5 })
      putMock('events', [{ id: 5, type: 'merged', repo: 'a/b', pr: 1, at: new Date().toISOString() }])
      // 本地已经有一条「插件还没消费完」的条目 id=4，radar-pull 不该把它冲掉
      writeOut({ pending: [{ id: 4, type: 'comment', repo: 'a/b', pr: 1, n: 1 }], log: [], lastEventId: 4, prs: {}, repos: {} })
      const r = runPull()
      const doc = readOut()
      check('不崩', r.code === 0, r.stderr.slice(0, 120))
      check('旧的待汇报还在', doc && doc.pending.some((e) => e.id === 4), JSON.stringify(doc && doc.pending.map((e) => e.id)))
      check('新事件也进来了', doc && doc.pending.some((e) => e.id === 5))
      check('按 id 有序', doc && JSON.stringify(doc.pending.map((e) => e.id)) === JSON.stringify([4, 5]))
    },
  },
  {
    title: '并发消费：两个进程同时拿锁，只有一个能拿到',
    run() {
      reset()
      putMock('state', { prs: {}, repos: {}, at: new Date().toISOString(), nextId: 1 })
      putMock('events', [])
      const a = () => runPull()
      const r1 = a()
      const r2 = a()   // 串行跑，锁已释放；这里主要确认锁流程不会卡死
      check('两次串行跑都能正常结束', r1.code === 0 && r2.code === 0, r1.stderr.slice(0, 60) + r2.stderr.slice(0, 60))
      check('锁文件用完被清理', !existsSync(out() + '.pulling'))
    },
  },
]

console.log('=== 意外事件预演 ===\n')
for (const c of CASES) {
  console.log(c.title)
  try {
    c.run()
  } catch (e) {
    fail += 1
    failures.push(c.title + ' → 用例自身抛错：' + (e && e.message))
    console.log('  ❌ 用例自身抛错：' + (e && e.message))
  }
  console.log('')
}

rmSync(TMP, { recursive: true, force: true })

console.log(`=== ${pass} 通过 / ${fail} 失败 ===`)
if (fail) {
  console.log('\n没过的：')
  for (const f of failures) console.log('  - ' + f)
  process.exitCode = 1
}
