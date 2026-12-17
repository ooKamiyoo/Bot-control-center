// 天网 - 预加载脚本：向页面暴露桌面壳能力（模式切换 / 悬浮窗联动）
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('tianwangDesktop', {
  isDesktop: true,
  getMode: () => ipcRenderer.invoke('tw:get-mode'),
  setMode: (mode) => ipcRenderer.invoke('tw:set-mode', mode),
  openRobot: (id) => ipcRenderer.invoke('tw:open-robot', id),
  onModeChange: (cb) => subscribe('tw:mode', cb),
  onSelectRobot: (cb) => subscribe('tw:select-robot', cb),
  onHover: (cb) => subscribe('tw:hover', cb),
});
