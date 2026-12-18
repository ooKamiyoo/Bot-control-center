(() => {
  const desktop = window.tianwangDesktop;
  const $ = (id) => document.getElementById(id);
  const stateMeta = {
    online: ['在线空闲', 'green'],
    working: ['工作中', 'blue'],
    offline: ['已关闭', 'gray'],
    connecting: ['连接中', 'yellow'],
    error: ['异常', 'red'],
  };
  let robots = [];
  let listSig = '';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderList() {
    const sig = JSON.stringify(robots.map((r) => [r.id, r.name, r.state]));
    if (sig === listSig) return;
    listSig = sig;
    const ul = $('floatList');
    if (!robots.length) {
      ul.innerHTML = '<li class="f-empty">未发现机器人</li>';
      return;
    }
    ul.innerHTML = robots
      .map((r) => {
        const [label, color] = stateMeta[r.state] || [r.state, 'gray'];
        const name = esc(r.name);
        return `<li class="f-item" data-id="${esc(r.id)}" title="${name}">
          <span class="f-dot ${color}"></span><span class="f-name">${name}</span><span class="f-state">${esc(label)}</span>
        </li>`;
      })
      .join('');
  }

  async function refresh() {
    try {
      const resp = await fetch('/api/robots');
      const data = await resp.json();
      robots = data.robots || [];
      renderList();
    } catch {
      /* 服务暂不可用时保持上次内容 */
    }
  }

  $('floatList').onclick = (e) => {
    const li = e.target.closest('.f-item');
    if (li && desktop && desktop.openRobot) desktop.openRobot(li.dataset.id);
  };
  if (desktop) {
    $('fOpenMain').onclick = () => desktop.setMode('main');
  } else {
    document.querySelector('.f-actions').classList.add('hidden');
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });

  refresh();
  setInterval(refresh, 1000);
})();
