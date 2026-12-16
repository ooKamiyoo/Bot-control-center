(() => {
  let robots = [];
  let selectedId = null;
  let activeTab = 'conv';
  let acting = false;
  let lastConvKey = '';
  let lastLogText = '';
  let envStatus = null;
  let setupForced = false;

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
    else refreshTab();
  }

  async function refresh() {
    try {
      const data = await api('/api/robots');
      robots = data.robots || [];
      $('apiStatus').textContent = '正常';
    } catch {
      $('apiStatus').textContent = '服务不可用';
    }
    if (!robots.find((r) => r.id === selectedId)) {
      selectedId = robots[0] ? robots[0].id : null;
      resetTabsCache();
      if (activeTab === 'cfg') loadConfig();
    }
    renderSidebar();
    renderDetail();
  }

  function renderSidebar() {
    const ul = $('robotList');
    ul.innerHTML =
      robots
        .map((r) => {
          const [label, color] = stateMeta[r.state] || [r.state, 'gray'];
          const act = r.id === selectedId ? ' active' : '';
          return `<li class="robot-item${act}" data-id="${esc(r.id)}">
        <div class="ri-top"><span class="dot ${color}"></span><span class="ri-name">${esc(r.name)}</span></div>
        <div class="ri-sub"><span class="ri-state">${esc(label)}</span><span>${esc(r.model)}</span></div>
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
    });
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

  // 对话记录 / 日志：内容没变不重建 DOM，日志保留滚动位置（在底部则跟随）
  async function refreshTab() {
    if (!selectedId) return;
    try {
      if (activeTab === 'conv') {
        const d = await api(`/api/robots/${encodeURIComponent(selectedId)}/conversations?limit=50`);
        const list = (d.conversations || []).slice().reverse();
        const key = JSON.stringify(list);
        if (key === lastConvKey) return;
        lastConvKey = key;
        $('tab-conv').innerHTML = list.length
          ? list
              .map((c) => {
                const turnLabel =
                  c.memory === false
                    ? '单轮'
                    : `第${c.turn == null ? '-' : c.turn}/${c.maxTurns || 5}轮`;
                const meta = c.ok
                  ? `${fmtTime(c.ts)} · ${turnLabel} · ${c.credits != null ? Number(c.credits).toFixed(4) + ' credits · ' : ''}${((c.durationMs || 0) / 1000).toFixed(1)}s`
                  : `${fmtTime(c.ts)} · 失败 · ${((c.durationMs || 0) / 1000).toFixed(1)}s`;
                return `<div class="conv">
                  <div class="conv-head"><span class="conv-meta">${esc(meta)}</span></div>
                  ${quoteBlock(c.quote)}
                  <div class="conv-q">${esc(c.question || '')}</div>
                  <div class="conv-a">${esc(c.ok ? c.answer || '' : c.error || '')}</div>
                </div>`;
              })
              .join('')
          : '<div class="placeholder">暂无对话记录</div>';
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
  async function loadConfig() {
    if (!selectedId) return;
    const d = await api(`/api/robots/${encodeURIComponent(selectedId)}/config`);
    if (!d || !d.ok) {
      $('tab-cfg').innerHTML = `<div class="placeholder">${esc((d && d.error) || '加载失败')}</div>`;
      return;
    }
    const c = d.config;
    const modelOpts = MODELS.map((m) => `<option${m === c.qoderModel ? ' selected' : ''}>${m}</option>`).join('');
    $('tab-cfg').innerHTML = `
      <div class="cfg-grid">
        <label>名称<input id="cfgName" value="${esc(c.name)}"></label>
        <label>Bot ID<input id="cfgBotId" value="${esc(c.botId)}" disabled></label>
        <label>Secret（留空不修改）<input id="cfgSecret" type="password" placeholder="${esc(c.secret)}"></label>
        <label>PAT（留空不修改）<input id="cfgPat" type="password" placeholder="${esc(c.qoderPat)}"></label>
        <label>工作区<input id="cfgWorkdir" value="${esc(c.qoderWorkdir)}"></label>
        <label>附加目录（分号分隔）<input id="cfgAddDirs" value="${esc((c.qoderAddDirs || []).join(';'))}"></label>
        <label>模型<select id="cfgModel">${modelOpts}</select></label>
        <label>白名单 userid（逗号分隔）<input id="cfgAllowed" value="${esc((c.allowedUsers || []).join(','))}"></label>
        <label>总超时 ms<input id="cfgTimeout" type="number" value="${esc(c.qoderTimeoutMs)}"></label>
        <label>无进展超时 ms<input id="cfgIdle" type="number" value="${esc(c.qoderIdleTimeoutMs)}"></label>
        <label>多轮记忆<input id="cfgMemoryEnabled" type="checkbox"${c.memoryEnabled ? ' checked' : ''}> 开启（达到轮次上限后自动压缩上文继续）</label>
        <label>记忆轮次上限（1-50）<input id="cfgMaxTurns" type="number" min="1" max="50" value="${esc(c.maxTurns)}"></label>
        <label>记忆有效期（分钟，0=永不过期）<input id="cfgMemoryTTL" type="number" min="0" value="${esc(c.memoryTTLMinutes)}"></label>
        <label>读取工作区内容<input id="cfgAllowDetail" type="checkbox"${c.allowWorkspaceDetail !== false ? ' checked' : ''}> 允许回复详细文件内容（不勾选时仅回复抽象信息，不直接暴露文件原文等私密内容；机器人仍可读取工作区）</label>
        <label>写入工作区内容<input id="cfgAllowWrite" type="checkbox"${c.allowWorkspaceWrite !== false ? ' checked' : ''}> 允许机器人修改工作区文件</label>
        <label>强制限制本机了解范围在工作区内<input id="cfgRestrictWs" type="checkbox"${c.restrictToWorkspace ? ' checked' : ''}> 禁止访问工作区外的本机内容</label>
        <label>仅回复工作区相关内容<input id="cfgOnlyReplyWs" type="checkbox"${c.onlyReplyWorkspace ? ' checked' : ''}> 与工作区无关的问题统一拒绝</label>
      </div>
      <div class="form-msg">工作区限制：保存后需重启机器人生效，限制对群聊与单聊均生效。</div>
      <div class="cfg-actions">
        <button id="cfgSave" class="btn green">保存</button>
        <span id="cfgMsg" class="form-msg"></span>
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
        qoderTimeoutMs: Number($('cfgTimeout').value) || undefined,
        qoderIdleTimeoutMs: Number($('cfgIdle').value) || undefined,
        memoryEnabled: $('cfgMemoryEnabled').checked,
        maxTurns: Number($('cfgMaxTurns').value) || 5,
        memoryTTLMinutes: Math.max(0, Math.floor(Number($('cfgMemoryTTL').value) || 0)),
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

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      activeTab = btn.dataset.tab;
      document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      $('tab-conv').classList.toggle('hidden', activeTab !== 'conv');
      $('tab-log').classList.toggle('hidden', activeTab !== 'log');
      $('tab-cfg').classList.toggle('hidden', activeTab !== 'cfg');
      resetTabsCache();
      reloadActiveTab();
    };
  });

  async function act(action) {
    if (!selectedId || acting) return;
    acting = true;
    renderDetail();
    try {
      await api(`/api/robots/${encodeURIComponent(selectedId)}/${action}`, { method: 'POST' });
    } catch {}
    acting = false;
    setTimeout(refresh, 600);
  }
  $('btnStart').onclick = () => act('start');
  $('btnStop').onclick = () => act('stop');
  $('btnRestart').onclick = () => act('restart');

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

  // 更新日志
  $('btnChangelog').onclick = async () => {
    $('changelogBody').textContent = '加载中…';
    $('modalChangelog').classList.remove('hidden');
    const d = await api('/api/changelog');
    if (d && d.ok) {
      $('changelogTitle').textContent = `更新日志 · ${d.name} v${d.version}`;
      $('changelogBody').textContent = d.markdown || '（暂无更新日志）';
      $('verText').textContent = 'v' + d.version;
    } else {
      $('changelogBody').textContent = '加载失败';
    }
  };
  $('clClose').onclick = () => $('modalChangelog').classList.add('hidden');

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

  refresh();
  initSetup();
  setInterval(() => {
    refresh();
    if (activeTab !== 'cfg') refreshTab();
  }, 2000);
  setInterval(() => {
    $('clock').textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  }, 1000);
})();
