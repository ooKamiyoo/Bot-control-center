// 构建前准备：复制机器人模板到 build-resources/template（打包为 resources/template）
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, '..', 'robots', '_template');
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

function filter(src, dest) {
  const rel = path.relative(SRC, src);
  if (!rel) return true; // 目录本身
  if (rel.includes(path.sep)) return true;
  if (rel === 'node_modules') return false; // 依赖目录单独复制为 deps
  if (EXCLUDE_TOP_FILES.has(rel) || rel.endsWith('.log')) return false;
  return true;
}

function main() {
  if (!fs.existsSync(path.join(SRC, 'index.cjs'))) {
    console.error(`[prepare-template] 未找到模板目录: ${SRC}`);
    process.exit(1);
  }
  const sdk = path.join(SRC, 'node_modules', '@wecom', 'aibot-node-sdk', 'package.json');
  if (!fs.existsSync(sdk)) {
    console.error(
      `[prepare-template] 模板缺少依赖 @wecom/aibot-node-sdk，请先在 ${SRC} 执行 npm install`
    );
    process.exit(1);
  }
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(DEST), { recursive: true });
  fs.cpSync(SRC, DEST, { recursive: true, filter });
  // electron-builder 的 extraResources 会过滤 node_modules，打包时改名复制为 deps，运行时由服务恢复为 node_modules
  fs.cpSync(path.join(SRC, 'node_modules'), path.join(DEST, 'deps'), { recursive: true });
  console.log(`[prepare-template] 已复制模板: ${SRC} -> ${DEST}`);
}

main();
