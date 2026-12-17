// 天网 - Electron 壳（主界面 / 桌面悬浮监控 / 最小化后台 三模式 + 系统托盘 + 开机自启）
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen } = require('electron');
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

// 内嵌启动本地服务（端口被已有服务占用时自动复用）
try {
  require('../server.js');
} catch (e) {
  console.error('[electron] start embedded server failed:', e);
}

let win = null;
let floatWin = null;
let tray = null;
let quitting = false;
let lastRobots = [];
let mode = 'main'; // main 主界面 | float 桌面悬浮监控 | background 最小化后台（托盘常驻）
let boundsTimer = null;

function api(pathname, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request(BASE + pathname, { method, timeout: 2000 }, (res) => {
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

function defaultFloatBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 220;
  const height = 220;
  return { width, height, x: area.x + area.width - width - 24, y: area.y + 72 };
}

function clampFloatBounds(b) {
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x + 80 > a.x && b.x < a.x + a.width - 40 && b.y + 40 > a.y && b.y < a.y + a.height - 40;
  });
  return visible ? b : defaultFloatBounds();
}

function loadFloatBounds() {
  const def = defaultFloatBounds();
  const saved = readUiState().floatBoundsV2;
  if (!saved || typeof saved.x !== 'number' || typeof saved.y !== 'number') return def;
  return clampFloatBounds({
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: Math.max(160, Math.round(saved.width) || def.width),
    height: Math.max(160, Math.round(saved.height) || def.height),
  });
}

function rememberFloatBounds() {
  if (!floatWin || floatWin.isDestroyed() || !floatWin.isVisible()) return;
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!floatWin || floatWin.isDestroyed()) return;
    saveUiState({ floatBoundsV2: floatWin.getBounds() });
  }, 300);
}

// 悬浮窗悬停检测：拖拽区域会吞掉页面鼠标事件，改由主进程轮询光标位置通知渲染层
let hoverTimer = null;
let lastHoverInside = false;

function stopHoverWatch() {
  if (hoverTimer) {
    clearInterval(hoverTimer);
    hoverTimer = null;
  }
  if (lastHoverInside && floatWin && !floatWin.isDestroyed() && !floatWin.webContents.isDestroyed()) {
    floatWin.webContents.send('tw:hover', false);
  }
  lastHoverInside = false;
}

function startHoverWatch() {
  stopHoverWatch();
  hoverTimer = setInterval(() => {
    if (!floatWin || floatWin.isDestroyed() || !floatWin.isVisible()) return;
    const b = floatWin.getBounds();
    const p = screen.getCursorScreenPoint();
    const inside = p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
    if (inside === lastHoverInside) return;
    lastHoverInside = inside;
    if (!floatWin.webContents.isDestroyed()) floatWin.webContents.send('tw:hover', inside);
  }, 110);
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
    webPreferences: { contextIsolation: true, preload: PRELOAD_PATH },
  });
  win.loadURL(BASE);
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      setMode('background');
    }
  });
}

function createFloatWindow() {
  const b = loadFloatBounds();
  floatWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    minWidth: 160,
    minHeight: 160,
    title: '天网 · 悬浮监控',
    icon: ICON_PATH,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: { contextIsolation: true, preload: PRELOAD_PATH },
  });
  floatWin.loadURL(BASE + '/float.html');
  floatWin.once('ready-to-show', () => {
    if (mode === 'float' && floatWin && !floatWin.isDestroyed()) {
      floatWin.show();
      startHoverWatch();
    }
  });
  floatWin.on('moved', rememberFloatBounds);
  floatWin.on('resized', rememberFloatBounds);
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
  ipcMain.handle('tw:get-mode', () => mode);
  ipcMain.handle('tw:set-mode', (_event, next) => setMode(next));
  ipcMain.handle('tw:open-robot', (_event, id) => {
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
    setTimeout(() => {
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
