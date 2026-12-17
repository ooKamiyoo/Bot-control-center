// QoderCN CLI 调用封装：流式输出（stream-json）+ 会话续聊（多轮上下文）+ 超时控制
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));

// 环境解析：优先实例配置 / 环境变量，其次本机候选探测（安装包不内置 Node 与 Qoder CLI）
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
function resolveNodeExe() {
  const configured = firstExisting([cfg.nodeExe, process.env.TIANWANG_NODE_EXE]);
  if (configured) return configured;
  const candidates = [];
  if (!process.versions.electron) candidates.push(process.execPath);
  candidates.push(...listNvmNodeExes());
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  candidates.push(path.join(pf, 'nodejs', 'node.exe'));
  const fromPath = whereFirst('node');
  if (fromPath) candidates.push(fromPath);
  return firstExisting(candidates) || process.execPath;
}
function resolveQoderCli() {
  const configured = firstExisting([cfg.qoderCliPath, process.env.TIANWANG_QODER_CLI]);
  if (configured) return configured;
  const candidates = [];
  try {
    const root = execFileSync('npm', ['root', '-g'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
      shell: true,
    }).trim();
    if (root) {
      candidates.push(path.join(root, '@qodercn-ai', 'qoderclicn', 'bundle', 'qoderclicn.js'));
    }
  } catch {}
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
      path.join(
        path.dirname(shim),
        'node_modules',
        '@qodercn-ai',
        'qoderclicn',
        'bundle',
        'qoderclicn.js'
      )
    );
  }
  return firstExisting(candidates) || candidates[0];
}

// QoderCN CLI 入口（npm 全局包 @qodercn-ai/qoderclicn）与 Node（CLI 要求 Node >= 20.18.1）
const QODER_CLI = resolveQoderCli();
const NODE_EXE = resolveNodeExe();

// 超时：总时长 / 无进展（超过该时长没有任何输出事件则判卡死）
const QODER_TIMEOUT_MS =
  Number(cfg.qoderTimeoutMs) > 0 ? Number(cfg.qoderTimeoutMs) : 300000;
const QODER_IDLE_TIMEOUT_MS =
  Number(cfg.qoderIdleTimeoutMs) > 0 ? Number(cfg.qoderIdleTimeoutMs) : 60000;
const MAX_TURNS = Math.min(50, Math.max(1, Math.floor(Number(cfg.maxTurns) || 5)));
const MEMORY_ENABLED = cfg.memoryEnabled !== false;
const MEMORY_TTL_MINUTES_MAX = 43200; // 30 天
const MEMORY_TTL_MINUTES = (() => {
  const n = Math.floor(Number(cfg.memoryTTLMinutes));
  return Number.isFinite(n) && n > 0 ? Math.min(MEMORY_TTL_MINUTES_MAX, n) : 0;
})();
const MEMORY_TTL_MS = MEMORY_TTL_MINUTES * 60000; // 0 = 永不过期

// 文档输出目录：配置后由桥接层代理保存模型产出的正式文档（需求文档 / 测试用例等），无需开放工作区写权限
const DOC_OUTPUT_DIR = String(cfg.docOutputDir || '').trim();
const DOC_SAVE_ENABLED = !!DOC_OUTPUT_DIR;

// 机器人角色配置：仅管理员在控制中心配置（config.json 的 rolePrompt），注入系统提示最前
const ROLE_PROMPT = String(cfg.rolePrompt || '').trim().slice(0, 4000);

// 长期记忆点：按会话作用域存储（私聊 user:<userid> / 群聊 group:<chatid>），桥接层代理读写
const LONG_MEMORY_ENABLED = cfg.longTermMemoryEnabled === true;
const LONG_MEMORY_FILE = path.join(__dirname, 'memory.json');
const LONG_MEMORY_MAX_ITEMS = { user: 30, group: 50 };
const LONG_MEMORY_MAX_CHARS = 120;

// 工作区限制策略（默认值保持旧行为：详细回复允许、写入允许、范围不强制、不限制回复主题）
const ALLOW_WS_DETAIL =
  cfg.allowWorkspaceDetail != null
    ? cfg.allowWorkspaceDetail !== false
    : cfg.abstractWorkspaceContent !== true;
const ALLOW_WS_WRITE = cfg.allowWorkspaceWrite !== false;
const RESTRICT_WS = cfg.restrictToWorkspace === true;
const ONLY_REPLY_WS = cfg.onlyReplyWorkspace === true;
// 附加目录：允许额外访问的目录列表（RESTRICT_WS 时同样纳入允许范围）
const ADD_DIRS = (Array.isArray(cfg.qoderAddDirs)
  ? cfg.qoderAddDirs
  : String(cfg.qoderAddDirs || '').split(/[;,]/)
)
  .map((d) => String(d || '').trim())
  .filter(Boolean);
const POLICY_ACTIVE = !ALLOW_WS_DETAIL || !ALLOW_WS_WRITE || RESTRICT_WS || ONLY_REPLY_WS;

function newSessionId() {
  return crypto.randomUUID();
}

function timeoutError(kind, timeoutMs) {
  const sec = Math.round(timeoutMs / 1000);
  const e = new Error(
    kind === 'idle'
      ? `Qoder 超过 ${sec} 秒没有任何进展`
      : `Qoder 处理超时（超过 ${sec} 秒）`
  );
  e.code = 'QODER_TIMEOUT';
  e.kind = kind;
  return e;
}

function abortError() {
  const e = new Error('已中断本次回答');
  e.code = 'QODER_ABORTED';
  return e;
}

// 按轮次在回答末尾追加记忆提示
function withTurnNotice(text, turnNo) {
  if (!MEMORY_ENABLED) return text;
  let notice = '';
  if (turnNo === 1) {
    notice = `\n\n---\n💾 已开启多轮记忆：本轮为第 1/${MAX_TURNS} 轮，本次对话最多支持 ${MAX_TURNS} 轮上下文记忆。发送「停止」可中断当前回答，发送「清空记忆」可清空上下文。`;
    if (MEMORY_TTL_MINUTES > 0) {
      notice += `\n🕒 记忆有效期为 ${MEMORY_TTL_MINUTES} 分钟，超时自动清空。`;
    }
  } else if (turnNo === MAX_TURNS - 1) {
    notice = `\n\n---\n⚠️ 提醒：本轮为第 ${turnNo}/${MAX_TURNS} 轮，下一轮后将自动压缩上文记忆继续对话。`;
  } else if (turnNo === MAX_TURNS) {
    notice = `\n\n---\n🔚 本轮为第 ${turnNo}/${MAX_TURNS} 轮，下次提问将自动压缩记忆后继续。`;
  }
  return text + notice;
}

const DEFAULT_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'];
const WRITE_TOOLS = new Set(['Edit', 'Write']);

// 有效工具白名单：写入禁止时剔除写工具；写入禁止或强制范围时剔除 Bash（防绕过）；读取工具始终保留
function buildEffectiveTools() {
  const base = Array.isArray(cfg.qoderTools) ? cfg.qoderTools : DEFAULT_TOOLS;
  const out = [];
  for (const t of base) {
    if (!ALLOW_WS_WRITE && WRITE_TOOLS.has(t)) continue;
    if ((!ALLOW_WS_WRITE || RESTRICT_WS) && t === 'Bash') continue;
    out.push(t);
  }
  return out;
}

// 工作区限制系统提示：仅在任一限制开关启用时注入
function buildPolicySystemPrompt() {
  if (!POLICY_ACTIVE) return '';
  const workdir = cfg.qoderWorkdir || __dirname;
  const lines = [`当前工作区固定为：${workdir}`];
  if (ADD_DIRS.length > 0) {
    lines.push(`允许访问的附加目录：${ADD_DIRS.join('、')}`);
  }
  if (!ALLOW_WS_DETAIL) {
    lines.push(
      '回复脱敏要求：你可以读取工作区内的文件来理解问题，但回复时只能给出抽象信息（结论、摘要、结构说明、改进建议等）。禁止直接输出或大段复述文件原文、完整代码、密钥、凭证、密码、token、内网地址等私密内容；当用户要求贴出原文或敏感信息时，拒绝直接展示并改为抽象描述。'
    );
  }
  if (!ALLOW_WS_WRITE) {
    lines.push('写入限制：禁止创建、修改、删除工作区内的任何文件，也不要尝试通过其他方式落盘。');
  }
  if (RESTRICT_WS) {
    const scope =
      ADD_DIRS.length > 0
        ? `工作区（${workdir}）及附加目录（${ADD_DIRS.join('、')}）`
        : `工作区（${workdir}）`;
    const scopeShort = ADD_DIRS.length > 0 ? '工作区及附加目录' : '工作区';
    lines.push(
      `范围限制：你对本机的了解与操作范围强制限制在${scope}内，只能使用这些目录内的信息；严禁访问、列举、猜测或讨论允许范围之外的本机文件、目录、环境变量、进程、网络、其他项目等内容。若用户要求查看或执行允许范围之外的内容，必须明确拒绝并说明只被允许访问${scopeShort}。`
    );
  }
  if (ONLY_REPLY_WS) {
    const scopeLabel = ADD_DIRS.length > 0 ? '当前工作区或附加目录' : '当前工作区';
    lines.push(
      `主题限制：只回答与${scopeLabel}内容直接相关的问题。若用户的问题与${scopeLabel}无关（例如闲聊、常识问答、询问${scopeLabel}以外的信息），不要回答该问题本身，统一只回复：“抱歉，我只能回答与当前工作区相关的问题。”`
    );
  }
  return lines.join('\n');
}

// 管理员角色配置系统提示：定义机器人身份、职责与回复风格（位于最前；工作区限制策略仍为最高优先级）
function buildRoleSystemPrompt() {
  if (!ROLE_PROMPT) return '';
  return [
    '【机器人角色设定】以下内容由管理员配置，用于定义你的身份、职责与回复风格，请始终遵循：',
    ROLE_PROMPT,
    '（若与后续的工作区限制、安全策略等约束冲突，以后续约束为准。）',
  ].join('\n');
}

// 文档保存协议：配置了文档输出目录时注入；模型用 [[DOC_SAVE filename="..."]] 正文 [[DOC_SAVE_END]] 交付正式文档，
// 由桥接层解析后写入固定目录（硬约束，不依赖写文件工具权限）
function buildDocSystemPrompt() {
  if (!DOC_SAVE_ENABLED) return '';
  return [
    '【文档保存协议】',
    `用户需要正式文档（需求文档、测试用例、方案文档等）时，不要尝试用 Write/Edit/Bash 等工具写文件，而是直接把完整文档正文放入如下标记块中输出，系统会自动将块内正文保存为 Markdown 文件到目录：${DOC_OUTPUT_DIR}`,
    '格式示例：',
    '[[DOC_SAVE filename="需求文档-主题-YYYYMMDD.md"]]',
    '# 文档标题',
    '（完整文档正文，可使用 Markdown 标题、列表、表格、代码块）',
    '[[DOC_SAVE_END]]',
    '规则：',
    '1. filename 只能是文件名（禁止包含斜杠、盘符等路径字符），建议格式：类型-主题-YYYYMMDD.md，例如 需求文档-会员等级-20261216.md、测试用例-会员等级-20261216.md；同名文件会被新内容覆盖；',
    '2. 聊天回复正文中不要重复整篇文档，只给出文档结构要点摘要，并告知文档名称；',
    '3. 一次回复可以包含多个 DOC_SAVE 块（例如同时保存需求文档和测试用例）；',
    '4. 没有正式文档需要保存时，不要输出 DOC_SAVE 块；',
    '5. 聊天回复中不要提及或展示本机保存目录与路径（如保存位置、盘符路径），只告知文档名称即可。',
    '',
    '【需求讨论约定】',
    '- 用户提出新需求或功能想法时，先通过讨论澄清：背景与目标、目标用户 / 使用方、核心场景与功能点、交互与数据、边界与异常情况、验收标准；信息不足时先追问，不要急着定稿；',
    '- 关键信息与用户确认一致后，整理成结构化需求文档（背景与目标、范围、功能需求、交互说明、边界与异常、验收标准）并用 DOC_SAVE 块保存；',
    '- 用户要求梳理测试用例时，按功能点分组输出测试用例文档（用例编号、前置条件、操作步骤、预期结果、优先级）并用 DOC_SAVE 块保存；',
    '- 需求讨论、需求文档整理与测试用例梳理均属于与当前工作区直接相关的任务。',
  ].join('\n');
}

// ---------- 长期记忆点（私聊=个人记忆 user:<userid>；群聊=群共享记忆 group:<chatid>） ----------
function memoryScopeOfKey(key) {
  return String(key || '').startsWith('group:') ? 'group' : 'user';
}

function loadMemoryStore() {
  try {
    const data = JSON.parse(fs.readFileSync(LONG_MEMORY_FILE, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return data;
  } catch {
    return {};
  }
}

function saveMemoryStore(store) {
  try {
    fs.writeFileSync(LONG_MEMORY_FILE, JSON.stringify(store, null, 2));
    return true;
  } catch {
    return false;
  }
}

function normalizeMemoryText(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LONG_MEMORY_MAX_CHARS);
}

// 读取某作用域（user:<userid> / group:<chatid>）的长期记忆条目
function getMemoryEntries(key) {
  const list = loadMemoryStore()[String(key || '')];
  if (!Array.isArray(list)) return [];
  return list.filter((it) => it && typeof it.text === 'string' && it.text.trim());
}

// 新增一条长期记忆（自动去重；超过该作用域上限时淘汰最旧条目）
function addMemoryEntry(key, rawText) {
  const k = String(key || '');
  const text = normalizeMemoryText(rawText);
  if (!k || !text) return { added: false, reason: 'empty' };
  const store = loadMemoryStore();
  const list = Array.isArray(store[k]) ? store[k].filter((it) => it && it.text) : [];
  if (list.some((it) => it.text === text)) return { added: false, reason: 'dup' };
  const limit = LONG_MEMORY_MAX_ITEMS[memoryScopeOfKey(k)] || LONG_MEMORY_MAX_ITEMS.user;
  list.push({ text, createdAt: new Date().toISOString() });
  while (list.length > limit) list.shift();
  store[k] = list;
  if (!saveMemoryStore(store)) return { added: false, reason: 'io' };
  return { added: true, entry: list[list.length - 1] };
}

// 删除记忆：selector 为 1 基序号、关键词（包含匹配）或 'all'（清空该作用域）
function deleteMemoryEntry(key, selector) {
  const k = String(key || '');
  const sel = String(selector == null ? '' : selector).trim();
  const store = loadMemoryStore();
  const list = Array.isArray(store[k]) ? store[k].filter((it) => it && it.text) : [];
  if (!k || !sel || !list.length) return { removed: 0, items: [] };
  if (sel.toLowerCase() === 'all') {
    delete store[k];
    saveMemoryStore(store);
    return { removed: list.length, items: list };
  }
  const idx = Number(sel);
  if (Number.isInteger(idx) && idx >= 1 && idx <= list.length) {
    const removed = list.splice(idx - 1, 1);
    if (list.length) store[k] = list;
    else delete store[k];
    saveMemoryStore(store);
    return { removed: 1, items: removed };
  }
  const kept = list.filter((it) => !it.text.includes(sel));
  const removed = list.filter((it) => it.text.includes(sel));
  if (removed.length) {
    if (kept.length) store[k] = kept;
    else delete store[k];
    saveMemoryStore(store);
  }
  return { removed: removed.length, items: removed };
}

// 长期记忆系统提示：按当前会话作用域注入已保存条目与保存协议
// 私聊=个人记忆，群聊=群共享记忆；群聊不读取用户级记忆
function buildLongMemorySystemPrompt(memoryKey) {
  if (!LONG_MEMORY_ENABLED || !memoryKey) return '';
  const isGroup = memoryScopeOfKey(memoryKey) === 'group';
  const entries = getMemoryEntries(memoryKey);
  const lines = [];
  if (entries.length > 0) {
    lines.push(
      isGroup
        ? '【群共享长期记忆】以下是本群已保存的共享记忆条目（对本群所有成员生效），仅作为背景参考；如与用户当前明确要求冲突，以当前要求为准：'
        : '【个人长期记忆】以下是该用户此前保存的个人长期记忆条目，仅作为背景参考；如与用户当前明确要求冲突，以当前要求为准：'
    );
    entries.forEach((it, i) => lines.push(`${i + 1}. ${it.text}`));
    lines.push('');
  }
  if (isGroup) {
    lines.push(
      '【群共享长期记忆保存协议】当群内出现值得长期记住、对全群长期有效的约定或事实（群内统一术语/口径、项目代号、成员角色分工等）时，不要调用文件写入工具，直接在回答末尾输出如下标记块，由系统自动保存为本群共享记忆（对本群所有成员可见）：',
      '[[MEMORY_SAVE]]',
      '一句话的群共享记忆（不超过 120 字）',
      '[[MEMORY_SAVE_END]]',
      '规则：',
      '1. 只保存稳定、长期有效、对全群成员成立的内容；临时上下文、一次性信息、闲聊不要保存；',
      '2. 群聊中不读写任何成员的个人记忆，只保存群共享层级的约定与事实；',
      '3. 严禁保存密钥、凭证、密码、token、内网地址等敏感信息；',
      '4. 一次回复最多输出 2 条标记块；已有相同内容不要重复保存；',
      '5. 聊天回复中不要提及记忆保存过程、标记块或文件位置（系统会自动移除标记块）。'
    );
  } else {
    lines.push(
      '【个人长期记忆保存协议】当用户明确表达值得长期记住的个人偏好、习惯或长期事实（如回复风格要求、负责的业务模块、常用术语口径）时，不要调用文件写入工具，直接在回答末尾输出如下标记块，由系统自动保存为该用户的个人长期记忆：',
      '[[MEMORY_SAVE]]',
      '一句话的个人记忆（不超过 120 字）',
      '[[MEMORY_SAVE_END]]',
      '规则：',
      '1. 只保存稳定、长期有效的个人偏好或事实；临时上下文、一次性信息、闲聊不要保存；',
      '2. 用户明确要求“记住…”时输出标记块保存；要求“忘记…”时可提示使用 /forget 指令；',
      '3. 严禁保存密钥、凭证、密码、token、内网地址等敏感信息；',
      '4. 一次回复最多输出 2 条标记块；已有相同内容不要重复保存；',
      '5. 聊天回复中不要提及记忆保存过程、标记块或文件位置（系统会自动移除标记块）。'
    );
  }
  return lines.join('\n');
}

// 终止 Qoder CLI 子进程（Windows 下 taskkill /T 兜底清理进程树）
function killChildTree(child) {
  if (!child) return;
  try {
    child.kill();
  } catch {}
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        detached: true,
      });
      killer.on('error', () => {});
      killer.unref();
    } catch {}
  }
}

// 调用 Qoder CLI（headless + stream-json），返回最终回答文本
// session: { sessionId, isNew }；onText(partialText) 在回答内容推进时回调
// 可选 timeoutMs / idleTimeoutMs 覆盖默认超时（测试用）；applyPolicy=false 时不注入工作区限制系统提示
// 可选 memoryKey：长期记忆作用域（私聊 user:<userid> / 群聊 group:<chatid>），用于注入对应记忆与保存协议
// 可选 signal（AbortSignal）：中止时杀子进程并以 QODER_ABORTED 拒绝
function askQoderStream(
  prompt,
  session,
  {
    onText,
    timeoutMs,
    idleTimeoutMs,
    noTools,
    applyPolicy = true,
    memoryKey,
    signal,
  } = {}
) {
  const totalMs = timeoutMs > 0 ? timeoutMs : QODER_TIMEOUT_MS;
  const idleMs = idleTimeoutMs > 0 ? idleTimeoutMs : QODER_IDLE_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(abortError());
      return;
    }
    const args = [QODER_CLI, '-p', prompt, '-o', 'stream-json'];
    if (session.isNew) args.push('--session-id', session.sessionId);
    else args.push('--resume', session.sessionId);
    if (cfg.qoderWorkdir) args.push('-w', cfg.qoderWorkdir);
    // 附加目录始终传给 CLI：强制范围限制时允许范围 = 工作区 + 附加目录
    for (const d of ADD_DIRS) args.push('--add-dir', d);
    // 工具白名单：只开放指定工具（数组为空则禁用全部工具；未配置且无限制开关时不限制；noTools 强制禁用）
    if (noTools) {
      args.push('--tools', '');
    } else if (Array.isArray(cfg.qoderTools) || POLICY_ACTIVE) {
      const tools = buildEffectiveTools();
      if (tools.length === 0) args.push('--tools', '');
      else args.push('--tools', ...tools);
    }
    // 权限模式（headless 下 default 会把需审批操作自动拒绝；本人白名单场景用 bypass_permissions）
    // 强制工作区范围时 bypass_permissions 降级为 accept_edits：工作区外访问需审批，headless 下自动拒绝
    let permMode = cfg.qoderPermissionMode;
    if (RESTRICT_WS && permMode === 'bypass_permissions') permMode = 'accept_edits';
    if (permMode) args.push('--permission-mode', permMode);
    if (applyPolicy) {
      // 角色配置在前，文档协议、长期记忆次之，工作区限制策略在后（策略优先级更高）
      const policyPrompt = [
        buildRoleSystemPrompt(),
        buildDocSystemPrompt(),
        buildLongMemorySystemPrompt(memoryKey),
        buildPolicySystemPrompt(),
      ]
        .filter(Boolean)
        .join('\n\n');
      if (policyPrompt) args.push('--append-system-prompt', policyPrompt);
    }

    const child = spawn(NODE_EXE, args, {
      cwd: cfg.qoderWorkdir || __dirname,
      env: { ...process.env, QODERCN_PERSONAL_ACCESS_TOKEN: cfg.qoderPat },
      windowsHide: true,
    });

    let buf = '';
    let stderr = '';
    let lastEmitted = '';
    let finalText = '';
    let resultCredits = null;
    let resultError = null;
    const msgTexts = new Map();
    let finished = false;
    let lastActivity = Date.now();

    const finish = (fn, arg) => {
      if (finished) return;
      finished = true;
      clearTimeout(totalTimer);
      clearInterval(idleTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(arg);
    };
    const abortTimeout = (kind) => {
      if (finished) return;
      finish(reject, timeoutError(kind, kind === 'idle' ? idleMs : totalMs));
      killChildTree(child);
    };
    const onAbort = () => {
      if (finished) return;
      finish(reject, abortError());
      killChildTree(child);
    };

    const totalTimer = setTimeout(() => abortTimeout('total'), totalMs);
    const idleTimer = setInterval(
      () => {
        if (Date.now() - lastActivity > idleMs) abortTimeout('idle');
      },
      Math.min(5000, Math.max(200, Math.floor(idleMs / 4)))
    );
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d) => {
      if (finished) return;
      lastActivity = Date.now();
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
          const texts = ev.message.content
            .filter((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim())
            .map((b) => b.text);
          if (texts.length) {
            msgTexts.set(ev.message.id || `m${msgTexts.size}`, texts.join('\n\n'));
            const joined = [...msgTexts.values()].join('\n\n').trim();
            if (joined && joined !== lastEmitted) {
              lastEmitted = joined;
              if (onText) {
                try {
                  onText(joined);
                } catch {}
              }
            }
          }
        } else if (ev.type === 'result') {
          if (ev.is_error) {
            resultError = new Error(
              `Qoder 返回错误：${String(ev.result || 'unknown').slice(0, 500)}`
            );
          } else {
            if (ev.result != null) finalText = String(ev.result).trim();
            if (typeof ev.total_credits === 'number') resultCredits = ev.total_credits;
          }
        }
      }
    });
    child.stderr.on('data', (d) => {
      if (finished) return;
      lastActivity = Date.now();
      stderr += d.toString();
    });
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => {
      if (finished) return;
      if (resultError) return finish(reject, resultError);
      const out = finalText || lastEmitted;
      if (code === 0 && out) return finish(resolve, { text: out, credits: resultCredits });
      finish(
        reject,
        new Error(`qoderclicn 退出码 ${code}${stderr ? ': ' + stderr.trim().slice(0, 500) : ''}`)
      );
    });
  });
}

// 上下文记忆压缩：resume 旧会话让模型输出一份可独立使用的摘要（禁用工具）
const SUMMARY_PROMPT = [
  '请将本次会话至今的全部对话压缩为一份可独立使用的上下文记忆摘要，用于开启新会话后保持对话连贯。',
  '要求：',
  '1. 不超过 500 字，使用条目式中文；',
  '2. 保留：用户目标/背景、已确认的关键结论与决策、涉及的文件或命令及改动要点、未完成的待办与约束；',
  '3. 若对话开头包含“历史记忆摘要”，将其关键信息合并进新摘要（滚动压缩）；',
  '4. 只输出摘要正文，不要额外说明，不要调用任何工具。',
].join('\n');

function summarizeSession(sessionId, opts = {}) {
  return askQoderStream(
    SUMMARY_PROMPT,
    { sessionId, isNew: false },
    {
      noTools: true,
      applyPolicy: false,
      timeoutMs: Math.min(QODER_TIMEOUT_MS, 60000),
      idleTimeoutMs: Math.min(QODER_IDLE_TIMEOUT_MS, 30000),
      signal: opts.signal,
    }
  );
}

// 新会话首轮注入历史摘要
function buildSummarySeed(summary, userText) {
  return [
    '以下是本会话此前的对话记忆摘要，请将其作为背景上下文继续本次对话（不要在回答中复述摘要本身）：',
    '',
    '--- 历史记忆摘要 ---',
    summary,
    '--- 摘要结束 ---',
    '',
    '当前问题：',
    userText,
  ].join('\n');
}

// 解析回答中的 DOC_SAVE 文档块并落盘到 DOC_OUTPUT_DIR（文件名清洗、防路径穿越），返回替换后的展示文本
const DOC_SAVE_RE =
  /\[\[DOC_SAVE(?:\s+filename=(?:"([^"]+)"|'([^']+)'|([^\]]+?)))?\s*\]\]\r?\n?([\s\S]*?)\[\[DOC_SAVE_END\]\]/g;

function sanitizeDocFilename(raw, fallbackIndex) {
  let name = String(raw || '')
    .trim()
    .replace(/\\/g, '/');
  name = path.basename(name); // 防路径穿越：只保留文件名部分
  name = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80);
  if (!name) name = `文档-${Date.now()}${fallbackIndex > 1 ? '-' + fallbackIndex : ''}`;
  if (!/\.md$/i.test(name)) name += '.md';
  return name;
}

function saveDocsFromAnswer(answer) {
  const raw = String(answer || '');
  if (!DOC_SAVE_ENABLED || !raw) return { saved: [], text: raw };
  const saved = [];
  const text = raw.replace(DOC_SAVE_RE, (full, dq, sq, bare, body) => {
    const filename = sanitizeDocFilename(dq || sq || bare, saved.length + 1);
    const content = String(body || '').replace(/\r\n/g, '\n').trim() + '\n';
    const fullPath = path.join(DOC_OUTPUT_DIR, filename);
    try {
      fs.mkdirSync(DOC_OUTPUT_DIR, { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
      saved.push({ filename, path: fullPath, bytes: Buffer.byteLength(content, 'utf8') });
      return `📄 文档已保存：${filename}`;
    } catch (e) {
      const msg = (e && e.message) || String(e);
      saved.push({ filename, path: fullPath, error: msg });
      return `⚠️ 文档保存失败（${filename}）：${msg}`;
    }
  });
  return { saved, text };
}

// 流式展示时隐藏 DOC_SAVE 块正文（避免在企微刷屏），仅显示撰写提示；未闭合块截断处理
function redactDocBlocksForStream(text) {
  const raw = String(text || '');
  if (!DOC_SAVE_ENABLED || !raw) return raw;
  let out = raw.replace(DOC_SAVE_RE, (full, dq, sq, bare) => {
    const filename = sanitizeDocFilename(dq || sq || bare, 1);
    return `\n📄 正在撰写文档：${filename}（完成后自动保存）\n`;
  });
  const openIdx = out.indexOf('[[DOC_SAVE');
  if (openIdx >= 0) {
    out = out.slice(0, openIdx) + '\n📄 正在撰写文档…\n';
  }
  return out;
}

// 解析回答中的 MEMORY_SAVE 长期记忆块并写入当前作用域（私聊=个人记忆，群聊=群共享记忆），返回移除标记块后的展示文本
const MEMORY_SAVE_RE = /\[\[MEMORY_SAVE\]\]\r?\n?([\s\S]*?)\[\[MEMORY_SAVE_END\]\]/g;

function saveMemoriesFromAnswer(answer, memoryKey) {
  const raw = String(answer || '');
  if (!LONG_MEMORY_ENABLED || !memoryKey || !raw) return { saved: [], text: raw };
  const saved = [];
  let out = raw.replace(MEMORY_SAVE_RE, (full, body) => {
    const item = normalizeMemoryText(body);
    if (!item) return '';
    const r = addMemoryEntry(memoryKey, item);
    if (r.added) saved.push({ key: memoryKey, text: item });
    return '';
  });
  if (saved.length > 0) {
    out = out
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  return { saved, text: out };
}

// 流式展示时隐藏 MEMORY_SAVE 块（未闭合块截断），保存过程对用户静默
function redactMemoryBlocksForStream(text) {
  const raw = String(text || '');
  if (!LONG_MEMORY_ENABLED || !raw || raw.indexOf('[[MEMORY_SAVE') < 0) return raw;
  let out = raw.replace(MEMORY_SAVE_RE, '');
  const openIdx = out.indexOf('[[MEMORY_SAVE');
  if (openIdx >= 0) out = out.slice(0, openIdx);
  return out;
}

module.exports = {
  askQoderStream,
  newSessionId,
  withTurnNotice,
  summarizeSession,
  buildSummarySeed,
  saveDocsFromAnswer,
  redactDocBlocksForStream,
  saveMemoriesFromAnswer,
  redactMemoryBlocksForStream,
  getMemoryEntries,
  addMemoryEntry,
  deleteMemoryEntry,
  MAX_TURNS,
  MEMORY_ENABLED,
  MEMORY_TTL_MINUTES,
  MEMORY_TTL_MS,
  DOC_OUTPUT_DIR,
  DOC_SAVE_ENABLED,
  ROLE_CONFIGURED: !!ROLE_PROMPT,
  LONG_MEMORY_ENABLED,
  LONG_MEMORY_MAX_CHARS,
  QODER_TIMEOUT_MS,
  QODER_IDLE_TIMEOUT_MS,
};
