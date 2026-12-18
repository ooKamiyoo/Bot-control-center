// 天网 - 企微机器人本地控制终端服务端（无第三方依赖）
// 用法：node server.js  → 浏览器打开 http://127.0.0.1:8765
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const {
  RUNTIME_FILE,
  getRobotsDir,
  getTemplateDir,
  resolveNodeExe,
  resolveQoderCli,
  getEnvStatus,
  updateSystemEnv,
  readSystemConfig,
  writeSystemConfig,
  ensureDirs,
  fixTemplateDeps,
  getApiToken,
} = require('./lib/paths');

const PORT = Number(process.env.CC_PORT) || 8765;
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CHANGELOG_FILE = path.join(__dirname, 'CHANGELOG.md');
const robotsDir = () => getRobotsDir();
const templateDir = () => getTemplateDir();

const ts = () => new Date().toISOString();

// ---------- 本地接口安全（防 CSRF / DNS 重绑定） ----------
// 所有 /api 请求必须携带令牌（X-TW-Token 头，或页面经 ?token= 换取的 HttpOnly Cookie）；
// 同时校验 Host / Origin 头，仅接受本机 127.0.0.1 / localhost 来源。
const API_TOKEN = getApiToken();
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const CSP_HTML =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function tokenEquals(a, b) {
  const sa = String(a == null ? '' : a);
  const sb = String(b == null ? '' : b);
  if (!sa || sa.length !== sb.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sa), Buffer.from(sb));
  } catch {
    return false;
  }
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  return out;
}
function hasApiAuth(req) {
  if (tokenEquals(req.headers['x-tw-token'], API_TOKEN)) return true;
  const cookies = parseCookies(req.headers.cookie);
  return tokenEquals(cookies.tw_token, API_TOKEN);
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// 枚举某机器人实例实际运行的 node 进程（Windows 按命令行匹配实例入口；其他平台/失败时回退 status.json）
function findRobotPids(id) {
  const entry = path.join(robotsDir(), id, 'index.cjs');
  if (process.platform === 'win32') {
    try {
      const psExe = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      );
      const script =
        '$entry = $env:TW_ROBOT_ENTRY; ' +
        'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | ' +
        'Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($entry, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ' +
        'ForEach-Object { $_.ProcessId }';
      const out = execFileSync(
        fs.existsSync(psExe) ? psExe : 'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        {
          env: { ...process.env, TW_ROBOT_ENTRY: entry },
          encoding: 'utf8',
          timeout: 6000,
          windowsHide: true,
        }
      );
      const pids = String(out)
        .split(/\r?\n/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      return pids;
    } catch {}
  }
  const st = readJson(path.join(robotsDir(), id, 'status.json')) || {};
  return st.pid && isAlive(st.pid) ? [st.pid] : [];
}
function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}
function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => {
      b += c;
      if (b.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(b ? JSON.parse(b) : {});
      } catch {
        resolve({});
      }
    });
  });
}

// ---------- 期望状态（守护用）：start/stop 更新，watchdog 参考 ----------
function loadRuntime() {
  return readJson(RUNTIME_FILE) || {};
}
function saveRuntime(rt) {
  try {
    fs.writeFileSync(RUNTIME_FILE, JSON.stringify(rt, null, 2));
  } catch {}
}
function setDesired(id, desired) {
  const rt = loadRuntime();
  rt[id] = { desired, updatedAt: ts() };
  saveRuntime(rt);
}
function getDesired(id) {
  const rt = loadRuntime();
  return (rt[id] && rt[id].desired) || 'stopped';
}

// ---------- 机器人 ----------
function robotIds() {
  const dir = robotsDir();
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter(
        (d) =>
          d.isDirectory() &&
          !d.name.startsWith('_') &&
          fs.existsSync(path.join(dir, d.name, 'config.json'))
      )
      .map((d) => d.name);
  } catch {
    return [];
  }
}

function normalizeMaxTurns(v) {
  return Math.min(50, Math.max(1, Math.floor(Number(v) || 5)));
}
function normalizeMemoryTTLMinutes(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(43200, n);
}

function describeRobot(id) {
  const dir = path.join(robotsDir(), id);
  const cfg = readJson(path.join(dir, 'config.json'));
  if (!cfg) return null;
  const st = readJson(path.join(dir, 'status.json')) || {};
  const usage = readJson(path.join(dir, 'usage.json')) || {};
  const alive = isAlive(st.pid);
  const hbAge = st.heartbeat ? Date.now() - Date.parse(st.heartbeat) : null;
  let state = 'offline';
  if (alive) {
    if (hbAge != null && hbAge > 90000) state = 'error';
    else if (!st.authenticated) state = 'connecting';
    else if (st.busy) state = 'working';
    else state = 'online';
  }
  return {
    id,
    name: cfg.name || st.name || id,
    model: cfg.qoderModel || st.model || 'Auto',
    state,
    alive,
    desired: getDesired(id),
    pid: alive ? st.pid : null,
    authenticated: !!st.authenticated,
    heartbeat: st.heartbeat || null,
    startedAt: alive ? st.startedAt || null : null,
    lastMessageAt: st.lastMessageAt || null,
    lastReplyAt: st.lastReplyAt || null,
    currentTask: alive ? st.currentTask || null : null,
    totalCredits: Number(usage.totalCredits) || 0,
    totalCalls: Number(usage.totalCalls) || 0,
    workspace: cfg.qoderWorkdir || null,
    memoryEnabled: cfg.memoryEnabled !== false,
    maxTurns: normalizeMaxTurns(cfg.maxTurns),
  };
}

function normalizeRobotOrder(v) {
  if (!Array.isArray(v)) return [];
  const seen = new Set();
  const out = [];
  for (const item of v) {
    const id = String(item == null ? '' : item).trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}
function getRobotOrder() {
  const cfg = readSystemConfig();
  return normalizeRobotOrder(cfg.robotOrder);
}
function saveRobotOrder(v) {
  const valid = new Set(robotIds());
  const order = normalizeRobotOrder(v).filter((id) => valid.has(id));
  writeSystemConfig({ robotOrder: order });
  return order;
}

function listRobots() {
  const list = robotIds()
    .map(describeRobot)
    .filter(Boolean);
  const order = getRobotOrder();
  if (!order.length) return list;
  const rank = new Map(order.map((id, i) => [id, i]));
  const max = Number.MAX_SAFE_INTEGER;
  return list.sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : max;
    const rb = rank.has(b.id) ? rank.get(b.id) : max;
    return ra - rb;
  });
}

function startRobot(id) {
  const dir = path.join(robotsDir(), id);
  if (!fs.existsSync(path.join(dir, 'index.cjs'))) {
    return { ok: false, error: '机器人目录缺少 index.cjs' };
  }
  const existing = findRobotPids(id);
  if (existing.length) {
    return {
      ok: false,
      error: '机器人已在运行（PID: ' + existing.join(', ') + '）',
      pids: existing,
    };
  }
  const node = resolveNodeExe();
  if (!node.ok) {
    return {
      ok: false,
      error: '未找到可用的 Node（需要 20.18.1+，推荐 22）：' + (node.error || ''),
    };
  }
  const entry = path.join(dir, 'index.cjs');
  const out = fs.openSync(path.join(dir, 'bootstrap.log'), 'a');
  const child = spawn(node.path, [entry], {
    cwd: dir,
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
  setDesired(id, 'running');
  return { ok: true, pid: child.pid };
}

function waitDead(pids, timeoutMs) {
  return new Promise((resolve) => {
    const list = Array.isArray(pids) ? pids.slice() : [pids];
    const t0 = Date.now();
    const iv = setInterval(() => {
      const alive = list.filter(isAlive);
      if (!alive.length) {
        clearInterval(iv);
        resolve(true);
      } else if (Date.now() - t0 > timeoutMs) {
        clearInterval(iv);
        resolve(false);
      }
    }, 100);
  });
}

async function stopRobot(id) {
  setDesired(id, 'stopped');
  const pids = findRobotPids(id);
  if (!pids.length) return { ok: false, error: '机器人未在运行' };
  for (const pid of pids) {
    try {
      process.kill(pid);
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }
  let dead = await waitDead(pids, 4000);
  if (!dead) {
    for (const pid of pids.filter(isAlive)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
    dead = await waitDead(pids, 1500);
  }
  const leftover = findRobotPids(id);
  if (leftover.length) {
    return {
      ok: false,
      error: '部分进程未能停止，PID: ' + leftover.join(', '),
      remaining: leftover,
    };
  }
  return { ok: true, pid: pids[0], pids };
}

async function restartRobot(id) {
  if (findRobotPids(id).length) {
    const r = await stopRobot(id);
    if (!r.ok) return { ok: false, error: '停止失败：' + (r.error || '') };
  }
  await new Promise((r) => setTimeout(r, 500));
  return startRobot(id);
}

async function deleteRobot(id) {
  const dir = path.join(robotsDir(), id);
  const cur = describeRobot(id);
  if (!cur) return { ok: false, error: '机器人不存在: ' + id };
  if (cur.alive || findRobotPids(id).length) {
    const r = await stopRobot(id);
    if (!r.ok && r.error !== '机器人未在运行') {
      return { ok: false, error: '停止失败：' + (r.error || '') };
    }
    await new Promise((rs) => setTimeout(rs, 300));
    if (findRobotPids(id).length) return { ok: false, error: '机器人仍在运行，请稍后重试' };
  }
  // 清理运行时期望状态与机器人列表排序残留
  try {
    const rt = loadRuntime();
    if (rt[id]) {
      delete rt[id];
      saveRuntime(rt);
    }
  } catch {}
  try {
    saveRobotOrder(getRobotOrder().filter((x) => x !== id));
  } catch {}
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    return { ok: false, error: '删除失败：' + ((e && e.message) || String(e)) };
  }
  if (fs.existsSync(dir)) return { ok: false, error: '删除未完成，实例目录可能仍被占用' };
  return { ok: true, id };
}

// ---------- 创建机器人 / 配置读写 ----------
function sanitizeId(v) {
  return String(v || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
function splitList(v) {
  if (v == null) return null;
  const arr = Array.isArray(v) ? v : String(v).split(/[,;\n]/);
  return arr.map((s) => String(s).trim()).filter(Boolean);
}

function createRobot(body) {
  const name = String(body.name || '').trim();
  const botId = String(body.botId || '').trim();
  const secret = String(body.secret || '').trim();
  if (!name || !botId || !secret) return { ok: false, error: 'name / botId / secret 必填' };
  const tpl = templateDir();
  if (!fs.existsSync(path.join(tpl, 'index.cjs'))) {
    return { ok: false, error: '缺少机器人模板目录: ' + tpl };
  }

  const rdir = robotsDir();
  let id = sanitizeId(body.id) || 'bot';
  if (fs.existsSync(path.join(rdir, id))) {
    if (body.id) return { ok: false, error: '目录已存在: ' + id };
    let i = 2;
    while (fs.existsSync(path.join(rdir, id + '-' + i))) i++;
    id = id + '-' + i;
  }
  fs.mkdirSync(rdir, { recursive: true });
  const dir = path.join(rdir, id);
  fs.cpSync(tpl, dir, { recursive: true });
  fixTemplateDeps(dir);

  const existing =
    robotIds()
      .map((rid) => readJson(path.join(rdir, rid, 'config.json')))
      .filter(Boolean)[0] || {};
  const sys = readSystemConfig();

  const bodyAllowedUsers = splitList(body.allowedUsers) || [];
  const config = {
    name,
    botId,
    secret,
    qoderPat: String(body.qoderPat || '').trim() || existing.qoderPat || '',
    allowedUsers: bodyAllowedUsers,
    // 白名单留空不再默认放行：需显式勾选「允许所有成员使用」才不限制（以企微平台使用权限为准）
    allowAllUsers: body.allowAllUsers === true,
    qoderWorkdir:
      String(body.qoderWorkdir || '').trim() || existing.qoderWorkdir || sys.defaultWorkdir || '',
    qoderAddDirs:
      splitList(body.qoderAddDirs) ||
      existing.qoderAddDirs ||
      (Array.isArray(sys.defaultAddDirs) ? sys.defaultAddDirs : []),
    qoderTools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
    qoderPermissionMode: 'accept_edits',
    qoderTimeoutMs: 300000,
    qoderIdleTimeoutMs: 60000,
    memoryEnabled: true,
    longTermMemoryEnabled: false,
    maxTurns: 5,
    memoryTTLMinutes: 0,
    docOutputDir: '',
    rolePrompt: '',
    // 安全默认：新建机器人默认只读 + 强制限制在工作区范围内，管理员可在配置页显式放开
    allowWorkspaceDetail: true,
    allowWorkspaceWrite: false,
    restrictToWorkspace: true,
    onlyReplyWorkspace: false,
  };
  const node = resolveNodeExe();
  if (node.ok && node.path) config.nodeExe = node.path;
  const qoderCli = resolveQoderCli();
  if (qoderCli.ok && qoderCli.path) config.qoderCliPath = qoderCli.path;
  const model = String(body.qoderModel || '').trim();
  if (model && model !== 'Auto') config.qoderModel = model;

  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2));
  return { ok: true, id };
}

function maskValue(v) {
  if (!v) return '';
  const s = String(v);
  if (s.length <= 8) return '****';
  return s.slice(0, 3) + '****' + s.slice(-3);
}

function getRobotConfig(id) {
  const cfg = readJson(path.join(robotsDir(), id, 'config.json'));
  if (!cfg) return { ok: false, error: 'config 不存在' };
  return {
    ok: true,
    config: {
      id,
      name: cfg.name || id,
      botId: cfg.botId || '',
      secret: maskValue(cfg.secret),
      qoderPat: maskValue(cfg.qoderPat),
      qoderWorkdir: cfg.qoderWorkdir || '',
      qoderAddDirs: cfg.qoderAddDirs || [],
      qoderModel: cfg.qoderModel || 'Auto',
      qoderTimeoutMs: cfg.qoderTimeoutMs || 300000,
      qoderIdleTimeoutMs: cfg.qoderIdleTimeoutMs || 60000,
      memoryEnabled: cfg.memoryEnabled !== false,
      longTermMemoryEnabled: cfg.longTermMemoryEnabled === true,
      maxTurns: normalizeMaxTurns(cfg.maxTurns),
      memoryTTLMinutes: normalizeMemoryTTLMinutes(cfg.memoryTTLMinutes),
      docOutputDir: cfg.docOutputDir || '',
      rolePrompt: cfg.rolePrompt || '',
      allowWorkspaceDetail:
        cfg.allowWorkspaceDetail != null
          ? cfg.allowWorkspaceDetail !== false
          : cfg.abstractWorkspaceContent !== true,
      allowWorkspaceWrite: cfg.allowWorkspaceWrite !== false,
      restrictToWorkspace: cfg.restrictToWorkspace === true,
      onlyReplyWorkspace: cfg.onlyReplyWorkspace === true,
      allowedUsers: cfg.allowedUsers || [],
      allowAllUsers: cfg.allowAllUsers === true,
      qoderTools: cfg.qoderTools || [],
      qoderPermissionMode: cfg.qoderPermissionMode || '',
    },
  };
}

function updateRobotConfig(id, body) {
  const file = path.join(robotsDir(), id, 'config.json');
  const cfg = readJson(file);
  if (!cfg) return { ok: false, error: 'config 不存在' };
  const str = (v) => String(v == null ? '' : v).trim();
  if (body.name != null && str(body.name)) cfg.name = str(body.name);
  if (body.qoderWorkdir != null && str(body.qoderWorkdir)) cfg.qoderWorkdir = str(body.qoderWorkdir);
  const addDirs = splitList(body.qoderAddDirs);
  if (addDirs) cfg.qoderAddDirs = addDirs;
  const allowed = splitList(body.allowedUsers);
  if (allowed) cfg.allowedUsers = allowed;
  if (body.allowAllUsers != null) cfg.allowAllUsers = !!body.allowAllUsers;
  if (body.qoderTimeoutMs != null && Number(body.qoderTimeoutMs) > 0) {
    cfg.qoderTimeoutMs = Number(body.qoderTimeoutMs);
  }
  if (body.qoderIdleTimeoutMs != null && Number(body.qoderIdleTimeoutMs) > 0) {
    cfg.qoderIdleTimeoutMs = Number(body.qoderIdleTimeoutMs);
  }
  if (body.memoryEnabled != null) cfg.memoryEnabled = !!body.memoryEnabled;
  if (body.longTermMemoryEnabled != null) {
    cfg.longTermMemoryEnabled = !!body.longTermMemoryEnabled;
  }
  if (body.maxTurns != null) cfg.maxTurns = normalizeMaxTurns(body.maxTurns);
  if (body.memoryTTLMinutes != null) {
    cfg.memoryTTLMinutes = normalizeMemoryTTLMinutes(body.memoryTTLMinutes);
  }
  if (body.docOutputDir != null) cfg.docOutputDir = str(body.docOutputDir);
  if (body.rolePrompt != null) cfg.rolePrompt = str(body.rolePrompt).slice(0, 4000);
  if (body.allowWorkspaceDetail != null) {
    cfg.allowWorkspaceDetail = !!body.allowWorkspaceDetail;
    delete cfg.abstractWorkspaceContent;
  } else if (body.abstractWorkspaceContent != null) {
    // 兼容旧字段：abstractWorkspaceContent=true 等价于 allowWorkspaceDetail=false
    cfg.allowWorkspaceDetail = !body.abstractWorkspaceContent;
    delete cfg.abstractWorkspaceContent;
  }
  if (body.allowWorkspaceWrite != null) cfg.allowWorkspaceWrite = !!body.allowWorkspaceWrite;
  if (body.restrictToWorkspace != null) cfg.restrictToWorkspace = !!body.restrictToWorkspace;
  if (body.onlyReplyWorkspace != null) cfg.onlyReplyWorkspace = !!body.onlyReplyWorkspace;
  if (body.qoderModel != null) {
    const m = str(body.qoderModel);
    if (!m || m === 'Auto') delete cfg.qoderModel;
    else cfg.qoderModel = m;
  }
  if (body.secret != null) {
    const s = str(body.secret);
    if (s && !s.includes('****')) cfg.secret = s;
  }
  if (body.qoderPat != null) {
    const s = str(body.qoderPat);
    if (s && !s.includes('****')) cfg.qoderPat = s;
  }
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  return { ok: true, note: '已保存，重启机器人后生效' };
}

// ---------- 长期记忆点（memory.json：私聊 user:<userid> / 群聊 group:<chatid>） ----------
const MEMORY_FILE_NAME = 'memory.json';
const LONG_MEMORY_MAX_CHARS = 120;
const LONG_MEMORY_MAX_ITEMS = { user: 30, group: 50 };

function getRobotMemory(id) {
  const data = readJson(path.join(robotsDir(), id, MEMORY_FILE_NAME));
  const memory = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [key, list] of Object.entries(data)) {
      if (!/^(user|group):/.test(key) || !Array.isArray(list)) continue;
      memory[key] = list
        .filter((it) => it && typeof it.text === 'string' && it.text.trim())
        .map((it) => ({ text: it.text.trim(), createdAt: it.createdAt || null }));
    }
  }
  return { ok: true, memory };
}

function updateRobotMemory(id, body) {
  const raw = body && body.memory;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'memory 格式错误' };
  }
  const memory = {};
  for (const [key, list] of Object.entries(raw)) {
    if (!/^(user|group):/.test(key) || !Array.isArray(list)) continue;
    const scope = key.startsWith('group:') ? 'group' : 'user';
    const limit = LONG_MEMORY_MAX_ITEMS[scope];
    const items = list
      .map((it) => {
        const text = String((it && it.text) || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, LONG_MEMORY_MAX_CHARS);
        if (!text) return null;
        const createdAt =
          it && it.createdAt && Number.isFinite(Date.parse(it.createdAt))
            ? new Date(it.createdAt).toISOString()
            : new Date().toISOString();
        return { text, createdAt };
      })
      .filter(Boolean)
      .slice(-limit);
    if (items.length) memory[key] = items;
  }
  try {
    fs.writeFileSync(
      path.join(robotsDir(), id, MEMORY_FILE_NAME),
      JSON.stringify(memory, null, 2)
    );
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
  return { ok: true, note: '记忆已保存，下次对话生效' };
}

// ---------- 对话来源（按 user:<userid> / group:<chatid> 区分对话用户）汇总与备注 ----------
const CONTACTS_FILE_NAME = 'contacts.json';

function readConversationRecords(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readRobotContacts(id) {
  const data = readJson(path.join(robotsDir(), id, CONTACTS_FILE_NAME));
  const out = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data)) {
      if (!/^(user|group):/.test(k) || typeof v !== 'string') continue;
      const name = v.trim().slice(0, 40);
      if (name) out[k] = name;
    }
  }
  return out;
}

function updateRobotContact(id, body) {
  const key = String((body && body.key) || '').trim();
  if (!/^(user|group):[A-Za-z0-9\-_@.]{1,128}$/.test(key)) {
    return { ok: false, error: '无效的对话来源标识' };
  }
  const name = String((body && body.name) || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const contacts = readRobotContacts(id);
  if (name) contacts[key] = name;
  else delete contacts[key];
  if (Object.keys(contacts).length > 500) return { ok: false, error: '备注数量超过上限' };
  try {
    fs.writeFileSync(
      path.join(robotsDir(), id, CONTACTS_FILE_NAME),
      JSON.stringify(contacts, null, 2)
    );
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
  return { ok: true, contacts };
}

// 汇总对话来源：条数 / 最近时间 / 名称（优先备注 contacts.json，其次记录里携带的 userName）
function summarizeConversationUsers(records, contacts) {
  const map = new Map();
  for (const r of records) {
    const key = typeof r.userKey === 'string' ? r.userKey : '';
    if (!/^(user|group):/.test(key)) continue;
    let item = map.get(key);
    if (!item) {
      item = {
        key,
        scope: key.startsWith('group:') ? 'group' : 'user',
        count: 0,
        lastAt: null,
        name: '',
      };
      map.set(key, item);
    }
    item.count += 1;
    if (typeof r.ts === 'string' && (!item.lastAt || r.ts > item.lastAt)) item.lastAt = r.ts;
    const nm = typeof r.userName === 'string' ? r.userName.trim() : '';
    if (nm) item.name = nm;
  }
  for (const item of map.values()) {
    const alias = contacts[item.key];
    if (alias) item.name = alias;
  }
  return [...map.values()].sort(
    (a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')) || b.count - a.count
  );
}

// ---------- 守护（watchdog） ----------
const watchdogLog = [];
function wlog(msg) {
  const line = [ts(), '[watchdog]', msg].join(' ');
  console.log(line);
  watchdogLog.push(line);
  if (watchdogLog.length > 200) watchdogLog.shift();
}
let serverReady = false;

function runWatchdog() {
  if (!serverReady) return;
  try {
    const rt = loadRuntime();
    for (const id of robotIds()) {
      const desired = rt[id] && rt[id].desired;
      if (desired !== 'running') continue;
      const cur = describeRobot(id);
      if (cur && cur.alive) continue;
      wlog(`auto-start ${id} (desired=running, not alive)`);
      const r = startRobot(id);
      if (!r || !r.ok) wlog(`auto-start ${id} skipped: ${(r && r.error) || 'unknown'}`);
    }
  } catch (e) {
    wlog('error ' + ((e && e.message) || e));
  }
}
setInterval(runWatchdog, 10000);
setTimeout(runWatchdog, 800);

// ---------- HTTP ----------
function tailLines(file, n) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-n);
  } catch {
    return [];
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

function sendJson(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://' + HOST);
    const p = u.pathname;

    // Host / Origin 校验：拒绝非本机来源（含 DNS 重绑定域名）
    const host = String(req.headers.host || '').toLowerCase();
    if (!ALLOWED_HOSTS.has(host)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden host' });
    }
    const origin = String(req.headers.origin || '').toLowerCase();
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden origin' });
    }
    // 页面首次携带 ?token= 打开：下发 HttpOnly + SameSite=Strict Cookie 并重定向去掉地址栏令牌
    if (req.method === 'GET' && !p.startsWith('/api/')) {
      const qt = u.searchParams.get('token');
      if (qt && tokenEquals(qt, API_TOKEN)) {
        res.writeHead(302, {
          'Set-Cookie': `tw_token=${API_TOKEN}; HttpOnly; SameSite=Strict; Path=/`,
          Location: p || '/',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end();
      }
    }
    // 免鉴权探活（仅返回应用标识，供 Electron 启动时确认端口上运行的是本服务）
    if (p === '/api/ping' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, app: 'tianwang' });
    }
    if (p.startsWith('/api/') && !hasApiAuth(req)) {
      return sendJson(res, 401, { ok: false, error: 'unauthorized' });
    }
    // 带请求体的写接口必须为 application/json（跨站简单表单无法伪造）
    if (p.startsWith('/api/') && (req.method === 'POST' || req.method === 'PUT')) {
      const hasBody =
        Number(req.headers['content-length'] || 0) > 0 || !!req.headers['transfer-encoding'];
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      if (hasBody && !ct.includes('application/json')) {
        return sendJson(res, 415, { ok: false, error: 'Content-Type 必须为 application/json' });
      }
    }

    if (p === '/api/system/env') {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, ...getEnvStatus() });
      if (req.method === 'PUT') {
        const body = await readBody(req);
        const status = updateSystemEnv(body);
        ensureDirs();
        return sendJson(res, 200, { ok: true, ...status });
      }
    }

    if (p === '/api/robots') {
      if (req.method === 'GET') {
        return sendJson(res, 200, { ok: true, robots: listRobots(), now: ts() });
      }
      if (req.method === 'POST') {
        const body = await readBody(req);
        return sendJson(res, 200, createRobot(body));
      }
    }

    if (p === '/api/robots/order') {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, order: getRobotOrder() });
      if (req.method === 'PUT') {
        const body = await readBody(req);
        return sendJson(res, 200, { ok: true, order: saveRobotOrder(body.order) });
      }
    }

    if (p === '/api/changelog' && req.method === 'GET') {
      const pkg = readJson(path.join(__dirname, 'package.json')) || {};
      let markdown = '';
      try {
        markdown = fs.readFileSync(CHANGELOG_FILE, 'utf8');
      } catch {}
      return sendJson(res, 200, {
        ok: true,
        name: '天网',
        version: pkg.version || '1.0.0',
        markdown,
      });
    }

    if (p === '/api/watchdog' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, log: watchdogLog });
    }

    const m = p.match(
      /^\/api\/robots\/([^/]+)\/(start|stop|restart|delete|conversations|log|config|memory|contacts)$/
    );
    if (m) {
      const id = decodeURIComponent(m[1]);
      const action = m[2];
      if (!robotIds().includes(id)) return sendJson(res, 404, { ok: false, error: '未知机器人: ' + id });
      if (action === 'start' && req.method === 'POST') return sendJson(res, 200, startRobot(id));
      if (action === 'stop' && req.method === 'POST') return sendJson(res, 200, await stopRobot(id));
      if (action === 'restart' && req.method === 'POST') return sendJson(res, 200, await restartRobot(id));
      if (action === 'delete' && req.method === 'POST') return sendJson(res, 200, await deleteRobot(id));
      if (action === 'config') {
        if (req.method === 'GET') return sendJson(res, 200, getRobotConfig(id));
        if (req.method === 'PUT') {
          const body = await readBody(req);
          return sendJson(res, 200, updateRobotConfig(id, body));
        }
      }
      if (action === 'memory') {
        if (req.method === 'GET') return sendJson(res, 200, getRobotMemory(id));
        if (req.method === 'PUT') {
          const body = await readBody(req);
          return sendJson(res, 200, updateRobotMemory(id, body));
        }
      }
      if (action === 'contacts') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { ok: true, contacts: readRobotContacts(id) });
        }
        if (req.method === 'PUT') {
          const body = await readBody(req);
          return sendJson(res, 200, updateRobotContact(id, body));
        }
      }
      if (action === 'conversations' && req.method === 'GET') {
        const limit = Math.max(
          1,
          Math.min(200, Math.floor(Number(u.searchParams.get('limit'))) || 50)
        );
        const filterKey = String(u.searchParams.get('userKey') || '').trim();
        const since = String(u.searchParams.get('since') || '').trim();
        const before = String(u.searchParams.get('before') || '').trim();
        const records = readConversationRecords(path.join(robotsDir(), id, 'conversations.jsonl'));
        const contacts = readRobotContacts(id);
        const users = summarizeConversationUsers(records, contacts);
        const scoped = filterKey ? records.filter((c) => c.userKey === filterKey) : records;
        let list = scoped;
        if (before) list = list.filter((c) => typeof c.ts === 'string' && c.ts < before);
        if (since) list = list.filter((c) => typeof c.ts === 'string' && c.ts >= since);
        const page = list.slice(-limit);
        const oldestTs = page.length && typeof page[0].ts === 'string' ? page[0].ts : '';
        // 是否还有更早的历史记录（不受 since 限制，供前端“加载更早的记录”懒加载）
        const hasMore = oldestTs
          ? scoped.some((c) => typeof c.ts === 'string' && c.ts < oldestTs)
          : before
            ? scoped.some((c) => typeof c.ts === 'string' && c.ts < before)
            : scoped.length > 0;
        return sendJson(res, 200, { ok: true, conversations: page, users, hasMore });
      }
      if (action === 'log' && req.method === 'GET') {
        const lines = Math.max(
          1,
          Math.min(500, Math.floor(Number(u.searchParams.get('lines'))) || 200)
        );
        return sendJson(res, 200, {
          ok: true,
          lines: tailLines(path.join(robotsDir(), id, 'bridge.log'), lines),
        });
      }
      return sendJson(res, 400, { ok: false, error: 'bad request' });
    }

    if (p.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'not found' });

    // 静态资源（解码后按相对路径校验，防目录穿越）
    let rel;
    try {
      rel = decodeURIComponent(p === '/' ? 'index.html' : p.replace(/^\/+/, ''));
    } catch {
      return sendJson(res, 400, { ok: false, error: 'bad path' });
    }
    const fp = path.resolve(PUBLIC_DIR, rel);
    const off = path.relative(PUBLIC_DIR, fp);
    if (!off || off.startsWith('..') || path.isAbsolute(off)) {
      return sendJson(res, 403, { ok: false, error: 'forbidden' });
    }
    fs.readFile(fp, (err, data) => {
      if (err) {
        res.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end('not found');
        return;
      }
      const ext = path.extname(fp);
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] = CSP_HTML;
        headers['X-Frame-Options'] = 'DENY';
      }
      res.writeHead(200, headers);
      res.end(data);
    });
  } catch (e) {
    sendJson(res, 500, { ok: false, error: (e && e.message) || String(e) });
  }
});

server.on('listening', () => {
  serverReady = true;
});

server.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    console.log(`[control-center] port ${PORT} already in use, reuse existing server`);
  } else {
    throw e;
  }
});

try {
  ensureDirs();
} catch (e) {
  console.error('[control-center] ensure dirs failed:', e);
}

server.listen(PORT, HOST, () => {
  console.log(`[control-center] http://${HOST}:${PORT}  (robots dir: ${robotsDir()})`);
  console.log(
    `[control-center] 浏览器首次访问请使用带令牌地址：http://${HOST}:${PORT}/?token=${API_TOKEN}`
  );
});
