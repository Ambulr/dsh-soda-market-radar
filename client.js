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
// 结构上拆成几个小组件（监控列表 / 提醒时机 / 凭据 / 状态），
// 每块自己闭合，免得一个大 h(...) 嵌套太深、括号数错一次就整个面板挂掉。

window.__ModuleLoader__.load({
  id: 'dsh-soda-market-radar',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const BASE = '/dsh-market-radar';
    const KINDS = [
      { id: 'merged', label: 'PR 被合并' },
      { id: 'closed', label: 'PR 被关闭（未合并）' },
      { id: 'ci-failure', label: 'CI 挂了' },
    ];

    const CSS = [
      '.dmr-wrap{display:flex;flex-direction:column;gap:14px;padding:4px 0 8px;}',
      '.dmr-hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;}',
      '.dmr-sec{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px;}',
      '.dmr-sec-title{font-size:12px;font-weight:600;margin-bottom:10px;}',
      '.dmr-row{display:grid;grid-template-columns:170px 1fr;gap:10px;align-items:center;margin-bottom:8px;}',
      '.dmr-label{font-size:12px;color:var(--dsw-alias-label-secondary);}',
      '.dmr-input,.dmr-num{font:inherit;font-size:12px;padding:5px 8px;border-radius:6px;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);',
      'color:var(--dsw-alias-label-primary);outline:none;box-sizing:border-box;}',
      '.dmr-input:focus,.dmr-num:focus{border-color:var(--dsw-alias-brand-primary);}',
      '.dmr-num{width:90px;}',
      '.dmr-switch{display:inline-flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;}',
      '.dmr-btn{font:inherit;font-size:12px;padding:5px 14px;border-radius:6px;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);',
      'color:var(--dsw-alias-label-primary);}',
      '.dmr-btn:hover{border-color:var(--dsw-alias-border-l2);}',
      '.dmr-btn.primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);}',
      '.dmr-btn:disabled{opacity:.55;cursor:default;}',
      '.dmr-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}',
      '.dmr-tbl{width:100%;border-collapse:collapse;font-size:12px;}',
      '.dmr-tbl th{text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary);',
      'padding:4px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.dmr-tbl td{padding:4px 6px;border-bottom:1px solid var(--dsw-alias-border-l1);vertical-align:middle;}',
      '.dmr-tbl input{width:100%;}',
      '.dmr-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;}',
      '.dmr-empty{color:var(--dsw-alias-label-secondary);font-size:12px;padding:10px 0;}',
      '.dmr-ok{color:var(--dsw-alias-brand-primary);}',
      '.dmr-warn{color:#d97706;}',
      '.dmr-state{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px 12px;',
      'font-size:12px;line-height:1.8;background:var(--dsw-alias-bg-layer-1);}',
      '.dmr-chip{display:inline-block;padding:1px 7px;border-radius:9px;font-size:11px;',
      'border:1px solid var(--dsw-alias-border-l1);margin-left:6px;}',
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
        props.children);
    }

    function WatchList(props) {
      const { rows, watched, onChange, onAdd, onRemove } = props;
      if (!rows.length) {
        return h('div', { className: 'dmr-empty' },
          '还没有要盯的 PR —— 点下面的「添加一行」，填上仓库（owner/name）和 PR 号。');
      }
      return h('table', { className: 'dmr-tbl' },
        h('thead', null,
          h('tr', null,
            h('th', { style: { width: '38%' } }, '仓库'),
            h('th', { style: { width: '14%' } }, 'PR'),
            h('th', { style: { width: '34%' } }, '说明（可选）'),
            h('th', { style: { width: '14%' } }, ''))),
        h('tbody', null,
          rows.map((w, i) => {
            const cur = (watched.find((x) => x.repo === w.repo && String(x.pr) === String(w.pr)) || {}).current;
            return h('tr', { key: i },
              h('td', null, h('input', {
                className: 'dmr-input dmr-mono', placeholder: 'owner/name', value: w.repo || '',
                onChange: (e) => onChange(i, 'repo', e.target.value),
              })),
              h('td', null, h('input', {
                className: 'dmr-input', placeholder: '123', value: w.pr === 0 ? '' : (w.pr || ''),
                onChange: (e) => onChange(i, 'pr', e.target.value),
              })),
              h('td', null, h('input', {
                className: 'dmr-input', placeholder: '我的功能', value: w.what || '',
                onChange: (e) => onChange(i, 'what', e.target.value),
              })),
              h('td', null,
                h('button', { className: 'dmr-btn', onClick: () => onRemove(i) }, '删除'),
                cur ? h('span', { className: 'dmr-chip' }, cur.state + (cur.merged ? '/merged' : '') + ' · ' + cur.ci) : null));
          })));
    }

    function NotifyBlock(props) {
      const { draft, set } = props;
      return h('div', null,
        h(Field, { label: '启用' },
          h('label', { className: 'dmr-switch' },
            h('input', { type: 'checkbox', checked: Boolean(draft.enabled), onChange: set('enabled') }),
            h('span', null, draft.enabled ? '开' : '关'))),
        h(Field, { label: '轮询间隔（分钟）' },
          h('input', { className: 'dmr-num', type: 'number', min: 1, max: 240, value: draft.intervalMin, onChange: set('intervalMin') })),
        h(Field, { label: '提醒这些变化' },
          h('div', { className: 'dmr-actions' },
            KINDS.map((k) => h('label', { key: k.id, className: 'dmr-switch' },
              h('input', {
                type: 'checkbox', checked: draft.notifyOn.includes(k.id),
                onChange: () => props.onToggleKind(k.id),
              }),
              h('span', null, k.label))))));
    }

    function StateBlock(props) {
      const st = props.state || {};
      const watched = st.watched || [];
      const changes = st.lastChanges || [];
      return h('div', { className: 'dmr-state' },
        h('div', null, '上次检查：', st.lastPollAt ? new Date(st.lastPollAt).toLocaleString() : '还没检查过'),
        changes.length
          ? h('div', null, '最近变化：',
              changes.map((c, i) => h('div', { key: i, className: 'dmr-mono' },
                '#' + c.pr + ' ' + c.repo + '　' +
                (c.kind === 'merged' ? '已合并' : c.kind === 'closed' ? '被关闭' : 'CI ' + (c.kind === 'ci-failure' ? '挂了' : '恢复')))))
          : null,
        st.lastFireAt ? h('div', null, '上次叫醒：', new Date(st.lastFireAt).toLocaleString()) : null,
        st.lastError ? h('div', { className: 'dmr-warn' }, '错误：' + st.lastError) : null,
        watched.length
          ? h('div', { className: 'dmr-mono', style: { marginTop: 6 } },
              watched.map((w, i) => h('div', { key: i },
                '#' + w.pr + '　' + w.repo + '　' +
                (w.current ? w.current.state + (w.current.merged ? '/merged' : '') + ' · ' + w.current.ci : '还没数据'))))
          : null);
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
        const next = draft.watch.map((w, idx) => (idx === i ? { ...w, [key]: value } : w));
        setDraft({ ...draft, watch: next });
        setMsg('');
      };

      const addRow = () => setDraft({ ...draft, watch: [...draft.watch, { repo: '', pr: '', what: '' }] });
      const removeRow = (i) => setDraft({ ...draft, watch: draft.watch.filter((_, idx) => idx !== i) });

      const toggleKind = (id) => {
        const has = draft.notifyOn.includes(id);
        setDraft({ ...draft, notifyOn: has ? draft.notifyOn.filter((k) => k !== id) : [...draft.notifyOn, id] });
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
        setMsg(r && r.ok ? '已检查，变化 ' + (r.changes || 0) + ' 条' : '检查失败：' + ((r && r.error) || ''));
      };

      const reset = async () => {
        const r = await post('/config', { action: 'reset' });
        if (r && r.ok) {
          setDraft({ ...r.config, watch: [], notifyOn: [...(r.config.notifyOn || [])] });
          setMsg('已恢复默认');
        }
      };

      const valid = draft.watch.every((w) =>
        /^[\w.-]+\/[\w.-]+$/.test(String(w.repo || '')) && String(w.pr || '').trim() !== '');

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dmr-wrap' },
          h('div', { className: 'dmr-hint' },
            '填几个你想盯的 PR，插件每隔一段时间查一次；某个被合并、被关闭或 CI 挂了，就把一个空闲的会话叫起来。纯本地运行，不需要服务器。'),

          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '监控列表'),
            h(WatchList, {
              rows: draft.watch,
              watched: (stateData && stateData.watched) || [],
              onChange: onChangeRow,
              onAdd: addRow,
              onRemove: removeRow,
            }),
            h('div', { className: 'dmr-actions', style: { marginTop: 10 } },
              h('button', { className: 'dmr-btn', onClick: addRow, disabled: busy }, '添加一行'),
              valid ? null : h('span', { className: 'dmr-warn' }, '有没填完整的行：仓库要 owner/name，PR 号要数字'))),

          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, '什么时候叫我'),
            h(NotifyBlock, { draft, set, onToggleKind: toggleKind })),

          h('div', { className: 'dmr-sec' },
            h('div', { className: 'dmr-sec-title' }, 'GitHub 凭据'),
            h(Field, { label: 'Token' },
              h('input', {
                className: 'dmr-input', type: 'password',
                placeholder: '留空则用环境变量 GITHUB_TOKEN 或本机 git 凭据',
                value: draft.githubToken || '', onChange: set('githubToken'),
              })),
            h('div', { className: 'dmr-hint' }, '只读权限就够。本机往 GitHub 推过东西的话，留空通常也能直接用。')),

          h('div', { className: 'dmr-actions' },
            h('button', { className: 'dmr-btn primary', onClick: save, disabled: busy }, busy ? '处理中…' : '保存'),
            h('button', { className: 'dmr-btn', onClick: poll, disabled: busy || !valid }, '立即检查'),
            h('button', { className: 'dmr-btn', onClick: reset, disabled: busy }, '恢复默认'),
            msg ? h('span', { className: msg.startsWith('已') ? 'dmr-ok' : 'dmr-warn' }, msg) : null),

          h(StateBlock, { state: stateData })));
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
