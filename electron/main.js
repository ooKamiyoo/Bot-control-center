// 天网 - Electron 壳（窗口 + 系统托盘 + 开机自启 + 关窗到托盘）
const { app, BrowserWindow, Tray, Menu, nativeImage } = require('electron');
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

// 内嵌启动本地服务（端口被已有服务占用时自动复用）
try {
  require('../server.js');
} catch (e) {
  console.error('[electron] start embedded server failed:', e);
}

let win = null;
let tray = null;
let quitting = false;
let lastRobots = [];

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
    webPreferences: { contextIsolation: true },
  });
  win.loadURL(BASE);
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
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
  const menu = Menu.buildFromTemplate([
    ...(items.length ? items : [{ label: '（未发现机器人）', enabled: false }]),
    { type: 'separator' },
    { label: '打开天网', click: () => { if (win) { win.show(); win.focus(); } } },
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
    if (win) {
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    setTimeout(() => {
      createWindow();
      try {
        tray = new Tray(nativeImage.createFromPath(ICON_PATH));
        tray.on('double-click', () => {
          if (win) {
            win.show();
            win.focus();
          }
        });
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
  });
  app.on('window-all-closed', () => {
    /* 常驻托盘，不退出 */
  });
}
