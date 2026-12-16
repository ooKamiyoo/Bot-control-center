// 天网 - 路径与环境解析（开发/打包双模式，无第三方依赖）
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const APP_ROOT = path.join(__dirname, '..');
// 打包模式由 electron/main.js 在 require server 之前注入用户数据目录（app.asar 只读）
const PACKAGED = !!process.env.TIANWANG_DATA_DIR;
const DATA_DIR = PACKAGED ? path.resolve(process.env.TIANWANG_DATA_DIR) : APP_ROOT;
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime-state.json');

const MIN_NODE = [20, 18, 1]; // Qoder CLI 要求 Node >= 20.18.1，推荐 22

function readSystemConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeSystemConfig(patch) {
  const cfg = readSystemConfig();
  for (const key of ['robotsDir', 'nodeExe', 'qoderCliPath', 'templateDir']) {
    if (patch[key] != null) {
      const v = String(patch[key]).trim();
      if (v) cfg[key] = v;
      else delete cfg[key];
    }
  }
  if (patch.robotOrder !== undefined) {
    const arr = Array.isArray(patch.robotOrder)
      ? patch.robotOrder.map((x) => String(x == null ? '' : x).trim()).filter(Boolean)
      : [];
    cfg.robotOrder = [...new Set(arr)];
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  return cfg;
}

function getRobotsDir() {
  const cfg = readSystemConfig();
  const dir =
    cfg.robotsDir ||
    process.env.TIANWANG_ROBOTS_DIR ||
    (PACKAGED ? path.join(DATA_DIR, 'robots') : path.resolve(APP_ROOT, '..', 'robots'));
  return path.resolve(dir);
}

function getTemplateDir() {
  const cfg = readSystemConfig();
  if (cfg.templateDir) return path.resolve(cfg.templateDir);
  if (process.env.TIANWANG_TEMPLATE_DIR) return path.resolve(process.env.TIANWANG_TEMPLATE_DIR);
  const robotsTpl = path.join(getRobotsDir(), '_template');
  if (fs.existsSync(path.join(robotsTpl, 'index.cjs'))) return robotsTpl;
  if (PACKAGED && process.resourcesPath) return path.join(process.resourcesPath, 'template');
  // 仓库自带的模板源（开发模式开箱可用；依赖需在 robot-template 内 npm install）
  const bundledTpl = path.join(APP_ROOT, 'robot-template');
  if (fs.existsSync(path.join(bundledTpl, 'index.cjs'))) return bundledTpl;
  return path.resolve(APP_ROOT, '..', 'robots', '_template');
}

// 打包时模板依赖目录被重命名为 deps（避开 electron-builder 对 node_modules 的过滤），使用时恢复为 node_modules
function fixTemplateDeps(dir) {
  const nm = path.join(dir, 'node_modules');
  const deps = path.join(dir, 'deps');
  if (!fs.existsSync(nm) && fs.existsSync(deps)) {
    fs.renameSync(deps, nm);
  }
}

function firstExisting(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function whereFirst(exe) {
  try {
    const out = execFileSync('where', [exe], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3000,
    });
    return (
      out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean) || null
    );
  } catch {
    return null;
  }
}

let npmRootCache = null;
function getNpmGlobalRoot() {
  if (npmRootCache !== null) return npmRootCache;
  try {
    npmRootCache = execFileSync('npm', ['root', '-g'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
      shell: true,
    }).trim();
  } catch {
    npmRootCache = '';
  }
  return npmRootCache;
}

function checkNodeVersion(exe) {
  if (!exe || !fs.existsSync(exe)) return { ok: false, version: null, error: '文件不存在' };
  try {
    const out = execFileSync(exe, ['-v'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
    const m = out.match(/^v?(\d+)\.(\d+)\.(\d+)/);
    if (!m) return { ok: false, version: out, error: '无法解析版本号' };
    const cur = [Number(m[1]), Number(m[2]), Number(m[3])];
    let cmp = 0;
    for (let i = 0; i < 3; i++) {
      if (cur[i] !== MIN_NODE[i]) {
        cmp = cur[i] - MIN_NODE[i];
        break;
      }
    }
    if (cmp >= 0) return { ok: true, version: out };
    return { ok: false, version: out, error: `版本过低（需要 20.18.1+，推荐 22）` };
  } catch (e) {
    return { ok: false, version: null, error: (e && e.message) || String(e) };
  }
}

function resolveNodeExe() {
  const cfg = readSystemConfig();
  const configured = cfg.nodeExe || process.env.TIANWANG_NODE_EXE || '';
  if (configured) {
    const r = checkNodeVersion(path.resolve(configured));
    return { path: path.resolve(configured), version: r.version, ok: r.ok, error: r.error || null };
  }
  const candidates = [];
  if (!process.versions.electron) candidates.push(process.execPath);
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  candidates.push(path.join(pf, 'nodejs', 'node.exe'));
  const fromPath = whereFirst('node');
  if (fromPath) candidates.push(fromPath);

  let firstFound = null;
  for (const c of candidates) {
    if (!c || !fs.existsSync(c)) continue;
    const r = checkNodeVersion(c);
    if (!firstFound) firstFound = { path: c, version: r.version, ok: r.ok, error: r.error || null };
    if (r.ok) return { path: c, version: r.version, ok: true, error: null };
  }
  return (
    firstFound || {
      path: '',
      version: null,
      ok: false,
      error: '未找到 Node（需要 20.18.1+，推荐 22）',
    }
  );
}

function resolveQoderCli() {
  const cfg = readSystemConfig();
  const configured = cfg.qoderCliPath || process.env.TIANWANG_QODER_CLI || '';
  if (configured) {
    const p = path.resolve(configured);
    const ok = fs.existsSync(p);
    return { path: p, ok, error: ok ? null : '文件不存在' };
  }
  const candidates = [];
  const root = getNpmGlobalRoot();
  if (root) {
    candidates.push(path.join(root, '@qodercn-ai', 'qoderclicn', 'bundle', 'qoderclicn.js'));
  }
  const shim = whereFirst('qoderclicn');
  if (shim) {
    candidates.push(
      path.join(path.dirname(shim), 'node_modules', '@qodercn-ai', 'qoderclicn', 'bundle', 'qoderclicn.js')
    );
  }
  const hit = firstExisting(candidates);
  if (hit) return { path: hit, ok: true, error: null };
  return { path: '', ok: false, error: '未找到 qoderclicn.js（请先 npm install -g @qodercn-ai/qoderclicn）' };
}

function getEnvStatus() {
  const node = resolveNodeExe();
  const qoderCli = resolveQoderCli();
  return {
    dataDir: DATA_DIR,
    packaged: PACKAGED,
    robotsDir: getRobotsDir(),
    templateDir: getTemplateDir(),
    node: {
      path: node.path || '',
      version: node.version || null,
      ok: !!node.ok,
      error: node.error || null,
    },
    qoderCli: {
      path: qoderCli.path || '',
      ok: !!qoderCli.ok,
      error: qoderCli.error || null,
    },
    needsSetup: !node.ok || !qoderCli.ok,
  };
}

function updateSystemEnv(body) {
  const patch = {};
  if (body && body.nodeExe != null) patch.nodeExe = body.nodeExe;
  if (body && body.qoderCliPath != null) patch.qoderCliPath = body.qoderCliPath;
  if (body && body.robotsDir != null) patch.robotsDir = body.robotsDir;
  writeSystemConfig(patch);
  return getEnvStatus();
}

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const robots = getRobotsDir();
  fs.mkdirSync(robots, { recursive: true });
  const tpl = getTemplateDir();
  const target = path.join(robots, '_template');
  if (tpl !== target && !fs.existsSync(target) && fs.existsSync(path.join(tpl, 'index.cjs'))) {
    fs.cpSync(tpl, target, { recursive: true });
  }
  if (fs.existsSync(target)) fixTemplateDeps(target);
}

module.exports = {
  APP_ROOT,
  DATA_DIR,
  PACKAGED,
  CONFIG_FILE,
  RUNTIME_FILE,
  readSystemConfig,
  writeSystemConfig,
  getRobotsDir,
  getTemplateDir,
  resolveNodeExe,
  resolveQoderCli,
  getEnvStatus,
  updateSystemEnv,
  ensureDirs,
};
