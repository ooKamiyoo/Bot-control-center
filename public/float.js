(() => {
  const $ = (id) => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // ---------- 光圈几何（与 scripts/make-icon.ps1 一致的 7 叶片参数） ----------
  const CX = 128;
  const CY = 128;
  const BLADE_COUNT = 7;
  const DELTA = (Math.PI * 2) / BLADE_COUNT;
  const HALF = DELTA / 2;
  const COS_HALF = Math.cos(HALF);
  const R_OUT = 90;
  const ROT = -Math.PI / 2 + DELTA * 0.3;

  function polar(radius, angle) {
    return { x: CX + radius * Math.cos(angle), y: CY + radius * Math.sin(angle) };
  }
  function f(n) {
    return n.toFixed(2);
  }

  const tickGroup = $('ticks');
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI * 2) / 12 + Math.PI / 12;
    const p1 = polar(99, a);
    const p2 = polar(103, a);
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', f(p1.x));
    line.setAttribute('y1', f(p1.y));
    line.setAttribute('x2', f(p2.x));
    line.setAttribute('y2', f(p2.y));
    tickGroup.appendChild(line);
  }

  const defs = $('lens').querySelector('defs');
  const fillGroup = $('bladeFills');
  const shadowGroup = $('bladeShadows');
  const edgeGroup = $('bladeEdges');
  const bladePaths = [];
  const shadowLines = [];
  const edgeLines = [];

  for (let i = 0; i < BLADE_COUNT; i++) {
    const beta = ROT + i * DELTA;
    const pOuter = polar(R_OUT, beta + HALF);
    const pInner = polar(40, beta + HALF);
    const grad = document.createElementNS(SVG_NS, 'linearGradient');
    grad.setAttribute('id', 'bladeGrad' + i);
    grad.setAttribute('gradientUnits', 'userSpaceOnUse');
    grad.setAttribute('x1', f(pOuter.x));
    grad.setAttribute('y1', f(pOuter.y));
    grad.setAttribute('x2', f(pInner.x));
    grad.setAttribute('y2', f(pInner.y));
    const even = i % 2 === 0;
    const stops = [
      [0, even ? '#364c6a' : '#2d415c'],
      [1, even ? '#1b293e' : '#162235'],
    ];
    for (const [offset, color] of stops) {
      const stop = document.createElementNS(SVG_NS, 'stop');
      stop.setAttribute('offset', String(offset));
      stop.setAttribute('stop-color', color);
      grad.appendChild(stop);
    }
    defs.appendChild(grad);

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('fill', `url(#bladeGrad${i})`);
    fillGroup.appendChild(path);
    bladePaths.push(path);

    const shadow = document.createElementNS(SVG_NS, 'line');
    shadow.setAttribute('stroke', 'rgba(4,9,16,0.59)');
    shadow.setAttribute('stroke-width', '4.2');
    shadow.setAttribute('stroke-linecap', 'round');
    shadowGroup.appendChild(shadow);
    shadowLines.push(shadow);

    const edge = document.createElementNS(SVG_NS, 'line');
    edge.setAttribute('stroke', 'rgba(170,208,250,0.73)');
    edge.setAttribute('stroke-width', '2.4');
    edge.setAttribute('stroke-linecap', 'round');
    edgeGroup.appendChild(edge);
    edgeLines.push(edge);
  }

  const holeBase = $('holeBase');
  const ledBluePoly = $('ledBluePoly');
  const ledRedPoly = $('ledRedPoly');
  const holeRim = $('holeRim');

  function updateLens(r) {
    const rIn = Math.max(7, r);
    const rVertex = rIn / COS_HALF;
    const phi = Math.acos(Math.min(0.9999, rIn / R_OUT));

    for (let i = 0; i < BLADE_COUNT; i++) {
      const beta = ROT + i * DELTA;
      const vStart = polar(rVertex, beta - HALF);
      const rimStart = polar(R_OUT, beta + phi);
      const rimEnd = polar(R_OUT, beta + phi + DELTA);
      const vEnd = polar(rVertex, beta + HALF);

      bladePaths[i].setAttribute(
        'd',
        `M${f(vStart.x)} ${f(vStart.y)} L${f(rimStart.x)} ${f(rimStart.y)} ` +
          `A${R_OUT} ${R_OUT} 0 0 1 ${f(rimEnd.x)} ${f(rimEnd.y)} L${f(vEnd.x)} ${f(vEnd.y)} Z`
      );
      edgeLines[i].setAttribute('x1', f(vStart.x));
      edgeLines[i].setAttribute('y1', f(vStart.y));
      edgeLines[i].setAttribute('x2', f(rimStart.x));
      edgeLines[i].setAttribute('y2', f(rimStart.y));
      shadowLines[i].setAttribute('x1', f(vStart.x - 0.8));
      shadowLines[i].setAttribute('y1', f(vStart.y + 1.8));
      shadowLines[i].setAttribute('x2', f(rimStart.x - 0.8));
      shadowLines[i].setAttribute('y2', f(rimStart.y + 1.8));
    }

    let pts = '';
    for (let i = 0; i < BLADE_COUNT; i++) {
      const p = polar(rVertex, ROT + i * DELTA + HALF);
      pts += `${f(p.x)},${f(p.y)} `;
    }
    pts = pts.trim();
    holeBase.setAttribute('points', pts);
    ledBluePoly.setAttribute('points', pts);
    ledRedPoly.setAttribute('points', pts);
    holeRim.setAttribute('points', pts);
  }

  // ---------- 状态机：idle / normal / working / partial-error / all-error ----------
  const STATE_CFG = {
    idle: { base: 9.5, amp: 0, period: 4 },
    'all-error': { base: 9, amp: 0, period: 4 },
    'partial-error': { base: 28, amp: 1.5, period: 4.6 },
    normal: { base: 27, amp: 4.5, period: 4.2 },
    working: { base: 66, amp: 2.5, period: 3.4 },
  };
  const STATES = Object.keys(STATE_CFG);
  let stateName = 'idle';
  let curR = STATE_CFG.idle.base;
  const widget = $('widget');

  function setState(next) {
    if (!STATES.includes(next) || next === stateName) return;
    widget.classList.remove('state-' + stateName);
    stateName = next;
    widget.classList.add('state-' + stateName);
  }

  function deriveState(list) {
    if (!list.length) return 'idle';
    const active = list.filter((r) => r.state !== 'offline');
    if (!active.length) return 'idle';
    const errors = active.filter((r) => r.state === 'error').length;
    if (errors > 0) return errors === active.length ? 'all-error' : 'partial-error';
    if (list.some((r) => r.state === 'working')) return 'working';
    return 'normal';
  }

  let lastTs = performance.now();
  function frame(ts) {
    const dt = Math.min(0.1, (ts - lastTs) / 1000);
    lastTs = ts;
    const cfg = STATE_CFG[stateName] || STATE_CFG.idle;
    const target = cfg.base + cfg.amp * Math.sin((ts / 1000) * ((Math.PI * 2) / cfg.period));
    const k = 1 - Math.exp(-dt * 3.6);
    curR += (target - curR) * k;
    updateLens(curR);
    requestAnimationFrame(frame);
  }
  updateLens(curR);
  requestAnimationFrame(frame);

  async function refresh() {
    if (document.hidden) return;
    try {
      const resp = await fetch('/api/robots');
      const data = await resp.json();
      setState(deriveState(data.robots || []));
    } catch {
      /* 服务暂不可用时保持上次状态 */
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });

  refresh();
  setInterval(refresh, 1000);
})();
