// 构建前准备：复制机器人模板到 build-resources/template（打包为 resources/template）
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
// 模板源优先使用仓库内自带的 robot-template；不存在时回退到开发模式的 ../robots/_template
const BUNDLED_SRC = path.join(ROOT, 'robot-template');
const FALLBACK_SRC = path.join(ROOT, '..', 'robots', '_template');
const DEST = path.join(ROOT, 'build-resources', 'template');

// 仅排除模板目录顶层的运行态文件，node_modules 等原样复制
const EXCLUDE_TOP_FILES = new Set([
  'config.json',
  'status.json',
  'sessions.json',
  'usage.json',
  'conversations.jsonl',
  'bridge.log',
  'bootstrap.log',
]);

let SRC = '';

function pickSrc() {
  if (fs.existsSync(path.join(BUNDLED_SRC, 'index.cjs'))) return BUNDLED_SRC;
  return FALLBACK_SRC;
}

function filter(src, dest) {
  const rel = path.relative(SRC, src);
  if (!rel) return true; // 目录本身
  if (rel.includes(path.sep)) return true;
  if (rel === 'node_modules') return false; // 依赖目录单独复制为 deps
  if (EXCLUDE_TOP_FILES.has(rel) || rel.endsWith('.log')) return false;
  return true;
}

// 模板依赖缺失时自动安装（clone 仓库后首次打包免手动）
function ensureDeps(src) {
  const sdk = path.join(src, 'node_modules', '@wecom', 'aibot-node-sdk', 'package.json');
  if (fs.existsSync(sdk)) return true;
  console.log(`[prepare-template] 模板依赖缺失，正在安装: npm install (${src})`);
  try {
    execFileSync('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock'], {
      cwd: src,
      stdio: 'inherit',
      shell: true,
    });
  } catch (e) {
    console.error(`[prepare-template] 模板依赖安装失败，请手动在 ${src} 执行 npm install`);
    return false;
  }
  return fs.existsSync(sdk);
}

function main() {
  SRC = pickSrc();
  if (!fs.existsSync(path.join(SRC, 'index.cjs'))) {
    console.error(`[prepare-template] 未找到模板目录: ${SRC}`);
    process.exit(1);
  }
  if (!ensureDeps(SRC)) process.exit(1);
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(DEST), { recursive: true });
  fs.cpSync(SRC, DEST, { recursive: true, filter });
  // electron-builder 的 extraResources 会过滤 node_modules，打包时改名复制为 deps，运行时由服务恢复为 node_modules
  fs.cpSync(path.join(SRC, 'node_modules'), path.join(DEST, 'deps'), { recursive: true });
  console.log(`[prepare-template] 已复制模板: ${SRC} -> ${DEST}`);
}

main();
