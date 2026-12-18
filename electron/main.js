// 天网 - Electron 壳（主界面 / 桌面悬浮监控 / 最小化后台 三模式 + 系统托盘 + 开机自启）
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

app.setName('天网');

// 打包模式：数据目录指向用户数据目录（app.asar 只读），必须在 require server 之前设置
if (app.isPackaged) {
  process.env.TIANWANG_DATA_DIR = app.getPath('userData');
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
  } catch {}
}

const PORT = 8765;
const BASE = `http://127.0.0.1:${PORT}`;
const ICON_PATH = path.join(__dirname, 'icon.png');
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const MODES = ['main', 'float', 'background'];
const FLOAT_ICON_SIZE = 48;
const FLOAT_PANEL_W = 190;
const FLOAT_PANEL_H = 140;
const FLOAT_PANEL_GAP = 8;

// 内嵌启动本地服务（端口被已有服务占用时自动复用）
try {
  require('../server.js');
} catch (e) {
  console.error('[electron] start embedded server failed:', e);
}

// 本地接口令牌：主进程通过 X-TW-Token 调 API；窗口用 ?token= 换取 HttpOnly Cookie
const { getApiToken } = require('../lib/paths');
const API_TOKEN = getApiToken();

let win = null;
let floatWin = null;
let tray = null;
let quitting = false;
let lastRobots = [];
let mode = 'main'; // main 主界面 | float 桌面悬浮监控 | background 最小化后台（托盘常驻）
let boundsTimer = null;

function api(pathname, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request(BASE + pathname, { method, timeout: 2000, headers: { 'X-TW-Token': API_TOKEN } }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}

// 探活：确认端口上运行的是本应用（而非其他占用 8765 的程序）
function pingServer() {
  return new Promise((resolve) => {
    const req = http.request(BASE + '/api/ping', { method: 'GET', timeout: 1500 }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(b));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
}
async function waitServerReady(timeoutMs = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const p = await pingServer();
    if (p && p.app === 'tianwang') return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

// 渲染层安全基线：禁止打开新窗口、禁止导航离开本地控制台
function hardenWindow(w) {
  if (!w || w.isDestroyed()) return;
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e, url) => {
    if (!String(url || '').startsWith(BASE)) e.preventDefault();
  });
}
// IPC 调用来源校验：仅接受本机控制台页面
function isTrustedSender(event) {
  try {
    const url = String((event && event.senderFrame && event.senderFrame.url) || '');
    return url.startsWith(BASE);
  } catch {
    return false;
  }
}

// ---------- 界面状态（悬浮窗位置尺寸持久化） ----------
const uiStatePath = () => path.join(app.getPath('userData'), 'ui-state.json');

function readUiState() {
  try {
    return JSON.parse(fs.readFileSync(uiStatePath(), 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveUiState(patch) {
  const next = { ...readUiState(), ...patch };
  try {
    fs.mkdirSync(path.dirname(uiStatePath()), { recursive: true });
    fs.writeFileSync(uiStatePath(), JSON.stringify(next, null, 2));
  } catch {}
}

let floatIconBounds = null; // 悬浮图标（48×48）屏幕位置
let panelWin = null; // 悬停列表面板窗口（独立窗口，不改变图标窗口尺寸，避免闪烁）
let panelReady = false;
let panelVisible = false;
let panelBounds = null;
let hoverTimer = null;
let suppressHover = false;

function defaultFloatBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  return {
    width: FLOAT_ICON_SIZE,
    height: FLOAT_ICON_SIZE,
    x: area.x + area.width - FLOAT_ICON_SIZE - 16,
    y: area.y + 12,
  };
}

function clampFloatBounds(b) {
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return (
      b.x + FLOAT_ICON_SIZE > a.x + 8 &&
      b.x < a.x + a.width - 8 &&
      b.y + FLOAT_ICON_SIZE > a.y + 8 &&
      b.y < a.y + a.height - 8
    );
  });
  return visible ? b : defaultFloatBounds();
}

function loadFloatBounds() {
  const def = defaultFloatBounds();
  const saved = readUiState().floatBoundsV3;
  if (!saved || typeof saved.x !== 'number' || typeof saved.y !== 'number') return def;
  return clampFloatBounds({
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: FLOAT_ICON_SIZE,
    height: FLOAT_ICON_SIZE,
  });
}

// 图标窗口位置变化时同步并持久化（防抖）
function onFloatMoved() {
  if (!floatWin || floatWin.isDestroyed() || !floatWin.isVisible()) return;
  const b = floatWin.getBounds();
  floatIconBounds = { x: b.x, y: b.y, width: FLOAT_ICON_SIZE, height: FLOAT_ICON_SIZE };
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (floatIconBounds) saveUiState({ floatBoundsV3: floatIconBounds });
  }, 300);
}

// 计算悬停面板的屏幕位置：优先图标左侧，空间不足依次切右/下/上并夹紧在工作区内
function computePanelBounds(icon, panelW, panelH) {
  const center = {
    x: Math.round(icon.x + icon.width / 2),
    y: Math.round(icon.y + icon.height / 2),
  };
  const wa = screen.getDisplayNearestPoint(center).workArea;
  const clampX = (x) => Math.min(Math.max(x, wa.x), Math.max(wa.x, wa.x + wa.width - panelW));
  const clampY = (y) => Math.min(Math.max(y, wa.y), Math.max(wa.y, wa.y + wa.height - panelH));
  let x;
  let y;
  if (icon.x - FLOAT_PANEL_GAP - panelW >= wa.x) {
    x = icon.x - FLOAT_PANEL_GAP - panelW;
    y = clampY(icon.y);
  } else if (icon.x + icon.width + FLOAT_PANEL_GAP + panelW <= wa.x + wa.width) {
    x = icon.x + icon.width + FLOAT_PANEL_GAP;
    y = clampY(icon.y);
  } else if (icon.y + icon.height + FLOAT_PANEL_GAP + panelH <= wa.y + wa.height) {
    x = clampX(icon.x + icon.width - panelW);
    y = icon.y + icon.height + FLOAT_PANEL_GAP;
  } else {
    x = clampX(icon.x + icon.width - panelW);
    y = Math.max(wa.y, icon.y - FLOAT_PANEL_GAP - panelH);
  }
  return { x: Math.round(x), y: Math.round(y), width: panelW, height: panelH };
}

function pointInRect(p, r) {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

function rectUnion(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function createPanelWindow() {
  if (panelWin && !panelWin.isDestroyed()) return;
  panelReady = false;
  panelWin = new BrowserWindow({
    width: FLOAT_PANEL_W,
    height: FLOAT_PANEL_H,
    title: '天网 · 悬浮列表',
    icon: ICON_PATH,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: PRELOAD_PATH,
    },
  });
  hardenWindow(panelWin);
  panelWin.loadURL(BASE + '/float-panel.html?token=' + encodeURIComponent(API_TOKEN));
  panelWin.once('ready-to-show', () => {
    panelReady = true;
    if (panelVisible && panelWin && !panelWin.isDestroyed()) panelWin.showInactive();
  });
  panelWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      hideFloatPanel();
    }
  });
}

function showFloatPanel() {
  if (panelVisible || !floatWin || floatWin.isDestroyed() || !floatWin.isVisible() || !floatIconBounds) {
    return;
  }
  if (!panelWin || panelWin.isDestroyed()) createPanelWindow();
  panelBounds = computePanelBounds(floatIconBounds, FLOAT_PANEL_W, FLOAT_PANEL_H);
  panelVisible = true;
  panelWin.setBounds(panelBounds);
  if (panelReady && !panelWin.isVisible()) panelWin.showInactive();
  // 面板尚未加载完成时，由 ready-to-show 事件显示
}

function hideFloatPanel() {
  const wasVisible =
    panelVisible || (panelWin && !panelWin.isDestroyed() && panelWin.isVisible());
  panelVisible = false;
  panelBounds = null;
  if (wasVisible && panelWin && !panelWin.isDestroyed() && panelWin.isVisible()) {
    panelWin.hide();
  }
}

function stopHoverWatch() {
  if (hoverTimer) {
    clearInterval(hoverTimer);
    hoverTimer = null;
  }
  hideFloatPanel();
  suppressHover = false;
}

function startHoverWatch() {
  if (hoverTimer) {
    clearInterval(hoverTimer);
    hoverTimer = null;
  }
  suppressHover = false;
  hideFloatPanel();
  hoverTimer = setInterval(() => {
    if (!floatWin || floatWin.isDestroyed() || !floatWin.isVisible() || !floatIconBounds) return;
    const p = screen.getCursorScreenPoint();
    const inIcon = pointInRect(p, floatIconBounds);
    if (!panelVisible) {
      if (inIcon && !suppressHover) showFloatPanel();
      else if (!inIcon) suppressHover = false;
    } else {
      const active = panelBounds ? rectUnion(floatIconBounds, panelBounds) : floatIconBounds;
      if (!pointInRect(p, active)) {
        hideFloatPanel();
        suppressHover = false;
      }
    }
  }, 80);
}

const stateLabel = {
  online: '在线空闲',
  working: '工作中',
  offline: '已关闭',
  connecting: '连接中',
  error: '异常',
};

function loginItemOptions(openAtLogin) {
  const args = app.isPackaged ? [] : [path.join(__dirname, 'main.js')];
  return { openAtLogin, path: process.execPath, args };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: '天网',
    icon: ICON_PATH,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: PRELOAD_PATH,
    },
  });
  hardenWindow(win);
  win.loadURL(BASE + '/?token=' + encodeURIComponent(API_TOKEN));
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      setMode('background');
    }
  });
}

function createFloatWindow() {
  const b = loadFloatBounds();
  floatIconBounds = b;
  floatWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    minWidth: FLOAT_ICON_SIZE,
    minHeight: FLOAT_ICON_SIZE,
    title: '天网 · 悬浮监控',
    icon: ICON_PATH,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: PRELOAD_PATH,
    },
  });
  hardenWindow(floatWin);
  floatWin.loadURL(BASE + '/float.html?token=' + encodeURIComponent(API_TOKEN));
  floatWin.once('ready-to-show', () => {
    if (mode === 'float' && floatWin && !floatWin.isDestroyed()) {
      floatWin.show();
      startHoverWatch();
    }
  });
  createPanelWindow();
  floatWin.on('move', () => {
    // 图标拖动期间收起面板并抑制悬停展开，拖动结束后需移出再移入才展开
    hideFloatPanel();
    suppressHover = true;
    onFloatMoved();
  });
  floatWin.on('moved', onFloatMoved);
  floatWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      setMode('background');
    }
  });
}

function broadcast(channel, payload) {
  for (const w of [win, floatWin]) {
    if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
  }
}

// 模式切换：main 主界面 / float 桌面悬浮监控 / background 最小化后台
function setMode(next) {
  if (!MODES.includes(next)) return mode;
  const prev = mode;
  mode = next;
  if (next === 'main') {
    if (!win || win.isDestroyed()) createWindow();
    stopHoverWatch();
    if (floatWin && !floatWin.isDestroyed()) floatWin.hide();
    win.show();
    win.focus();
  } else if (next === 'float') {
    if (!floatWin || floatWin.isDestroyed()) createFloatWindow();
    if (win && !win.isDestroyed()) win.hide();
    if (floatWin.isVisible()) {
      floatWin.show();
      floatWin.focus();
      startHoverWatch();
    } else if (!floatWin.webContents.isLoading()) {
      floatWin.show();
      startHoverWatch();
    }
    // 首次创建仍在加载时，由 ready-to-show 事件显示
  } else {
    stopHoverWatch();
    if (win && !win.isDestroyed()) win.hide();
    if (floatWin && !floatWin.isDestroyed()) floatWin.hide();
  }
  if (prev !== next) {
    broadcast('tw:mode', mode);
    if (tray) buildTrayMenu();
  }
  return mode;
}

function buildTrayMenu() {
  const items = lastRobots.map((r) => ({
    label: `${r.name} · ${stateLabel[r.state] || r.state}`,
    click: async () => {
      if (r.alive) await api(`/api/robots/${encodeURIComponent(r.id)}/stop`, 'POST');
      else await api(`/api/robots/${encodeURIComponent(r.id)}/start`, 'POST');
      setTimeout(refreshTray, 800);
    },
  }));
  const modeItem = (label, m) => ({
    label,
    type: 'radio',
    checked: mode === m,
    click: () => setMode(m),
  });
  const menu = Menu.buildFromTemplate([
    ...(items.length ? items : [{ label: '（未发现机器人）', enabled: false }]),
    { type: 'separator' },
    modeItem('主界面', 'main'),
    modeItem('桌面悬浮监控', 'float'),
    modeItem('最小化后台', 'background'),
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: app.getLoginItemSettings(loginItemOptions(true)).openAtLogin,
      click: (item) => app.setLoginItemSettings(loginItemOptions(item.checked)),
    },
    { type: 'separator' },
    { label: '退出（机器人继续运行）', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  const onlineCount = lastRobots.filter((r) => r.alive).length;
  tray.setToolTip(`天网 — ${onlineCount}/${lastRobots.length} 运行中`);
}

async function refreshTray() {
  const d = await api('/api/robots');
  if (d && d.robots) lastRobots = d.robots;
  if (tray) buildTrayMenu();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady()) setMode('main');
    else app.whenReady().then(() => setMode('main'));
  });

  // 渲染层（主界面 / 悬浮窗）通过 preload 调用
  ipcMain.handle('tw:get-mode', (event) => (isTrustedSender(event) ? mode : null));
  ipcMain.handle('tw:set-mode', (event, next) =>
    isTrustedSender(event) ? setMode(next) : mode
  );
  ipcMain.handle('tw:open-robot', (event, id) => {
    if (!isTrustedSender(event)) return false;
    setMode('main');
    if (id && win && !win.isDestroyed()) {
      const send = () => {
        if (win && !win.isDestroyed()) win.webContents.send('tw:select-robot', String(id));
      };
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
      else send();
    }
    return true;
  });

  app.whenReady().then(() => {
    setTimeout(async () => {
      const ready = await waitServerReady();
      if (!ready) {
        dialog.showErrorBox(
          '天网启动失败',
          `本地服务未能就绪：端口 ${PORT} 可能已被其他程序占用，或服务被安全软件拦截。请关闭占用 ${PORT} 端口的程序后重新启动天网。`
        );
        app.quit();
        return;
      }
      if (!win || win.isDestroyed()) createWindow();
      try {
        tray = new Tray(nativeImage.createFromPath(ICON_PATH));
        tray.on('double-click', () => setMode('main'));
        refreshTray();
        setInterval(refreshTray, 10000);
      } catch (e) {
        console.error('[electron] tray init failed:', e);
      }
      // 首次运行默认开启登录自启（之后可在托盘菜单开关，不再覆盖）
      const marker = path.join(app.getPath('userData'), '.login-inited');
      if (!fs.existsSync(marker)) {
        try {
          fs.mkdirSync(path.dirname(marker), { recursive: true });
          app.setLoginItemSettings(loginItemOptions(true));
          fs.writeFileSync(marker, '1');
        } catch (e) {
          console.error('[electron] set login item failed:', e);
        }
      }
    }, 600);
  });

  app.on('before-quit', () => {
    quitting = true;
    clearTimeout(boundsTimer);
    stopHoverWatch();
  });
  app.on('window-all-closed', () => {
    /* 常驻托盘，不退出 */
  });
}
