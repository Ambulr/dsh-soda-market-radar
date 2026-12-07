// Client 半：设置页 / 插件详情页的配置面板。
//
// ⚠️ id 必须等于 package.json 的 name（DSH 0.2.2 起严格校验）。
//
// 数据走 Host 半注册的 webServer 路由：
//   GET  /dsh-market-radar/config
//   POST /dsh-market-radar/config
//   GET  /dsh-market-radar/state
//   POST /dsh-market-radar/poll
//
// 这一版的取舍：宁可多写解释，也别让人对着一个开关猜。
// 每个字段都带一行「这是什么 / 怎么填 / 填错会怎样」。

window.__ModuleLoader__.load({
  id: 'dsh-soda-market-radar',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const BASE = '/dsh-market-radar';
    // 提醒类型的开关，按组展示：每组一条说明，组内一条一个
    const KIND_GROUPS = [
      {
        title: 'PR 状态',
        items: [
          { id: 'merged', label: '被合并', note: '代码合进主分支了，通常是「事情办完了」那一下' },
          { id: 'closed', label: '被关闭', note: '没合并就关了：可能被拒、也可能合进了别的分支' },
          { id: 'ci-failure', label: 'CI 挂了', note: '自动检查从通过变成失败，通常是要你去修' },
        ],
      },
      {
        title: 'PR 讨论',
        requiresCloud: true,
        items: [
          { id: 'comment', label: '新评论', note: '对话区有人说话 —— 包括你自己的回复' },
          { id: 'review', label: '新 review', note: '有人点了通过 / 要求修改' },
          { id: 'inline-comment', label: '行内批注', note: '在代码某一行上提的意见' },
        ],
      },
      {
        title: 'PR 其他动静',
        requiresCloud: true,
        items: [
          { id: 'labels', label: '标签变了', note: '比如从「待审」变成「通过」—— 市场收录流程就靠这个' },
          { id: 'push', label: '推了新提交', note: '分支上又有新 commit，说明对方在改' },
          { id: 'new-pr', label: '新 PR', note: '只报跟你有关的：标题或作者里带 dsh-soda- / soda- / Ambulr 的。市场里天天有人提新插件，全报会吵死' },
        ],
      },
      {
        title: '你自己的仓库',
        requiresCloud: true,
        items: [
          { id: 'star', label: 'star 变化', note: '盯的是你自己的仓库（dsh-soda-* 那些），不是市场仓库。按百分比算：涨 5% 才报，小仓库至少差 1 个也报' },
          { id: 'issue', label: '新 issue', note: '同样按关键字过滤，只报提到你插件的' },
        ],
      },
    ];
    const KINDS = KIND_GROUPS.reduce((acc, g) => acc.concat(g.items), []);

    // 三套方案的文案。界面上只让人选这个，底下的 source / pollInSession 两个参数不暴露。
    const PLANS = [
      {
        id: 'local',
        title: '方案一 · 纯本地轮询',
        desc: '插件自己定时查 GitHub，有变化就叫你。不需要服务器、不需要额外程序，装了就能用；'
          + '代价是机器休眠时它也停（睡着了就没人盯）。机器基本不关机的话选这个最省事。',
      },
      {
        id: 'file',
        title: '方案二 · 云端盯 + 开工时读',
        desc: '云端采集器 24 小时盯着，把变化写进状态文件；每轮开工时读一次，欠着的才提。'
          + '会话进行中不打扰你——适合「不想聊着聊着被打断，但每次开工要知道有什么新的」。',
      },
      {
        id: 'file-poll',
        title: '方案三 · 云端盯 + 开工读 + 会话中轮询',
        desc: '在方案二基础上，会话进行中插件也盯着状态文件，有新变化主动叫你。'
          + '两个消费方共享同一份待汇报队列：谁先报谁消费，报过的进 log 存档，不会同一件事喊两遍。',
      },
    ];

    const CSS = [
      '.dmr-wrap{display:flex;flex-direction:column;gap:16px;padding:4px 0 8px;}',
      '.dmr-hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.65;}',
      '.dmr-hint code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;',
      'padding:1px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);',
      'border:1px solid var(--dsw-alias-border-l1);}',
      '.dmr-sec{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:14px;}',
      '.dmr-sec-title{font-size:13px;font-weight:600;margin-bottom:4px;}',
      '.dmr-sec-sub{font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:12px;line-height:1.6;}',
      '.dmr-row{display:grid;grid-template-columns:180px 1fr;gap:12px;align-items:start;margin-bottom:14px;}',
      '.dmr-label{font-size:12px;color:var(--dsw-alias-label-secondary);padding-top:6px;}',
      '.dmr-field{display:flex;flex-direction:column;gap:5px;}',
      '.dmr-note{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.6;}',
      '.dmr-note b{color:var(--dsw-alias-label-primary);font-weight:600;}',
      '.dmr-input,.dmr-num,.dmr-select{font:inherit;font-size:12px;padding:6px 9px;border-radius:6px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);',
      'color:var(--dsw-alias-label-primary);outline:none;box-sizing:border-box;width:100%;}',
      '.dmr-input:focus,.dmr-num:focus,.dmr-select:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.dmr-num{max-width:120px;}',
      '.dmr-switch{display:inline-flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;}',
      '.dmr-btn{font:inherit;font-size:12px;padding:6px 14px;border-radius:6px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);',
      'color:var(--dsw-alias-label-primary);}',
      '.dmr-btn:hover{border-color:var(--dsw-alias-border-l2);}',
      '.dmr-btn.primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);}',
      '.dmr-btn:disabled{opacity:.55;cursor:default;}',
      '.dmr-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}',
      '.dmr-tbl{width:100%;border-collapse:collapse;font-size:12px;}',
      '.dmr-tbl th{text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary);',
      'padding:4px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.dmr-tbl td{padding:5px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);vertical-align:middle;}',
      '.dmr-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;}',
      '.dmr-empty{border:1px dashed var(--dsw-alias-border-l1);border-radius:8px;padding:16px;',
      'color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.7;text-align:center;}',
      '.dmr-ok{color:var(--dsw-alias-brand-primary);}',
      '.dmr-warn{color:#d97706;}',
      '.dmr-state{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px 14px;',
      'font-size:12px;line-height:1.9;background:var(--dsw-alias-bg-layer-1);}',
      '.dmr-chip{display:inline-block;padding:1px 7px;border-radius:9px;font-size:11px;',
      'border:1px solid var(--dsw-alias-border-l1);margin-left:6px;}',
      '.dmr-kind{display:flex;flex-direction:column;gap:2px;margin-bottom:8px;}',
      '.dmr-group-title{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary);',
      'margin:10px 0 6px;letter-spacing:.02em;}',
      '.dmr-guide{font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary);}',
      '.dmr-guide ol{margin:4px 0 0 18px;padding:0;}',
      '.dmr-guide li{margin:2px 0;}',
      '.dmr-plan{display:flex;flex-direction:column;gap:8px;margin-bottom:14px;}',
      '.dmr-plan-item{display:flex;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);',
      'border-radius:8px;cursor:pointer;align-items:flex-start;transition:border-color .12s ease;}',
      '.dmr-plan-item:hover{border-color:var(--dsw-alias-border-l2);}',
      '.dmr-plan-item.on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);}',
      '.dmr-plan-title{font-size:12.5px;font-weight:600;margin-bottom:3px;}',
      '.dmr-plan-desc{font-size:11.5px;color:var(--dsw-alias-label-secondary);line-height:1.65;}',
    ].join('');

    function useJson(url, intervalMs) {
      const [data, setData] = React.useState(null);
      React.useEffect(() => {
        let alive = true;
        const load = () =>
          fetch(url, { cache: 'no-store' })
            .then((r) => r.json())
            .then((j) => { if (alive) setData(j); })
            .catch(() => {});
        load();
        if (!intervalMs) return () => { alive = false; };
        const t = setInterval(load, intervalMs);
        return () => { alive = false; clearInterval(t); };
      }, [url, intervalMs]);
      return [data, setData];
    }

    function Field(props) {
      return h('div', { className: 'dmr-row' },
        h('span', { className: 'dmr-label' }, props.label),
        h('div', { className: 'dmr-field' }, props.children));
    }

    function Note(props) {
      return h('div', { className: 'dmr-note' }, props.children);
    }

    function WatchList(props) {
      const { rows, watched, onChange, onRemove } = props;
      if (!rows.length) {
        return h('div', { className: 'dmr-empty' },
          h('div', null, '还没有要盯的 PR'),
          h('div', null, '点下面的「添加一行」，填上仓库（形如 ', h('code', null, 'Ambulr/dsh-soda-restore'), '）和 PR 号'),
          h('div', null, 'PR 号就是 PR 页面地址最后那个数字：', h('code', null, '.../pull/21330'), ' → 填 ', h('code', null, '21330')));
      }
      return h('table', { className: 'dmr-tbl' },
        h('thead', null,
          h('tr', null,
            h('th', { style: { width: '36%' } }, '仓库'),
            h('th', { style: { width: '14%' } }, 'PR 号'),
            h('th', { style: { width: '30%' } }, '说明'),
            h('th', { style: { width: '20%' } }, '当前'))),
        h('tbody', null,
          rows.map((w, i) => {
            const cur = (watched.find((x) => x.repo === w.repo && String(x.pr) === String(w.pr)) || {}).current;
            return h('tr', { key: i },
              h('td', null, h('input', {
                className: 'dmr-input dmr-mono', placeholder: 'owner/name', value: w.repo || '',
                onChange: (e) => onChange(i, 'repo', e.target.value),
              })),
              h('td', null, h('input', {
                className: 'dmr-input', placeholder: '21330', value: w.pr === 0 ? '' : (w.pr || ''),
                onChange: (e) => onChange(i, 'pr', e.target.value),
              })),
              h('td', null, h('input', {
                className: 'dmr-input', placeholder: '随便写，比如「我的模块」', value: w.what || '',
                onChange: (e) => onChange(i, 'what', e.target.value),
              })),
              h('td', null,
                cur
                  ? h('span', { className: 'dmr-mono' }, cur.state + (cur.merged ? '/merged' : '') + ' · ' + cur.ci)
                  : h('span', { className: 'dmr-hint' }, '还没查'),
                h('button', {
                  className: 'dmr-btn', style: { marginLeft: 8, padding: '2px 8px' },
                  onClick: () => onRemove(i),
                }, '×')));
          })));
    }

    function SettingsPanel() {
      const [cfgData] = useJson(BASE + '/config', 0);
      const [stateData] = useJson(BASE + '/state', 5000);
      const [draft, setDraft] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [msg, setMsg] = React.useState('');

      React.useEffect(() => {
        if (cfgData && cfgData.config && !draft) {
          setDraft({
            ...cfgData.config,
            watch: Array.isArray(cfgData.config.watch) ? cfgData.config.watch.map((w) => ({ ...w })) : [],
            notifyOn: Array.isArray(cfgData.config.notifyOn) ? [...cfgData.config.notifyOn] : [],
          });
        }
      }, [cfgData, draft]);

      if (!cfgData || !draft) {
        return h(React.Fragment, null, h('style', null, CSS), h('div', { className: 'dmr-hint' }, '加载中…'));
      }

      const set = (key) => (ev) => {
        const target = ev && ev.target;
        const value = target && target.type === 'checkbox' ? target.checked : (target ? target.value : ev);
        setDraft({ ...draft, [key]: value });
        setMsg('');
      };

      const onChangeRow = (i, key, value) => {
        setDraft({ ...draft, watch: draft.watch.map((w, idx) => (idx === i ? { ...w, [key]: value } : w)) });
        setMsg('');
      };
      const addRow = () => setDraft({ ...draft, watch: [...draft.watch, { repo: '', pr: '', what: '' }] });
      const removeRow = (i) => setDraft({ ...draft, watch: draft.watch.filter((_, idx) => idx !== i) });

      const toggleKind = (id) => {
        const list = draft.notifyOn || [];
        setDraft({ ...draft, notifyOn: list.includes(id) ? list.filter((k) => k !== id) : [...list, id] });
        setMsg('');
      };

      // 三套方案 = 两个参数（source / pollInSession）的组合，界面上不让人直接面对这两个参数
      const plan = (draft.source || 'local') === 'local'
        ? 'local'
        : draft.pollInSession === false ? 'file' : 'file-poll';

      const setPlan = (next) => {
        if (next === 'local') setDraft({ ...draft, source: 'local' });
        else if (next === 'file') setDraft({ ...draft, source: 'file', pollInSession: false });
        else setDraft({ ...draft, source: 'file', pollInSession: true });
        setMsg('');
      };

      const post = async (path, body) => {
        setBusy(true);
        try {
          return await fetch(BASE + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body || {}),
          }).then((r) => r.json());
        } finally {
          setBusy(false);
        }
      };

      const save = async () => {
        const bad = draft.watch.find((w) =>
          !/^[\w.-]+\/[\w.-]+$/.test(String(w.repo || '')) || !/^\d+$/.test(String(w.pr || '').trim()));
        if (bad) {
          setMsg('还有一行没填对：仓库要写成 owner/name，PR 号只能填数字（就是 PR 地址最后那段）');
          return;
        }
        try {
          const r = await post('/config', { patch: draft });
          setMsg(r.ok ? '已保存' : '保存失败：' + (r.error || ''));
          if (r.ok) {
            setDraft({
              ...r.config,
              watch: (r.config.watch || []).map((w) => ({ ...w })),
              notifyOn: [...(r.config.notifyOn || [])],
            });
          }
        } catch (e) {
          setMsg('保存失败：' + e.message);
        }
      };

      const poll = async () => {
        const r = await post('/poll', {});
        if (!r || !r.ok) {
          setMsg('检查失败：' + ((r && r.error) || ''));
        } else if (r.pending) {
          // 状态文件过期时插件已经把采集脚本拉起来了，这一轮本来就该空手回去
          setMsg('状态文件过期，已在后台拉起采集，稍等一会儿再点一次');
        } else {
          setMsg('已检查（来源 ' + (r.source || '?') + '），变化 ' + (r.changes || 0) + ' 条');
        }
      };

      const reset = async () => {
        // 误点一下就把监控列表全清了，先确认
        const sure = typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm('恢复默认会把监控列表、提醒类型、采集设置全部清空，确定？')
          : true;
        if (!sure) return;
        const r = await post('/config', { action: 'reset' });
        if (r && r.ok) {
          setDraft({ ...r.config, watch: [], notifyOn: [...(r.config.notifyOn || [])] });
          setMsg('已恢复默认');
        }
      };

      // 和保存时同一个判据：PR 号必须是数字
      const valid = draft.watch.every((w) =>
        /^[\w.-]+\/[\w.-]+$/.test(String(w.repo || '')) && /^\d+$/.test(String(w.pr || '').trim()));
      const source = draft.source || 'local';
      const st = stateData || {};
      const watched = st.watched || [];
      const changes = st.lastChanges || [];

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dmr-wrap' },

          h('div', { className: 'dmr-guide' },
            h('b', null, '它替你盯 PR。'),
            '把关心的 Pull Request 列进来，某个被合并、被关闭、或 CI 从通过变成失败时，',
            '它把一个空闲的会话叫起来。不替你改代码、不自动合并——只是「叫醒你」。',
            h('div', { style: { marginTop: 6 } },
              '除了 PR，也能盯你自己的仓库：star 涨了、来新 issue、来新 PR（这两样按关键字过滤，不然大仓库会吵）。',
              '选云端方案时这些都支持；纯本地方案只认合并 / 关闭 / CI 三种。'),
            h('div', { style: { marginTop: 6 } },
              '同一件事不会被报两遍：变化只在采集时产生一次，进「待汇报」队列；',
              '谁先看到（开工时的提醒，或会话中的插件）谁消费，消费掉的进 log 存档。')),

          /* ---- 监控列表 ---- */
          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '① 盯哪些 PR'),
            h('div', { className: 'dmr-sec-sub' },
              '一行一个。仓库写 ', h('code', null, '所有者/仓库名'),
              '（和 GitHub 地址里那两段一样）；PR 号是 PR 地址最后的数字。说明随便写，只是给你自己看。'),

            h(WatchList, {
              rows: draft.watch,
              watched,
              onChange: onChangeRow,
              onRemove: removeRow,
            }),

            h('div', { className: 'dmr-actions', style: { marginTop: 10 } },
              h('button', { className: 'dmr-btn', onClick: addRow, disabled: busy }, '＋ 添加一行'),
              valid ? null : h('span', { className: 'dmr-warn' }, '还有没填完整的行：仓库要 owner/name，PR 号要数字'))),

          /* ---- 方案 ---- */
          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '② 选一套方案'),
            h('div', { className: 'dmr-sec-sub' },
              '三套干的是同一件事，区别只在「谁来查、什么时候叫你」。机器不休眠、只用一个窗口，选一；',
              '想睡觉时也一直盯着，选二或三。'),

            h('div', { className: 'dmr-plan' },
              PLANS.map((p) => h('label', {
                key: p.id,
                className: 'dmr-plan-item' + (plan === p.id ? ' on' : ''),
              },
                h('input', {
                  type: 'radio', name: 'dmr-plan', checked: plan === p.id,
                  onChange: () => setPlan(p.id), style: { marginTop: 2 },
                }),
                h('div', null,
                  h('div', { className: 'dmr-plan-title' }, p.title),
                  h('div', { className: 'dmr-plan-desc' }, p.desc))))) ),

            plan === 'local' ? null : h(Field, { label: '状态文件路径' },
              h('input', {
                className: 'dmr-input dmr-mono',
                placeholder: 'C:\\path\\to\\状态.json',
                value: draft.stateFile || '', onChange: set('stateFile'),
              }),
              h(Note, null,
                '采集端写出来的文件。里面要有 ',
                h('code', null, 'pulledAt'),
                '（采集时间）、',
                h('code', null, 'prs'),
                '（PR 状态表）和 ',
                h('code', null, 'pending'),
                '（待汇报队列）。格式：',
                h('div', { className: 'dmr-mono', style: { marginTop: 4 } },
                  '{ "pulledAt": "…", "prs": { "owner/name#123": { "state": "open", "merged": false, "ci": "success" } },',
                  h('br'),
                  '  "pending": [ { "id": 1, "repo": "owner/name", "pr": 123, "kind": "merged" } ], "log": [] }'))),

            plan === 'local' ? null : h(Field, { label: '采集脚本（可选）' },
              h('input', {
                className: 'dmr-input dmr-mono',
                placeholder: '留空 = 完全靠外部程序更新文件',
                value: draft.collectScript || '', onChange: set('collectScript'),
              }),
              h(Note, null,
                '填了就由插件在「文件过期」时自己跑一次（一个能把云端结果落盘的脚本，比如 node xxx.mjs）。',
                ' 不填也行——那就完全由外部的定时任务负责更新，插件只读。')),

            plan === 'local' ? null : h(Field, { label: '开机自启（保活）' },
              h('label', { className: 'dmr-switch' },
                h('input', { type: 'checkbox', checked: Boolean(draft.autostart), onChange: set('autostart') }),
                h('span', null, draft.autostart ? '开' : '关')),
              h(Note, null,
                h('div', null, h('b', null, '干什么：'), '建一个 Windows 计划任务，登录时触发一次、之后每 30 分钟跑一次采集脚本。'),
                h('div', null, '这样 DSH 没开、也没人开会话时，云端的变化照样会被搬进本地文件，你下次开工直接就有数据。'),
                h('div', null, '用的是当前用户权限（不要管理员、不弹 UAC）。'),
                h('div', null,
                  h('b', null, '会自动关掉：'),
                  '切到「方案一 · 纯本地轮询」、关掉插件、或清空采集脚本时，这个任务会被自动删除 —— 免得机器上留着一个没人管的定时任务空跑。'),
                st.autostartState === 'installed'
                  ? h('div', { className: 'dmr-ok' }, '状态：计划任务已存在')
                  : st.autostartState === 'unsupported'
                    ? h('div', { className: 'dmr-hint' }, '状态：非 Windows，不支持')
                    : st.autostartState === 'error'
                      ? h('div', { className: 'dmr-warn' }, '状态：设置失败，看下面的错误')
                      : h('div', { className: 'dmr-hint' }, '状态：计划任务还没建'))),

            plan === 'local' ? null : h(Field, { label: '文件过期阈值（分钟）' },
              h('input', {
                className: 'dmr-num', type: 'number', min: 5, max: 1440,
                value: draft.staleMin, onChange: set('staleMin'),
              }),
              h(Note, null,
                '超过这么久没更新就当采集停了。',
                plan === 'file'
                  ? ' 这时会报错提醒你去看采集端。'
                  : ' 方案三下会改用直连 GitHub 兜底，你还有一个提醒不会丢。'))),

          /* ---- 什么时候叫我 ---- */
          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '③ 什么时候叫我'),
            h('div', { className: 'dmr-sec-sub' }, '只在「状态真的变了」的时候叫一次，不会反复喊同一件事。'),

            h(Field, { label: '总开关' },
              h('label', { className: 'dmr-switch' },
                h('input', { type: 'checkbox', checked: Boolean(draft.enabled), onChange: set('enabled') }),
                h('span', null, draft.enabled ? '开着（会查、会叫）' : '关着（不查、不叫，配置都保留）'))),

            h(Field, { label: '多久查一次（分钟）' },
              h('input', {
                className: 'dmr-num', type: 'number', min: 1, max: 240,
                value: draft.intervalMin, onChange: set('intervalMin'),
              }),
              h(Note, null,
                '盯的 PR 少，10 分钟够；盯十几个以上建议 30 分钟起。',
                ' GitHub 对未认证请求限流很低（每小时几十次），配了 token 会宽很多；间隔太短容易撞上限流。')),

            h(Field, { label: '提醒这些变化' },
              h('div', null,
                KIND_GROUPS.map((g) => {
                  const cloudOnly = plan === 'local' && g.requiresCloud;
                  return h('div', { key: g.title },
                  h('div', { className: 'dmr-group-title' }, g.title + (cloudOnly ? '（方案一不支持）' : '')),
                  g.items.map((k) => h('div', { key: k.id, className: 'dmr-kind' },
                    h('label', { className: 'dmr-switch' },
                      h('input', {
                        type: 'checkbox', checked: (draft.notifyOn || []).includes(k.id),
                        disabled: cloudOnly,
                        onChange: () => toggleKind(k.id),
                      }),
                      h('span', null, k.label)),
                    h(Note, null, k.note)))
                  );
                }))),

          /* ---- 凭据 ---- */
          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '④ GitHub 凭据'),
            h('div', { className: 'dmr-sec-sub' },
              plan === 'local'
                ? 'local 方案由插件自己读 GitHub，带个 token 才不容易被限流。'
                : '当前方案由云端采集器去读 GitHub，插件不直接访问 —— token 留给采集器那边处理，这里不用填。'),

            plan === 'local' ? h(Field, { label: 'Token' },
              h('input', {
                className: 'dmr-input', type: 'password',
                placeholder: 'ghp_… 或 github_pat_…（留空则用 GITHUB_TOKEN / git 凭据）',
                value: draft.githubToken || '', onChange: set('githubToken'),
              }),
              h(Note, null,
                h('div', null, h('b', null, '怎么弄：'), ' GitHub → Settings → Developer settings → Personal access tokens → 生成一个，'),
                h('div', null, '权限只要 ', h('code', null, 'repo'), ' 的只读（公开仓库甚至可以不勾）就够，只用来读 PR 和 CI 状态。'),
                h('div', null, '留空会依次尝试：环境变量 ', h('code', null, 'GITHUB_TOKEN'), ' → 本机 git 凭据（这台机器往 GitHub 推过东西的话通常直接能用）。')))
              : h('div', { className: 'dmr-hint' }, '切到「方案一 · 纯本地轮询」时，这里会出现 token 输入框。')),

          /* ---- 操作 ---- */
          h('div', { className: 'dmr-actions' },
            h('button', { className: 'dmr-btn primary', onClick: save, disabled: busy }, busy ? '处理中…' : '保存配置'),
            h('button', { className: 'dmr-btn', onClick: () => setDraft({ ...draft, notifyOn: KINDS.map((k) => k.id) }), disabled: busy }, '全选提醒'),
            h('button', { className: 'dmr-btn', onClick: () => setDraft({ ...draft, notifyOn: ['merged', 'closed', 'ci-failure'] }), disabled: busy }, '只留重要的'),
            h('button', { className: 'dmr-btn', onClick: poll, disabled: busy || !valid }, '现在查一次'),
            h('button', { className: 'dmr-btn', onClick: reset, disabled: busy }, '恢复默认'),
            msg ? h('span', { className: msg.startsWith('已') ? 'dmr-ok' : 'dmr-warn' }, msg) : null),

          /* ---- 状态 ---- */
          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '现在的情况'),
            st.fileAgeMin !== null && st.fileAgeMin !== undefined && st.fileAgeMin > (draft.staleMin || 60) * 2
              ? h('div', { className: 'dmr-warn' },
                  '⚠️ 快照已经 ', st.fileAgeMin, ' 分钟没更新了 —— 云端采集可能停了，或者状态文件路径不对。')
              : null,
            h('div', { className: 'dmr-state' },
              h('div', null, '上次检查：', st.lastPollAt ? new Date(st.lastPollAt).toLocaleString() : '还没检查过',
                st.lastSource ? h('span', { className: 'dmr-hint' }, '（来源 ' + st.lastSource + '）') : null),
              (source === 'file' || source === 'both')
                ? h('div', null, '状态文件：', st.fileAgeMin === null ? '读不到或没配' : st.fileAgeMin + ' 分钟前更新')
                : null,
              (st.pendingCount !== null && st.pendingCount !== undefined)
                ? h('div', null, '待汇报：', st.pendingCount > 0
                    ? h('span', { className: 'dmr-warn' }, st.pendingCount + ' 条（等人空闲了就叫）')
                    : h('span', null, '0 条（都报过了）'))
                : null,
              (st.lastEventId !== null && st.lastEventId !== undefined)
                ? h('div', null, '本机进度：收到第 ', String(st.lastEventId), ' 条事件')
                : null,
              (st.lastEventId !== null && st.lastEventId !== undefined)
                ? h('div', null, '本机进度：收到第 ', String(st.lastEventId), ' 条事件')
                : null,
              st.lastFireAt ? h('div', null, '上次叫醒：', new Date(st.lastFireAt).toLocaleString()) : null,
              st.lastError ? h('div', { className: 'dmr-warn' }, '出错：' + st.lastError) : null,
              (st.logRecent && st.logRecent.length)
                ? h('div', null, '最近报过：',
                    st.logRecent.map((e, i) => h('div', { key: i, className: 'dmr-mono' },
                      '#' + e.pr + ' ' + (e.repo || '') + '　' +
                      (e.kind === 'merged' ? '已合并' : e.kind === 'closed' ? '被关闭' : 'CI 挂了') +
                      '　' + (e.reportedBy || '?') + ' @ ' + String(e.reportedAt || '').slice(11, 16))))
                : null,
              changes.length
                ? h('div', null, '最近的变化：',
                    changes.map((c, i) => h('div', { key: i, className: 'dmr-mono' },
                      '#' + c.pr + ' ' + c.repo + '　' +
                      (c.kind === 'merged' ? '已合并' : c.kind === 'closed' ? '被关闭' : 'CI 挂了'))))
                : null,
              (st.repos && Object.keys(st.repos).length)
                ? h('div', { className: 'dmr-mono', style: { marginTop: 6 } },
                    Object.entries(st.repos)
                      .sort((a, b) => (Number(b[1].weekTotal) || 0) - (Number(a[1].weekTotal) || 0))
                      .slice(0, 5)
                      .map(([name, r]) =>
                      h('div', { key: name },
                        name + '　' + (r.stars || 0) + ' stars' +
                        (r.weekTotal > 0 ? '（本周 +' + r.weekTotal + '）' : '') + '　' +
                        (r.openIssues || 0) + ' open issues' +
                        (r.newestPR ? '　最新 PR #' + r.newestPR : ''))),
                    Object.keys(st.repos).length > 5
                      ? h('div', { className: 'dmr-hint' }, '……还有 ' + (Object.keys(st.repos).length - 5) + ' 个仓库')
                      : null)
                : null,
              (st.logTail && st.logTail.length)
                ? h('div', { className: 'dmr-hint', style: { marginTop: 6 } },
                    '最近采集记录：',
                    st.logTail.map((l, i) => h('div', { key: i, className: 'dmr-mono' }, l)))
                : null,
              watched.length
                ? h('div', { className: 'dmr-mono', style: { marginTop: 6 } },
                    watched.map((w, i) => h('div', { key: i },
                      '#' + w.pr + '　' + w.repo + '　' +
                      (w.current ? w.current.state + (w.current.merged ? '/merged' : '') + ' · ' + w.current.ci : '还没数据'))))
                : h('div', { className: 'dmr-hint' }, '监控列表是空的，先在 ① 里加一行。')))));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register(
            { name: 'settings.section', id: 'dsh-soda-market-radar', order: 37, label: '市场雷达' },
            SettingsPanel,
          );
        });
        ctx.slots.inject('plugins.bundle.config', function () {
          return ctx.slots.register({ name: 'plugins.bundle.config', key: 'dsh-soda-market-radar' }, SettingsPanel);
        });
      },
    };
  },
});
