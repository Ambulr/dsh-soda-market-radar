// client-smoke.mjs —— 面板冒烟测试
//
// 用途：不打开 DSH 也能验证「设置页能不能渲染出来、关键区块在不在、点按钮会不会崩」。
//
// 做法：用一套迷你 React（只剩 useState / useEffect / createElement）把 client.js
// 的 SettingsPanel 真渲染一遍，检查输出树里的关键文本和交互。
//
// 跑法：node tests/client-smoke.mjs

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const CLIENT = join(HERE, '..', 'open', 'client.js')

/* ---------------- 迷你 React ---------------- */

let hookStates = []
let hookIndex = 0
let dirty = false
let effects = []

const React = {
  Fragment: 'Fragment',
  createElement(type, props, ...children) {
    // 只放 props.children 一处 —— 之前同时挂 props.children 和 node.children，
    // 遍历时两边都递归，深度每层翻倍，整棵树指数膨胀直接卡死
    return { type, props: { ...(props || {}), children: children.flat() } }
  },
  useState(init) {
    const i = hookIndex++
    if (!(i in hookStates)) hookStates[i] = typeof init === 'function' ? init() : init
    const set = (v) => {
      const next = typeof v === 'function' ? v(hookStates[i]) : v
      if (next !== hookStates[i]) {
        hookStates[i] = next
        dirty = true
      }
    }
    return [hookStates[i], set]
  },
  useEffect(fn, deps) {
    const i = hookIndex++
    const prev = hookStates[i]
    const changed = !prev || !prev.deps || !deps
      || deps.length !== prev.deps.length
      || deps.some((d, k) => d !== prev.deps[k])
    if (changed) {
      hookStates[i] = { deps }
      effects.push(fn)
    }
  },
}

async function drainEffects() {
  const pending = effects
  effects = []
  for (const fn of pending) await fn()
  await new Promise((r) => setTimeout(r, 0))
}

/** 渲染组件直到状态稳定（最多 8 轮）；hook 状态跨轮保留，换组件时才清 */
async function renderStable(Comp, fresh = true) {
  if (fresh) hookStates = []
  let tree = null
  for (let round = 0; round < 8; round += 1) {
    dirty = false
    hookIndex = 0
    effects = []
    tree = Comp()
    await drainEffects()
    await new Promise((r) => setTimeout(r, 0))
    if (!dirty) return tree
  }
  return tree   // 还在动也把最后一轮的树交出去，别返回 null 让人什么都看不到
}

/* ---------------- 收集文本 ---------------- */

function textOf(node, acc = []) {
  if (node === null || node === undefined || node === false) return acc
  if (typeof node === 'string' || typeof node === 'number') {
    acc.push(String(node))
    return acc
  }
  if (Array.isArray(node)) {
    for (const n of node) textOf(n, acc)
    return acc
  }
  if (node.props && node.props.children) textOf(node.props.children, acc)
  return acc
}

function findButtons(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const n of node) findButtons(n, acc)
    return acc
  }
  if (node.type === 'button') {
    acc.push({ text: textOf(node).join(''), props: node.props })
  }
  if (node.props && node.props.children) findButtons(node.props.children, acc)
  return acc
}

function findInputs(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const n of node) findInputs(n, acc)
    return acc
  }
  if (node.type === 'input') acc.push(node.props)
  if (node.props && node.props.children) findInputs(node.props.children, acc)
  return acc
}

/* ---------------- 加载 client.js ---------------- */

const CFG = {
  enabled: true,
  source: 'file',
  intervalMin: 10,
  staleMin: 60,
  stateFile: 'C:\\data\\状态.json',
  collectScript: 'C:\\data\\pull.mjs',
  autostart: true,
  pollInSession: true,
  watch: [
    { repo: 'owner/name', pr: 21330, what: '我的功能' },
    { repo: 'owner/name', pr: 21331, what: '' },
  ],
  notifyOn: ['merged', 'closed', 'ci-failure', 'comment'],
  githubToken: '',
}

const STATE = {
  ok: true,
  config: CFG,
  lastPollAt: '2026-12-07T04:44:20.000Z',
  lastSource: 'file',
  lastChanges: [{ pr: 21330, repo: 'owner/name', kind: 'merged' }],
  lastFireAt: null,
  busy: false,
  lastError: null,
  fileAgeMin: 12,
  pendingCount: 3,
  lastEventId: 42,
  autostartState: 'installed',
  watched: [{ repo: 'owner/name', pr: 21330, current: { state: 'open', merged: false, ci: 'success' } }],
  repos: { 'owner/name': { stars: 100, openIssues: 5, newestPR: 21500 } },
}

function installFetch() {
  globalThis.fetch = async (url, opts) => {
    const body = url.endsWith('/config') ? { ok: true, config: CFG, defaults: CFG } : STATE
    if (opts && opts.method === 'POST') {
      return { json: async () => ({ ok: true, config: CFG, changes: 0 }) }
    }
    return { json: async () => body }
  }
}

let captured = null
const sandbox = { __ModuleLoader__: { load: (def) => { captured = def } } }
const src = readFileSync(CLIENT, 'utf8')
const fakeRequire = (name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
}
// client.js 是浏览器侧模块：执行后只调用一次 window.__ModuleLoader__.load
new Function('window', 'require', src)(sandbox, fakeRequire)

let pass = 0
let fail = 0
const failures = []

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

async function main() {
  console.log('=== 面板冒烟 ===\n')
  installFetch()

  check('client.js 调用了 ModuleLoader.load', captured !== null)
  check('插件 id 与包名一致', captured && captured.id === 'dsh-soda-market-radar', captured && captured.id)

  const api = captured.factory(fakeRequire)
  check('返回注入声明', Array.isArray(api.inject) && api.inject.includes('slots'))

  // 模拟宿主注册槽位
  const registered = {}
  const ctx = {
    slots: {
      inject(name, fn) { fn() },
      register(opts, Comp) {
        registered[opts.name] = { opts, Comp }
        return () => {}
      },
    },
  }
  try {
    api.apply(ctx)
    check('注册了设置页与插件详情页两个槽位', Object.keys(registered).length === 2, Object.keys(registered).join(','))
  } catch (e) {
    check('apply 不抛错', false, e.message)
    return report()
  }

  const comp = registered['settings.section'] && registered['settings.section'].Comp
  check('设置页组件存在', Boolean(comp))

  let tree = null
  try {
    tree = await renderStable(comp)
  } catch (e) {
    check('首次渲染不抛错', false, e.message)
    return report()
  }
  check('渲染出内容', tree !== null)

  const text = textOf(tree).join(' ')
  for (const kw of ['盯哪些 PR', '选一套方案', '什么时候叫我', 'GitHub 凭据', '现在的情况']) {
    check(`有「${kw}」区块`, text.includes(kw))
  }
  check('列出配置里的 PR', text.includes('#21330') || text.includes('21330'))
  check('显示待汇报数', text.includes('待汇报'))
  check('显示本机进度', text.includes('第 42 条事件') || text.includes('42'))
  check('显示仓库概况', text.includes('100') && text.includes('stars'))
  check('自启状态可见', text.includes('计划任务已存在') || text.includes('开机自启'))
  check('快照新鲜时不报过期告警', !text.includes('云端采集可能停了'))

  const buttons = findButtons(tree).map((b) => b.text)
  for (const b of ['保存配置', '现在查一次', '恢复默认', '全选提醒', '只留重要的']) {
    check(`有按钮「${b}」`, buttons.some((t) => t.includes(b)), buttons.join(' | '))
  }

  const inputs = findInputs(tree)
  check('有 token 输入框（方案三下应收起）', !inputs.some((p) => p.type === 'password'))
  check('有数字输入框', inputs.some((p) => p.type === 'number'))

  // 点「全选提醒」：notifyOn 应变成全部
  const selectAll = findButtons(tree).find((b) => b.text.includes('全选提醒'))
  check('全选按钮可点', Boolean(selectAll && selectAll.props.onClick))
  if (selectAll && selectAll.props.onClick) {
    try {
      selectAll.props.onClick()
      const again = await renderStable(comp)
      const t2 = textOf(again).join(' ')
      check('点完不崩且仍渲染', t2.includes('盯哪些 PR'))
    } catch (e) {
      check('点全选不抛错', false, e.message)
    }
  }

  // 切到方案一：token 输入框应出现
  CFG.source = 'local'
  CFG.autostart = true
  const comp2 = registered['settings.section'].Comp
  try {
    const t3 = await renderStable(comp2, true)
    const text3 = textOf(t3).join(' ')
    check('方案一下出现 token 输入框', findInputs(t3).some((p) => p.type === 'password'))
    check('方案一下不再要求状态文件', !text3.includes('状态文件路径'))
    check('方案一下云端专属组被标出来', text3.includes('方案一不支持'))
  } catch (e) {
    check('切方案一渲染不抛错', false, e.message)
  }

  report()
}

function report() {
  console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`)
  if (fail) {
    console.log('\n没过的：')
    for (const f of failures) console.log('  - ' + f)
    process.exitCode = 1
  }
}

await main()
// 迷你 React 的 effect 里可能留下定时器，显式退出，别让测试进程吊着
process.exit(process.exitCode || 0)
