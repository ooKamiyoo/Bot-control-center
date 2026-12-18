(() => {
  let robots = [];
  let selectedId = null;
  let memDraft = null;
  let activeTab = 'conv';
  let acting = false;
  let lastConvKey = '';
  let convFilterKey = '';
  let convUsers = [];
  let convUsersSig = '';
  let convLoaded = [];
  let convHasMore = false;
  let convForRobot = null;
  let convLoadingOlder = false;
  const CONV_DAY_MS = 24 * 60 * 60 * 1000;
  let lastLogText = '';
  let envStatus = null;
  let setupForced = false;
  let robotOrder = null;
  let dragId = null;
  let dropTargetId = null;
  let dropBefore = true;
  let pendingSelectId = null;

  const $ = (id) => document.getElementById(id);
  const stateMeta = {
    online: ['在线 · 空闲', 'green'],
    working: ['工作中', 'blue'],
    offline: ['已关闭', 'gray'],
    connecting: ['连接中', 'yellow'],
    error: ['异常', 'red'],
  };
  const MODELS = [
    'Auto', 'Fast', 'Qwen4-Max', 'Qwen3.8-Max', 'Qwen3.8-Flash', 'MiniMax-M4', 'Step-5',
    'DeepSeek-V4-Pro', 'DeepSeek-Flash', 'GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash',
    'Kimi-K3.1-Pro', 'MiniMax-M3.1-Flash', 'MiMo-V2.6-Pro',
  ];

  async function api(path, opts) {
    const r = await fetch(path, opts);
    return r.json();
  }
  function fmtTime(t) {
    if (!t) return '-';
    try {
      return new Date(t).toLocaleString('zh-CN', { hour12: false });
    } catch {
      return t;
    }
  }
  function fmtAgo(t) {
    if (!t) return '-';
    const s = Math.round((Date.now() - Date.parse(t)) / 1000);
    if (s < 0) return '刚刚';
    if (s < 60) return s + ' 秒前';
    if (s < 3600) return Math.round(s / 60) + ' 分钟前';
    if (s < 86400) return Math.round(s / 3600) + ' 小时前';
    return Math.round(s / 86400) + ' 天前';
  }
  // 进程运行总时长（基于 startedAt，负数归零）
  function fmtDuration(ms) {
    const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (d > 0) return `${d} 天 ${h} 小时 ${m} 分`;
    if (h > 0) return `${h} 小时 ${m} 分 ${s} 秒`;
    if (m > 0) return `${m} 分 ${s} 秒`;
    return `${s} 秒`;
  }
  function uptimeText(startedAt) {
    const t = Date.parse(startedAt || '');
    if (!Number.isFinite(t)) return '已运行 -';
    return '已运行 ' + fmtDuration(Date.now() - t);
  }
  function tickUptimes() {
    document.querySelectorAll('.ri-uptime[data-start]').forEach((el) => {
      el.textContent = uptimeText(el.dataset.start);
    });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const QUOTE_TYPE_LABELS = { text: '文本', voice: '语音', image: '图片', file: '文件', mixed: '图文混排' };
  function quoteBlock(q) {
    if (!q || typeof q !== 'object') return '';
    const text = String(q.text || '').replace(/\s+/g, ' ').trim();
    if (!text && !q.msgtype) return '';
    const label = QUOTE_TYPE_LABELS[q.msgtype] || q.msgtype || '消息';
    const preview = text.length > 160 ? text.slice(0, 160) + '…' : text;
    return `<div class="conv-quote"><span class="conv-quote-tag">引用 · ${esc(label)}</span>${esc(preview || '（无文本内容）')}${q.truncated ? '<span class="conv-quote-note">已截断</span>' : ''}</div>`;
  }
  function resetTabsCache() {
    lastConvKey = '';
    lastLogText = '';
  }
  function reloadActiveTab() {
    if (activeTab === 'cfg') loadConfig();
    else if (activeTab === 'role') loadRoleConfig();
    else refreshTab();
  }

  async function refresh() {
    try {
      const data = await api('/api/robots');
      if (!data || data.ok === false) {
        robots = [];
        $('apiStatus').textContent =
          data && data.error === 'unauthorized' ? '未授权（请用带令牌地址打开）' : '服务异常';
        renderSidebar();
        renderDetail();
        return;
      }
      robots = data.robots || [];
      $('apiStatus').textContent = '正常';
    } catch {
      $('apiStatus').textContent = '服务不可用';
    }
    if (pendingSelectId) {
      if (robots.find((r) => r.id === pendingSelectId)) {
        selectedId = pendingSelectId;
        resetTabsCache();
        reloadActiveTab();
      }
      pendingSelectId = null;
    }
    if (!robots.find((r) => r.id === selectedId)) {
      selectedId = robots[0] ? robots[0].id : null;
      resetTabsCache();
      if (activeTab === 'cfg') loadConfig();
      else if (activeTab === 'role') loadRoleConfig();
    }
    renderSidebar();
    renderDetail();
  }

  function sortedRobots() {
    if (!robotOrder) return robots;
    const rank = new Map(robotOrder.map((id, i) => [id, i]));
    const max = Number.MAX_SAFE_INTEGER;
    return robots.slice().sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : max;
      const rb = rank.has(b.id) ? rank.get(b.id) : max;
      return ra - rb;
    });
  }
  function clearDropMarks(ul) {
    dropTargetId = null;
    ul.querySelectorAll('.robot-item').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  }
  function markDrop(ul, el, before) {
    if (dropTargetId === el.dataset.id && dropBefore === before) return;
    clearDropMarks(ul);
    dropTargetId = el.dataset.id;
    dropBefore = before;
    el.classList.add(before ? 'drop-before' : 'drop-after');
  }
  function dropRobot(sourceId, targetId, before) {
    dragId = null;
    const ul = $('robotList');
    clearDropMarks(ul);
    if (!sourceId || sourceId === targetId) return;
    const ids = sortedRobots().map((r) => r.id);
    const from = ids.indexOf(sourceId);
    if (from < 0) return;
    ids.splice(from, 1);
    if (targetId) {
      const to = ids.indexOf(targetId);
      if (to < 0) ids.push(sourceId);
      else ids.splice(before ? to : to + 1, 0, sourceId);
    } else {
      ids.push(sourceId);
    }
    robotOrder = ids;
    renderSidebar();
    api('/api/robots/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: ids }),
    }).catch(() => {});
  }

  function renderSidebar() {
    if (dragId) return;
    const ul = $('robotList');
    ul.innerHTML =
      sortedRobots()
        .map((r) => {
          const [label, color] = stateMeta[r.state] || [r.state, 'gray'];
          const act = r.id === selectedId ? ' active' : '';
          const uptimeLine = r.startedAt
            ? `<div class="ri-uptime" data-start="${esc(r.startedAt)}">${esc(uptimeText(r.startedAt))}</div>`
            : '<div class="ri-uptime">已运行 -</div>';
          return `<li class="robot-item${act}" data-id="${esc(r.id)}" draggable="true">
        <div class="ri-top"><span class="dot ${color}"></span><span class="ri-name">${esc(r.name)}</span></div>
        <div class="ri-sub"><span class="ri-state">${esc(label)}</span><span>${esc(r.model)}</span></div>
        ${uptimeLine}
      </li>`;
        })
        .join('') ||
        `<li class="robot-empty">未发现机器人（${esc(
          envStatus && envStatus.robotsDir ? envStatus.robotsDir : '机器人目录'
        )}）</li>`;
    ul.querySelectorAll('.robot-item').forEach((el) => {
      el.onclick = () => {
        selectedId = el.dataset.id;
        resetTabsCache();
        renderSidebar();
        renderDetail();
        reloadActiveTab();
      };
      el.addEventListener('dragstart', (e) => {
        dragId = el.dataset.id;
        el.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          try {
            e.dataTransfer.setData('text/plain', dragId);
          } catch {}
        }
      });
      el.addEventListener('dragend', () => {
        dragId = null;
        clearDropMarks(ul);
        el.classList.remove('dragging');
        if (el.isConnected) renderSidebar();
      });
      el.addEventListener('dragover', (e) => {
        if (!dragId || el.dataset.id === dragId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = el.getBoundingClientRect();
        markDrop(ul, el, e.clientY < rect.top + rect.height / 2);
      });
      el.addEventListener('drop', (e) => {
        if (!dragId) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = el.getBoundingClientRect();
        dropRobot(dragId, el.dataset.id, e.clientY < rect.top + rect.height / 2);
      });
    });
    ul.ondragover = (e) => {
      if (!dragId || e.target !== ul) return;
      const items = ul.querySelectorAll('.robot-item');
      if (!items.length) return;
      const last = items[items.length - 1];
      if (last.dataset.id === dragId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      markDrop(ul, last, false);
    };
    ul.ondrop = (e) => {
      if (!dragId || e.target !== ul) return;
      e.preventDefault();
      const items = ul.querySelectorAll('.robot-item');
      const last = items.length ? items[items.length - 1] : null;
      if (last && last.dataset.id !== dragId) dropRobot(dragId, last.dataset.id, false);
    };
  }

  function renderDetail() {
    const r = robots.find((x) => x.id === selectedId);
    if (!r) {
      $('detail').classList.add('hidden');
      $('empty').classList.remove('hidden');
      return;
    }
    $('detail').classList.remove('hidden');
    $('empty').classList.add('hidden');
    $('botName').textContent = r.name;
    const [label, color] = stateMeta[r.state] || [r.state, 'gray'];
    $('stateLabel').innerHTML = `<span class="dot ${color}"></span>${esc(label)}`;
    $('cModel').textContent = r.model;
    $('cPid').textContent = r.pid || '-';
    $('cCredits').textContent = (Number(r.totalCredits) || 0).toFixed(4) + ' credits';
    $('cCalls').textContent = r.totalCalls || 0;
    $('cLastMsg').textContent = r.lastMessageAt ? fmtAgo(r.lastMessageAt) : '-';
    $('cStart').textContent = r.startedAt ? fmtTime(r.startedAt) : '-';

    $('btnStart').disabled = r.alive || acting;
    $('btnStop').disabled = !r.alive || acting;
    $('btnRestart').disabled = !r.alive || acting;
    $('btnDelete').disabled = acting;

    const tb = $('taskBanner');
    if (r.currentTask) {
      const t = r.currentTask;
      const elapsed = Math.max(0, Math.round((Date.now() - Date.parse(t.since)) / 1000));
      const turnText = t.turn
        ? r.memoryEnabled === false
          ? '单轮 · '
          : `第 ${t.turn}/${t.maxTurns || r.maxTurns || 5} 轮 · `
        : '';
      tb.textContent = `执行中：${turnText}已 ${elapsed}s · 「${(t.prompt || '').slice(0, 60)}」`;
      tb.classList.remove('hidden');
    } else {
      tb.classList.add('hidden');
    }
  }

  // 对话来源（私聊 user:<userid> / 群聊 group:<chatid>）：模糊搜索下拉、筛选与备注名称
  function convUserLabel(key) {
    const k = String(key || '');
    if (!/^(user|group):/.test(k)) return '';
    const scope = k.startsWith('group:') ? '群聊' : '私聊';
    const u = convUsers.find((x) => x.key === k);
    if (u && u.name) return `${scope} · ${u.name}`;
    const id = k.slice(k.indexOf(':') + 1);
    return `${scope} · …${id.slice(-8)}`;
  }
  function renderConvOptions() {
    const box = $('convOptions');
    if (!box) return;
    const kw = String($('convSearch').value || '').trim().toLowerCase();
    const items = [];
    if (!kw || '全部对话来源'.includes(kw)) {
      items.push(
        `<div class="conv-option${convFilterKey ? '' : ' active'}" data-key="">全部对话来源</div>`
      );
    }
    const matched = convUsers.filter((u) => {
      if (!kw) return true;
      const label = convUserLabel(u.key).toLowerCase();
      const id = u.key.slice(u.key.indexOf(':') + 1).toLowerCase();
      return label.includes(kw) || id.includes(kw);
    });
    for (const u of matched) {
      items.push(
        `<div class="conv-option${u.key === convFilterKey ? ' active' : ''}" data-key="${esc(u.key)}">${esc(convUserLabel(u.key))}（${u.count}）</div>`
      );
    }
    box.innerHTML = items.length
      ? items.join('')
      : '<div class="conv-option-empty">无匹配来源</div>';
    box.querySelectorAll('.conv-option').forEach((el) => {
      el.onmousedown = (e) => {
        e.preventDefault();
        pickConvUser(el.dataset.key || '');
      };
    });
  }
  function updateConvClear() {
    const btn = $('convClear');
    if (!btn) return;
    btn.classList.toggle('hidden', !String($('convSearch').value || '').trim());
  }
  function pickConvUser(key) {
    convFilterKey = key;
    $('convSearch').value = key ? convUserLabel(key) : '';
    $('convOptions').classList.add('hidden');
    updateConvClear();
    resetConvLoaded();
    refreshTab();
  }
  function syncConvUsers(users) {
    convUsers = users;
    const sig = JSON.stringify(users.map((u) => [u.key, u.name, u.count]));
    if (sig === convUsersSig) return;
    convUsersSig = sig;
    if (convFilterKey && !users.some((u) => u.key === convFilterKey)) {
      convFilterKey = '';
      $('convSearch').value = '';
    } else if (convFilterKey) {
      $('convSearch').value = convUserLabel(convFilterKey);
    }
    updateConvClear();
    if (!$('convOptions').classList.contains('hidden')) renderConvOptions();
  }
  $('convSearch').onfocus = () => {
    renderConvOptions();
    $('convOptions').classList.remove('hidden');
  };
  $('convSearch').oninput = () => {
    updateConvClear();
    renderConvOptions();
    $('convOptions').classList.remove('hidden');
  };
  $('convSearch').onblur = () => {
    $('convOptions').classList.add('hidden');
    $('convSearch').value = convFilterKey ? convUserLabel(convFilterKey) : '';
    updateConvClear();
  };
  $('convSearch').onkeydown = (e) => {
    if (e.key === 'Escape') {
      $('convSearch').value = convFilterKey ? convUserLabel(convFilterKey) : '';
      $('convOptions').classList.add('hidden');
      updateConvClear();
      $('convSearch').blur();
    } else if (e.key === 'Enter') {
      const first = $('convOptions').querySelector('.conv-option');
      if (first) pickConvUser(first.dataset.key || '');
    }
  };
  // 清空筛选按钮：一键回到「全部对话来源」（不触发 blur，避免先恢复旧值）
  $('convClear').onmousedown = (e) => e.preventDefault();
  $('convClear').onclick = () => {
    $('convSearch').value = '';
    $('convOptions').classList.add('hidden');
    if (convFilterKey) {
      convFilterKey = '';
      resetConvLoaded();
      refreshTab();
    }
    updateConvClear();
    $('convSearch').blur();
  };
  // 来源备注弹窗（Electron 不支持 window.prompt，改用页面内弹窗）
  let aliasTargetKey = '';
  function openAliasModal() {
    if (!convFilterKey) {
      window.alert('请先在上方输入关键字并选择一个对话来源');
      return;
    }
    aliasTargetKey = convFilterKey;
    const cur = convUsers.find((u) => u.key === convFilterKey);
    $('aliasTarget').textContent = `${convUserLabel(convFilterKey)}（${convFilterKey}）`;
    $('aliasInput').value = (cur && cur.name) || '';
    $('aliasMsg').textContent = '';
    $('modalAlias').classList.remove('hidden');
    setTimeout(() => $('aliasInput').focus(), 0);
  }
  async function saveAlias() {
    if (!selectedId || !aliasTargetKey) return;
    $('aliasMsg').textContent = '保存中…';
    const r = await api(`/api/robots/${encodeURIComponent(selectedId)}/contacts`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: aliasTargetKey, name: $('aliasInput').value.trim() }),
    });
    if (!r || !r.ok) {
      $('aliasMsg').textContent = '保存失败：' + ((r && r.error) || '未知错误');
      return;
    }
    $('modalAlias').classList.add('hidden');
    convUsersSig = '';
    lastConvKey = '';
    refreshTab();
  }
  $('convAliasBtn').onclick = openAliasModal;
  $('aliasCancel').onclick = () => $('modalAlias').classList.add('hidden');
  $('aliasSave').onclick = saveAlias;
  $('aliasInput').onkeydown = (e) => {
    if (e.key === 'Enter') saveAlias();
    else if (e.key === 'Escape') $('modalAlias').classList.add('hidden');
  };

  // 对话记录懒加载：默认只加载最近 24 小时，点击按钮按时间游标向前加载更早记录
  function resetConvLoaded() {
    convLoaded = [];
    convHasMore = false;
    lastConvKey = '';
  }
  function convSig() {
    const first = convLoaded[0];
    const last = convLoaded[convLoaded.length - 1];
    return [
      convFilterKey,
      convLoaded.length,
      convHasMore ? 1 : 0,
      first ? first.ts || '' : '',
      last ? last.ts || '' : '',
    ].join('|');
  }
  function renderConvList() {
    const cards = convLoaded
      .slice()
      .reverse()
      .map((c) => {
        const turnLabel =
          c.memory === false
            ? '单轮'
            : `第${c.turn == null ? '-' : c.turn}/${c.maxTurns || 5}轮`;
        const meta = c.ok
          ? `${fmtTime(c.ts)} · ${turnLabel} · ${c.credits != null ? Number(c.credits).toFixed(4) + ' credits · ' : ''}${((c.durationMs || 0) / 1000).toFixed(1)}s`
          : `${fmtTime(c.ts)} · 失败 · ${((c.durationMs || 0) / 1000).toFixed(1)}s`;
        const srcLabel = convUserLabel(c.userKey);
        const srcScope = String(c.userKey || '').startsWith('group:') ? 'group' : 'user';
        return `<div class="conv">
          <div class="conv-head"><span class="conv-meta">${esc(meta)}</span>${srcLabel ? `<span class="conv-src ${srcScope}">${esc(srcLabel)}</span>` : ''}</div>
          ${quoteBlock(c.quote)}
          <div class="conv-q">${esc(c.question || '')}</div>
          <div class="conv-a">${esc(c.ok ? c.answer || '' : c.error || '')}</div>
        </div>`;
      })
      .join('');
    const placeholder = convLoaded.length
      ? ''
      : `<div class="placeholder">最近 24 小时暂无对话记录${convHasMore ? '，点击下方按钮加载更早的记录' : ''}</div>`;
    const footer = convHasMore
      ? '<div class="conv-more"><button id="convMoreBtn" class="btn">加载更早的记录</button></div>'
      : convLoaded.length
        ? '<div class="conv-more conv-more-end">已加载全部记录</div>'
        : '';
    $('convList').innerHTML = placeholder + cards + footer;
    const moreBtn = $('convMoreBtn');
    if (moreBtn) moreBtn.onclick = loadOlderConv;
  }
  async function loadOlderConv() {
    if (!selectedId || convLoadingOlder) return;
    convLoadingOlder = true;
    const btn = $('convMoreBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '加载中…';
    }
    const robot = selectedId;
    try {
      const params = new URLSearchParams();
      params.set('limit', '50');
      const oldest = convLoaded[0];
      if (oldest && oldest.ts) params.set('before', oldest.ts);
      if (convFilterKey) params.set('userKey', convFilterKey);
      const d = await api(
        `/api/robots/${encodeURIComponent(robot)}/conversations?${params.toString()}`
      );
      if (selectedId === robot && convForRobot === robot) {
        if (Array.isArray(d.conversations) && d.conversations.length) {
          convLoaded = d.conversations.concat(convLoaded);
        }
        convHasMore = !!d.hasMore;
      }
    } catch {}
    convLoadingOlder = false;
    if (selectedId === robot && convForRobot === robot) {
      lastConvKey = convSig();
      renderConvList();
    }
  }

  // 对话记录 / 日志：内容没变不重建 DOM，日志保留滚动位置（在底部则跟随）
  async function refreshTab() {
    if (!selectedId) return;
    try {
      if (activeTab === 'conv') {
        if (convForRobot !== selectedId) {
          convForRobot = selectedId;
          resetConvLoaded();
        }
        const params = new URLSearchParams();
        let initial = false;
        if (!convLoaded.length) {
          // 首次 / 列表为空：默认只展示最近 24 小时
          initial = true;
          params.set('limit', '50');
          params.set('since', new Date(Date.now() - CONV_DAY_MS).toISOString());
        } else {
          // 增量轮询：只拉取比当前最新一条更新的记录并追加
          params.set('limit', '200');
          params.set('since', convLoaded[convLoaded.length - 1].ts || '');
        }
        if (convFilterKey) params.set('userKey', convFilterKey);
        const d = await api(
          `/api/robots/${encodeURIComponent(selectedId)}/conversations?${params.toString()}`
        );
        if (convForRobot !== selectedId || !d || d.ok === false) return;
        syncConvUsers(Array.isArray(d.users) ? d.users : []);
        if (initial) {
          convLoaded = Array.isArray(d.conversations) ? d.conversations.slice() : [];
          convHasMore = !!d.hasMore;
        } else {
          const newestTs = convLoaded[convLoaded.length - 1].ts || '';
          const fresh = (Array.isArray(d.conversations) ? d.conversations : []).filter(
            (r) => typeof r.ts === 'string' && r.ts > newestTs
          );
          if (fresh.length) convLoaded = convLoaded.concat(fresh);
        }
        const key = convSig();
        if (key === lastConvKey) return;
        lastConvKey = key;
        renderConvList();
      } else if (activeTab === 'log') {
        const d = await api(`/api/robots/${encodeURIComponent(selectedId)}/log?lines=200`);
        const text = (d.lines || []).join('\n');
        if (text === lastLogText) return;
        lastLogText = text;
        let pre = document.querySelector('#tab-log pre.log');
        if (!pre) {
          $('tab-log').innerHTML = '<pre class="log"></pre>';
          pre = document.querySelector('#tab-log pre.log');
          pre.textContent = text;
          pre.scrollTop = pre.scrollHeight;
        } else {
          const nearBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30;
          const prevTop = pre.scrollTop;
          pre.textContent = text;
          pre.scrollTop = nearBottom ? pre.scrollHeight : prevTop;
        }
      }
    } catch {}
  }

  // 配置 Tab
  function memScopeLabel(key) {
    return String(key || '').startsWith('group:') ? '群共享记忆' : '用户个人记忆';
  }

  function renderMemoryDraft() {
    const wrap = $('memWrap');
    if (!wrap) return;
    if (memDraft === null) {
      wrap.innerHTML = '<div class="placeholder">加载中…</div>';
      return;
    }
    const keys = Object.keys(memDraft).sort();
    if (!keys.length) {
      wrap.innerHTML = '<div class="placeholder">暂无长期记忆条目</div>';
      return;
    }
    wrap.innerHTML = keys
      .map((key) => {
        const list = memDraft[key] || [];
        const rows = list
          .map(
            (it, i) =>
              `<div class="mem-row"><span class="mem-idx">${i + 1}.</span>` +
              `<input class="mem-text" data-key="${esc(key)}" data-idx="${i}" maxlength="120" value="${esc(it.text || '')}">` +
              `<button class="btn mem-del" data-key="${esc(key)}" data-idx="${i}">删除</button></div>`
          )
          .join('');
        return (
          `<div class="mem-group"><div class="mem-head">` +
          `<span class="mem-key"><b>${esc(memScopeLabel(key))}</b> · ${esc(key)}</span>` +
          `<span><button class="btn mem-add" data-key="${esc(key)}">＋ 添加一条</button> ` +
          `<button class="btn danger mem-clear" data-key="${esc(key)}">清空</button></span></div>` +
          `${rows || '<div class="mem-empty">（空）</div>'}</div>`
        );
      })
      .join('');
    wrap.querySelectorAll('.mem-text').forEach((el) => {
      el.oninput = () => {
        const k = el.dataset.key;
        const i = Number(el.dataset.idx);
        if (memDraft[k] && memDraft[k][i]) memDraft[k][i].text = el.value;
      };
    });
    wrap.querySelectorAll('.mem-del').forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.key;
        const i = Number(el.dataset.idx);
        if (!memDraft[k]) return;
        memDraft[k].splice(i, 1);
        if (!memDraft[k].length) delete memDraft[k];
        renderMemoryDraft();
      };
    });
    wrap.querySelectorAll('.mem-add').forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.key;
        if (!memDraft[k]) memDraft[k] = [];
        memDraft[k].push({ text: '', createdAt: new Date().toISOString() });
        renderMemoryDraft();
      };
    });
    wrap.querySelectorAll('.mem-clear').forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.key;
        if (!window.confirm(`清空「${memScopeLabel(k)} ${k}」的全部记忆？`)) return;
        delete memDraft[k];
        renderMemoryDraft();
      };
    });
  }

  function addMemoryBucket(prefix, tipText) {
    if (memDraft === null) memDraft = {};
    const raw = window.prompt(tipText);
    if (!raw) return;
    const id = String(raw)
      .trim()
      .replace(/^[a-z]+:/i, '');
    if (!id) return;
    const key = `${prefix}:${id}`;
    if (!memDraft[key]) memDraft[key] = [];
    renderMemoryDraft();
  }

  async function loadRobotMemory() {
    const id = selectedId;
    if (!id) return;
    let memory = {};
    try {
      const d = await api(`/api/robots/${encodeURIComponent(id)}/memory`);
      memory = (d && d.ok && d.memory) || {};
    } catch {}
    if (selectedId !== id) return;
    memDraft = memory;
    renderMemoryDraft();
  }

  async function loadConfig() {
    if (!selectedId) return;
    const d = await api(`/api/robots/${encodeURIComponent(selectedId)}/config`);
    if (!d || !d.ok) {
      $('tab-cfg').innerHTML = `<div class="placeholder">${esc((d && d.error) || '加载失败')}</div>`;
      return;
    }
    const c = d.config;
    const modelOpts = MODELS.map((m) => `<option${m === c.qoderModel ? ' selected' : ''}>${m}</option>`).join('');
    const tip = (text) => `<span class="cfg-tip" data-tip="${esc(text)}" tabindex="0">!</span>`;
    const field = (label, id, control, desc) =>
      `<div class="cfg-item"><label class="cfg-label" for="${id}">${label}</label><div class="cfg-control">${control}${desc ? tip(desc) : ''}</div></div>`;
    $('tab-cfg').innerHTML = `
      <div class="cfg-wrap">
          <section class="cfg-section">
            <h3 class="cfg-section-title">基础配置</h3>
            <div class="cfg-grid">
              ${field('名称', 'cfgName', `<input id="cfgName" value="${esc(c.name)}">`, '机器人在天网与企业微信会话中显示的名称')}
              ${field('Bot ID', 'cfgBotId', `<input id="cfgBotId" value="${esc(c.botId)}" disabled>`, '企业微信机器人唯一标识，只读，不支持在此修改')}
              ${field('Secret', 'cfgSecret', `<input id="cfgSecret" type="password" placeholder="${esc(c.secret)}">`, '企业微信机器人 Secret，留空则不修改')}
              ${field('PAT', 'cfgPat', `<input id="cfgPat" type="password" placeholder="${esc(c.qoderPat)}">`, 'Qoder 个人访问令牌，留空则不修改')}
              ${field('工作区', 'cfgWorkdir', `<input id="cfgWorkdir" value="${esc(c.qoderWorkdir)}">`, '机器人执行任务的工作目录')}
              ${field('附加目录', 'cfgAddDirs', `<input id="cfgAddDirs" value="${esc((c.qoderAddDirs || []).join(';'))}">`, '机器人可额外访问的目录，多个路径用分号（;）分隔')}
              ${field('模型', 'cfgModel', `<select id="cfgModel">${modelOpts}</select>`, 'Qoder 回答使用的模型，Auto 为自动选择')}
              ${field('白名单 userid', 'cfgAllowed', `<input id="cfgAllowed" value="${esc((c.allowedUsers || []).join(','))}">`, '允许使用机器人的企业微信 userid，多个用逗号分隔；仅名单内成员可用。留空且未勾选「允许所有成员使用」时将拒绝所有成员；被拒时日志记录发送者 userid 且机器人回复提示其 userid')}
              ${field('允许所有成员使用', 'cfgAllowAll', `<input id="cfgAllowAll" type="checkbox"${c.allowAllUsers ? ' checked' : ''}>`, '勾选后不做 userid 白名单限制（由企微平台使用权限把关）；不勾选时仅白名单内的成员可用，白名单留空则全部拒绝')}
              ${field('文档输出目录', 'cfgDocOutDir', `<input id="cfgDocOutDir" value="${esc(c.docOutputDir || '')}">`, '机器人产出的需求文档、测试用例等正式文档自动保存到该目录（由程序代为落盘，无需开放工作区写权限）；留空则关闭文档保存')}
            </div>
          </section>
          <section class="cfg-section">
            <h3 class="cfg-section-title">执行参数</h3>
            <div class="cfg-grid">
              ${field('总超时（ms）', 'cfgTimeout', `<input id="cfgTimeout" type="number" value="${esc(c.qoderTimeoutMs)}">`, '单次提问允许处理的总时长，超时后中止本次回答')}
              ${field('无进展超时（ms）', 'cfgIdle', `<input id="cfgIdle" type="number" value="${esc(c.qoderIdleTimeoutMs)}">`, '超过该时长没有任何输出进展则判定卡死并中止')}
            </div>
          </section>
          <section class="cfg-section">
            <h3 class="cfg-section-title">权限</h3>
            <div class="cfg-grid">
              ${field('读取工作区内容', 'cfgAllowDetail', `<input id="cfgAllowDetail" type="checkbox"${c.allowWorkspaceDetail !== false ? ' checked' : ''}>`, '允许回复详细文件内容；不勾选时仅回复抽象信息，不直接暴露文件原文、密钥等私密内容，机器人仍可读取工作区')}
              ${field('写入工作区内容', 'cfgAllowWrite', `<input id="cfgAllowWrite" type="checkbox"${c.allowWorkspaceWrite !== false ? ' checked' : ''}>`, '允许机器人修改工作区文件；关闭后移除 Edit/Write 工具并禁用 Bash')}
              ${field('强制限制本机了解范围在工作区及附加目录内', 'cfgRestrictWs', `<input id="cfgRestrictWs" type="checkbox"${c.restrictToWorkspace ? ' checked' : ''}>`, '禁止访问工作区及附加目录之外的本机内容；禁用 Bash 并降级权限模式')}
              ${field('仅回复工作区相关内容', 'cfgOnlyReplyWs', `<input id="cfgOnlyReplyWs" type="checkbox"${c.onlyReplyWorkspace ? ' checked' : ''}>`, '与工作区无关的问题统一拒绝，不回答原问题')}
            </div>
          </section>
          <div class="cfg-hint">保存后需重启机器人后生效；权限限制对群聊与单聊均生效。</div>
          <div class="cfg-actions">
            <button id="cfgSave" class="btn green">保存系统配置</button>
            <span id="cfgMsg" class="form-msg"></span>
          </div>
      </div>`;
    $('cfgSave').onclick = async () => {
      const body = {
        name: $('cfgName').value,
        secret: $('cfgSecret').value,
        qoderPat: $('cfgPat').value,
        qoderWorkdir: $('cfgWorkdir').value,
        qoderAddDirs: $('cfgAddDirs').value,
        qoderModel: $('cfgModel').value,
        allowedUsers: $('cfgAllowed').value,
        allowAllUsers: $('cfgAllowAll').checked,
        docOutputDir: $('cfgDocOutDir').value,
        qoderTimeoutMs: Number($('cfgTimeout').value) || undefined,
        qoderIdleTimeoutMs: Number($('cfgIdle').value) || undefined,
        allowWorkspaceDetail: $('cfgAllowDetail').checked,
        allowWorkspaceWrite: $('cfgAllowWrite').checked,
        restrictToWorkspace: $('cfgRestrictWs').checked,
        onlyReplyWorkspace: $('cfgOnlyReplyWs').checked,
      };
      const r = await api(`/api/robots/${encodeURIComponent(selectedId)}/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      $('cfgMsg').textContent = r.ok ? r.note || '已保存' : '失败：' + (r.error || '');
    };
  }

  async function loadRoleConfig() {
    if (!selectedId) return;
    const d = await api(`/api/robots/${encodeURIComponent(selectedId)}/config`);
    if (!d || !d.ok) {
      $('tab-role').innerHTML = `<div class="placeholder">${esc((d && d.error) || '加载失败')}</div>`;
      return;
    }
    const c = d.config;
    const tip = (text) => `<span class="cfg-tip" data-tip="${esc(text)}" tabindex="0">!</span>`;
    const field = (label, id, control, desc) =>
      `<div class="cfg-item"><label class="cfg-label" for="${id}">${label}</label><div class="cfg-control">${control}${desc ? tip(desc) : ''}</div></div>`;
    $('tab-role').innerHTML = `
      <div class="cfg-wrap">
        <section class="cfg-section">
          <h3 class="cfg-section-title">角色设定（管理员）</h3>
          <div class="cfg-hint">定义本机器人的身份、职责与回复风格（例如“你是业务中台项目前端智能助手…”）；每次回答都会作为系统提示注入，群聊与单聊均生效；仅可在本控制中心配置，普通用户对话中不可查看或修改；留空则不注入。保存后需重启机器人生效。</div>
          <div class="cfg-control cfg-role">
            <textarea id="cfgRolePrompt" rows="5" maxlength="4000" placeholder="留空则不注入角色设定">${esc(c.rolePrompt || '')}</textarea>
          </div>
        </section>
        <section class="cfg-section">
          <h3 class="cfg-section-title">记忆功能</h3>
          <div class="cfg-grid">
            ${field('多轮记忆', 'cfgMemoryEnabled', `<input id="cfgMemoryEnabled" type="checkbox"${c.memoryEnabled ? ' checked' : ''}>`, '开启后同一会话保持多轮上下文，达到轮次上限自动压缩上文继续；关闭后为单轮模式')}
            ${field('长期记忆点', 'cfgLongMemory', `<input id="cfgLongMemory" type="checkbox"${c.longTermMemoryEnabled ? ' checked' : ''}>`, '开启后保存长期偏好与约定：私聊使用个人记忆，群聊仅使用群共享记忆（不读取个人记忆）；保存并重启后生效；对话中可用 /memory、/remember、/forget 查看与修改')}
            ${field('记忆轮次上限', 'cfgMaxTurns', `<input id="cfgMaxTurns" type="number" min="1" max="50" value="${esc(c.maxTurns)}">`, '多轮记忆支持的最大轮次（1-50，默认 5）')}
            ${field('记忆有效期', 'cfgMemoryTTL', `<input id="cfgMemoryTTL" type="number" min="0" value="${esc(c.memoryTTLMinutes)}">`, '距离上一条消息超过该分钟数后自动清空上下文并开启新会话；0 表示永不过期，上限 43200')}
          </div>
        </section>
        <section class="cfg-section">
          <h3 class="cfg-section-title">长期记忆管理</h3>
          <div class="cfg-hint">长期记忆按作用域保存：私聊=个人记忆（user:&lt;userid&gt;），群聊=群共享记忆（group:&lt;chatid&gt;），群聊不读取个人记忆。对话指令：查看 /memory（或「查看记忆」）、添加 /remember 内容、删除 /forget 序号 或 /forget all。此处修改记忆无需重启，下次对话生效。</div>
          <div id="memWrap"><div class="placeholder">加载中…</div></div>
          <div class="cfg-actions" style="margin-top:10px">
            <button id="memAddUser" class="btn">＋ 添加用户记忆</button>
            <button id="memAddGroup" class="btn">＋ 添加群共享记忆</button>
            <button id="memSave" class="btn green">保存记忆</button>
            <span id="memMsg" class="form-msg"></span>
          </div>
        </section>
        <div class="cfg-hint">角色配置与记忆开关保存后需重启机器人生效；长期记忆条目的修改无需重启，下次对话生效。</div>
        <div class="cfg-actions">
          <button id="cfgRoleSave" class="btn green">保存角色配置</button>
          <span id="cfgRoleMsg" class="form-msg"></span>
        </div>
      </div>`;
    $('cfgRoleSave').onclick = async () => {
      const body = {
        rolePrompt: $('cfgRolePrompt').value,
        memoryEnabled: $('cfgMemoryEnabled').checked,
        longTermMemoryEnabled: $('cfgLongMemory').checked,
        maxTurns: Number($('cfgMaxTurns').value) || 5,
        memoryTTLMinutes: Math.max(0, Math.floor(Number($('cfgMemoryTTL').value) || 0)),
      };
      const r = await api(`/api/robots/${encodeURIComponent(selectedId)}/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      $('cfgRoleMsg').textContent = r.ok ? r.note || '已保存' : '失败：' + (r.error || '');
    };
    $('memAddUser').onclick = () =>
      addMemoryBucket('user', '输入用户 userid（不含 user: 前缀）');
    $('memAddGroup').onclick = () =>
      addMemoryBucket('group', '输入群 chatid（不含 group: 前缀）');
    $('memSave').onclick = async () => {
      const out = {};
      for (const [key, list] of Object.entries(memDraft || {})) {
        const items = (list || [])
          .map((it) => ({
            text: String((it && it.text) || '')
              .replace(/\s+/g, ' ')
              .trim(),
            createdAt: (it && it.createdAt) || undefined,
          }))
          .filter((it) => it.text);
        if (items.length) out[key] = items;
      }
      $('memMsg').textContent = '保存中…';
      const r = await api(`/api/robots/${encodeURIComponent(selectedId)}/memory`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ memory: out }),
      });
      $('memMsg').textContent =
        r && r.ok ? r.note || '已保存' : '失败：' + ((r && r.error) || '');
      if (r && r.ok) {
        memDraft = out;
        renderMemoryDraft();
      }
    };
    memDraft = null;
    loadRobotMemory();
  }

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      $('tab-conv').classList.toggle('hidden', activeTab !== 'conv');
      $('tab-log').classList.toggle('hidden', activeTab !== 'log');
      $('tab-cfg').classList.toggle('hidden', activeTab !== 'cfg');
      $('tab-role').classList.toggle('hidden', activeTab !== 'role');
      // 日志 Tab：主区改为不滚动，日志框占满剩余高度仅内部滚动
      $('main').classList.toggle('log-mode', activeTab === 'log');
      resetTabsCache();
      reloadActiveTab();
    };
  });

  async function act(action) {
    if (!selectedId || acting) return;
    const id = selectedId;
    acting = true;
    renderDetail();
    let res = null;
    try {
      res = await api(`/api/robots/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    } catch (e) {
      res = { ok: false, error: (e && e.message) || '网络错误' };
    }
    acting = false;
    if (res && res.ok === false) {
      const label = action === 'stop' ? '停止' : action === 'start' ? '启动' : '重启';
      window.alert(`${label}失败：${res.error || '未知错误'}`);
    }
    setTimeout(refresh, 600);
  }
  $('btnStart').onclick = () => act('start');
  $('btnStop').onclick = () => act('stop');
  $('btnRestart').onclick = () => act('restart');
  $('btnDelete').onclick = async () => {
    if (!selectedId || acting) return;
    const cur = robots.find((x) => x.id === selectedId);
    const name = cur ? cur.name : selectedId;
    if (
      !window.confirm(
        `确定删除机器人「${name}」？\n\n将先停止运行（若在运行），并删除该机器人的全部配置、对话记录与会话数据，删除后不可恢复。`
      )
    ) {
      return;
    }
    acting = true;
    renderDetail();
    try {
      const res = await api(`/api/robots/${encodeURIComponent(selectedId)}/delete`, {
        method: 'POST',
      });
      if (res && res.ok) {
        selectedId = null;
        resetTabsCache();
      } else {
        window.alert('删除失败：' + ((res && res.error) || '未知错误'));
      }
    } catch (e) {
      window.alert('删除失败：' + ((e && e.message) || '网络错误'));
    }
    acting = false;
    await refresh();
    reloadActiveTab();
  };

  // 添加机器人模态框
  $('btnAddRobot').onclick = () => {
    $('mMsg').textContent = '';
    $('modalAdd').classList.remove('hidden');
  };
  $('mCancel').onclick = () => $('modalAdd').classList.add('hidden');
  $('mOk').onclick = async () => {
    const body = {
      name: $('fName').value,
      id: $('fId').value,
      botId: $('fBotId').value,
      secret: $('fSecret').value,
      qoderWorkdir: $('fWorkdir').value,
      qoderAddDirs: $('fAddDirs').value,
      qoderModel: $('fModel').value,
      qoderPat: $('fPat').value,
      allowedUsers: $('fAllowed').value,
      allowAllUsers: $('fAllowAll').checked,
    };
    $('mMsg').textContent = '创建中…';
    const r = await api('/api/robots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (r.ok) {
      $('mMsg').textContent = '创建成功：' + r.id;
      $('modalAdd').classList.add('hidden');
      await refresh();
      selectedId = r.id;
      resetTabsCache();
      renderSidebar();
      renderDetail();
      reloadActiveTab();
    } else {
      $('mMsg').textContent = '失败：' + (r.error || '');
    }
  };

  // 使用指南：右上角版本号；右下角按钮在「使用指南 / 更新日志」两个视图间切换
  function setGuideView(view) {
    const showLog = view === 'log';
    $('guideMain').classList.toggle('hidden', showLog);
    $('guideLogView').classList.toggle('hidden', !showLog);
    $('guideTitle').textContent = showLog ? '更新日志' : '使用指南';
    $('guideToggle').textContent = showLog ? '使用指南' : '更新日志';
  }
  async function openGuide() {
    setGuideView('guide');
    $('modalGuide').classList.remove('hidden');
    const d = await api('/api/changelog');
    if (d && d.ok) {
      $('guideVersion').textContent = 'v' + (d.version || '-');
      $('guideChangelog').textContent = d.markdown || '（暂无更新日志）';
    } else {
      $('guideChangelog').textContent = '更新日志加载失败';
    }
  }
  $('btnGuide').onclick = openGuide;
  $('guideToggle').onclick = () =>
    setGuideView($('guideMain').classList.contains('hidden') ? 'guide' : 'log');
  $('gClose').onclick = () => $('modalGuide').classList.add('hidden');

  // 环境配置向导（Node / Qoder CLI / 机器人目录）
  function applyEnvToForm(status) {
    envStatus = status;
    const node = status.node || {};
    const qcli = status.qoderCli || {};
    $('sNode').value = node.path || '';
    $('sQoder').value = qcli.path || '';
    $('sRobotsDir').value = status.robotsDir || '';
    const setStatus = (el, ok, text) => {
      el.textContent = text;
      el.classList.toggle('ok', !!ok);
      el.classList.toggle('bad', !ok);
    };
    setStatus(
      $('sNodeStatus'),
      node.ok,
      node.ok ? `检测通过：${node.version}` : node.error || '未检测到可用 Node'
    );
    setStatus($('sQoderStatus'), qcli.ok, qcli.ok ? '检测通过' : qcli.error || '未找到 qoderclicn.js');
    $('sRobotsHint').textContent = status.dataDir ? `数据目录：${status.dataDir}` : '';
  }

  async function loadEnv() {
    try {
      const d = await api('/api/system/env');
      if (!d || !d.ok) return null;
      applyEnvToForm(d);
      return d;
    } catch {
      return null;
    }
  }

  function openSetup(forced) {
    setupForced = !!forced;
    $('sMsg').textContent = '';
    $('sClose').classList.toggle('hidden', setupForced);
    $('modalSetup').classList.remove('hidden');
  }

  async function saveEnv() {
    const body = {
      nodeExe: $('sNode').value.trim(),
      qoderCliPath: $('sQoder').value.trim(),
      robotsDir: $('sRobotsDir').value.trim(),
    };
    const r = await api('/api/system/env', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (r && r.ok) applyEnvToForm(r);
    return r;
  }

  async function initSetup() {
    const d = await loadEnv();
    if (d && d.needsSetup) openSetup(true);
  }

  $('btnSetup').onclick = async () => {
    await loadEnv();
    openSetup(false);
  };
  $('sClose').onclick = () => {
    if (setupForced) return;
    $('modalSetup').classList.add('hidden');
  };
  $('sRedetect').onclick = async () => {
    $('sMsg').textContent = '检测中…';
    const r = await saveEnv();
    $('sMsg').textContent = r && r.needsSetup ? '仍有项目未就绪，请检查路径后重试' : '检测通过';
  };
  $('sSave').onclick = async () => {
    $('sMsg').textContent = '保存中…';
    const r = await saveEnv();
    if (!r || !r.ok) {
      $('sMsg').textContent = '保存失败';
      return;
    }
    if (r.needsSetup) {
      $('sMsg').textContent = '仍未检测到可用的 Node 或 Qoder CLI，请修正路径后重试';
      return;
    }
    $('modalSetup').classList.add('hidden');
    setupForced = false;
    resetTabsCache();
    refresh();
  };

  // 桌面壳（Electron）：三模式切换入口（浏览器访问时不显示）
  const desktop = window.tianwangDesktop;
  if (desktop) {
    $('sideDesktop').classList.remove('hidden');
    $('btnFloatMode').onclick = () => desktop.setMode('float');
    if (desktop.onSelectRobot) {
      desktop.onSelectRobot((id) => {
        if (robots.find((r) => r.id === id)) {
          if (selectedId !== id) {
            selectedId = id;
            resetTabsCache();
            renderSidebar();
            renderDetail();
            reloadActiveTab();
          }
        } else {
          pendingSelectId = id;
          refresh();
        }
      });
    }
  }

  // 初始化时预取真实版本号（展示在「使用指南」右上角）
  async function loadVersion() {
    try {
      const d = await api('/api/changelog');
      if (d && d.ok && d.version) $('guideVersion').textContent = 'v' + d.version;
    } catch {}
  }

  refresh();
  initSetup();
  loadVersion();
  setInterval(() => {
    refresh();
    if (activeTab !== 'cfg' && activeTab !== 'role') refreshTab();
  }, 2000);
  // 机器人卡片「已运行」时长每秒本地刷新（服务端每 2 秒返回最新 startedAt 并由 renderSidebar 重建）
  setInterval(tickUptimes, 1000);
})();
