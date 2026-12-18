// 天网 - 路径与环境解析（开发/打包双模式，无第三方依赖）
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const APP_ROOT = path.join(__dirname, '..');
// 打包模式由 electron/main.js 在 require server 之前注入用户数据目录（app.asar 只读）
const PACKAGED = !!process.env.TIANWANG_DATA_DIR;
const DATA_DIR = PACKAGED ? path.resolve(process.env.TIANWANG_DATA_DIR) : APP_ROOT;
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const RUNTIME_FILE = path.join(DATA_DIR, 'runtime-state.json');
const API_TOKEN_FILE = path.join(DATA_DIR, '.api-token');

// ---------- 本地控制接口令牌（防 CSRF / DNS 重绑定：仅持有令牌的页面/进程可调用 API） ----------
let apiTokenCache = null;
function getApiToken() {
  if (apiTokenCache) return apiTokenCache;
  try {
    const saved = fs.readFileSync(API_TOKEN_FILE, 'utf8').trim();
    if (/^[a-f0-9]{32,}$/i.test(saved)) {
      apiTokenCache = saved;
      return saved;
    }
  } catch {}
  const token = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(API_TOKEN_FILE, token, { encoding: 'utf8', mode: 0o600 });
  } catch {}
  apiTokenCache = token;
  return token;
}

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

// NVM 目录：优先环境变量 NVM_HOME（nvm-windows），其次 NVM_SYMLINK 同级 nvm、%APPDATA%\nvm
function getNvmHome() {
  const candidates = [
    process.env.NVM_HOME,
    process.env.NVM_SYMLINK
      ? path.join(path.dirname(path.resolve(process.env.NVM_SYMLINK)), 'nvm')
      : '',
    process.env.APPDATA ? path.join(process.env.APPDATA, 'nvm') : '',
  ];
  return candidates.find((dir) => dir && fs.existsSync(dir)) || '';
}

// 扫描 NVM 已安装版本目录下的 node.exe，按版本号从高到低返回（避免硬编码具体版本路径）
function listNvmNodeExes() {
  const home = getNvmHome();
  if (!home) return [];
  try {
    return fs
      .readdirSync(home, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^v?\d+\.\d+\.\d+$/.test(d.name))
      .map((d) => ({
        parts: d.name.replace(/^v/, '').split('.').map(Number),
        exe: path.join(home, d.name, 'node.exe'),
      }))
      .filter((x) => fs.existsSync(x.exe))
      .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2])
      .map((x) => x.exe);
  } catch {
    return [];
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
  let configuredResult = null;
  if (configured) {
    const p = path.resolve(configured);
    const r = checkNodeVersion(p);
    if (r.ok) return { path: p, version: r.version, ok: true, error: null };
    // 配置路径失效（NVM 切换/删除版本后旧路径不存在或版本过低）时不直接失败，继续自动探测
    configuredResult = { path: p, version: r.version, ok: false, error: r.error || null };
  }
  const candidates = [];
  if (!process.versions.electron) candidates.push(process.execPath);
  candidates.push(...listNvmNodeExes());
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
    configuredResult ||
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
  let configuredResult = null;
  if (configured) {
    const p = path.resolve(configured);
    if (fs.existsSync(p)) return { path: p, ok: true, error: null };
    // 配置路径失效时不直接失败，继续自动探测
    configuredResult = { path: p, ok: false, error: '文件不存在' };
  }
  const candidates = [];
  const root = getNpmGlobalRoot();
  if (root) {
    candidates.push(path.join(root, '@qodercn-ai', 'qoderclicn', 'bundle', 'qoderclicn.js'));
  }
  const nvmHome = getNvmHome();
  if (nvmHome) {
    candidates.push(
      path.join(
        nvmHome,
        'node_global',
        'node_modules',
        '@qodercn-ai',
        'qoderclicn',
        'bundle',
        'qoderclicn.js'
      )
    );
  }
  const shim = whereFirst('qoderclicn');
  if (shim) {
    candidates.push(
      path.join(path.dirname(shim), 'node_modules', '@qodercn-ai', 'qoderclicn', 'bundle', 'qoderclicn.js')
    );
  }
  const hit = firstExisting(candidates);
  if (hit) return { path: hit, ok: true, error: null };
  return (
    configuredResult || {
      path: '',
      ok: false,
      error: '未找到 qoderclicn.js（请先 npm install -g @qodercn-ai/qoderclicn）',
    }
  );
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

// 比较两个模板目录的核心文件是否一致（index.cjs / qoder.cjs / package.json）
function templateDiffers(a, b) {
  for (const f of ['index.cjs', 'qoder.cjs', 'package.json']) {
    try {
      if (
        fs.readFileSync(path.join(a, f), 'utf8') !== fs.readFileSync(path.join(b, f), 'utf8')
      ) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const robots = getRobotsDir();
  fs.mkdirSync(robots, { recursive: true });
  const target = path.join(robots, '_template');
  const cfg = readSystemConfig();
  const customTpl = cfg.templateDir || process.env.TIANWANG_TEMPLATE_DIR || '';
  const bundled =
    PACKAGED && process.resourcesPath ? path.join(process.resourcesPath, 'template') : '';
  if (!customTpl && bundled && fs.existsSync(path.join(bundled, 'index.cjs'))) {
    // 打包模式：以安装包内置模板为准。版本升级后内置模板会更新，必须刷新 robots/_template，
    // 否则旧版残留的 _template 会被优先使用，新建机器人沿用旧版代码
    if (!fs.existsSync(path.join(target, 'index.cjs')) || templateDiffers(bundled, target)) {
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(bundled, target, { recursive: true });
    }
  } else {
    const tpl = getTemplateDir();
    if (tpl !== target && !fs.existsSync(target) && fs.existsSync(path.join(tpl, 'index.cjs'))) {
      fs.cpSync(tpl, target, { recursive: true });
    }
  }
  if (fs.existsSync(target)) fixTemplateDeps(target);
}

module.exports = {
  APP_ROOT,
  DATA_DIR,
  PACKAGED,
  CONFIG_FILE,
  RUNTIME_FILE,
  API_TOKEN_FILE,
  getApiToken,
  readSystemConfig,
  writeSystemConfig,
  getRobotsDir,
  getTemplateDir,
  resolveNodeExe,
  resolveQoderCli,
  getEnvStatus,
  updateSystemEnv,
  ensureDirs,
  fixTemplateDeps,
};
