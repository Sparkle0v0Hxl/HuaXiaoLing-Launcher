/*
 * 从 electron/game-features.js 生成渲染层用的能力矩阵快照。
 *
 * 为什么要生成而不是直接 import：
 *   渲染层（src-esm/）通过 hxl-app:// 加载，拿不到主进程的 electron/ 模块；
 *   而能力矩阵是**静态声明**，设计文档 §15.4 明确「caps 走内存，不应产生 IPC 往返」。
 *   所以把主进程那份数据在构建期抽成一份快照，随 src-esm 一起打包。
 *
 * 为什么不让两边各写一份：
 *   设计文档 §11.1 第 7 条 + 项目 head 注释都记着「同一份名单散在多处」出过事故
 *   （星布谷地那次）。生成脚本保证「只有 game-features.js 一个真源」。
 *
 * 用法：
 *   node scripts/game/gen-caps-snapshot.js          # 生成
 *   node scripts/game/gen-caps-snapshot.js --check  # 只校验是否已同步（CI/回归用）
 */

'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', '..');
const FEATURES_PATH = path.join(SRC, 'electron', 'game-features.js');
const OUT_PATH = path.join(SRC, 'src-esm', 'views', 'game', 'caps-snapshot.js');

function build() {
  // 每次生成都重新 require，避免缓存到旧数据
  delete require.cache[require.resolve(FEATURES_PATH)];
  const gf = require(FEATURES_PATH);

  const described = gf.describeAll();

  /*
   * 排序：**同厂商聚在一起**，厂商内保持 game-features.js 的原顺序。
   *
   * 为什么要在生成时就排好、而不是前端再排一次：
   *   rail 的顺序是用户每天看到的东西，必须稳定且只有一份来源。
   *   如果前端排序，一旦有人调整了 GAMES 里的顺序，两端就会不一致。
   *
   * 两条规则：
   *   1. 厂商顺序按「该厂商第一款游戏在 GAMES 里的位置」排 ——
   *      米哈游（含原神）自然在最前，符合用户直觉；
   *   2. 厂商内部按热度和用户使用习惯排，不完全跟 GAMES 原序。
   *      具体：米哈游里 原神 → 星铁 → 绝区零 → 星布谷地 → 崩坏3，
   *      崩坏3 排最后（用户 2026-12-07 明确要求：「崩坏3玩的人少了」）。
   *
   * 实测原 GAMES 顺序里 arknights 被 neverness 隔开（鹰角→完美世界→鹰角），
   * 聚拢后变成 米哈游5款 → 鹰角2款 → 完美世界 → 库洛 → 蛮啾。
   */
  const gamesRaw = described.games || [];

  /*
   * 厂商内的优先顺序（按游戏 key）。
   * 没列到的游戏排在已列出的之后，保持 GAMES 原序 ——
   * 这样将来新增游戏不需要改这张表也能出现在合理位置。
   */
  const WITHIN_VENDOR = [
    'genshin', // 米哈游：原神最头部
    'starrail',
    'zzz',
    'hyg',
    'bh3', // 崩坏3 放米哈游最后（用户明确要求）
    'endfield', // 鹰角：终末地在前，方舟在后
    'arknights',
  ];
  const rank = (key) => {
    const i = WITHIN_VENDOR.indexOf(key);
    return i < 0 ? WITHIN_VENDOR.length : i;
  };

  const vendorOrder = [];
  for (const g of gamesRaw) {
    const v = g.vendor || '';
    if (!vendorOrder.includes(v)) vendorOrder.push(v);
  }
  const games = [...gamesRaw]
    .map((g, i) => ({ g, i }))
    .sort((a, b) => {
      const va = vendorOrder.indexOf(a.g.vendor || '');
      const vb = vendorOrder.indexOf(b.g.vendor || '');
      if (va !== vb) return va - vb;
      // 同厂商：先按 WITHIN_VENDOR 的显式优先级，再退回原顺序
      const ra = rank(a.g.key);
      const rb = rank(b.g.key);
      if (ra !== rb) return ra - rb;
      return a.i - b.i;
    })
    .map(({ g }) => ({
      key: g.key,
      name: g.name,
      subtitle: g.subtitle || '',
      vendor: g.vendor || '',
      accent: g.accent || '',
      login: g.login ? { provider: g.login.provider, methods: g.login.methods || [] } : null,
    }));

  // matrix: { gameKey: [featureKey, ...] } —— 只保留支持（traitOf 非 null）的
  const matrix = {};
  for (const g of described.games || []) {
    matrix[g.key] = (described.matrix && described.matrix[g.key]) || [];
  }

  /*
   * traits: { gameKey: { featureKey: trait } } —— 能力描述明细（state / provider / reason）。
   * 资料层面（图鉴 / 我的角色 / 养成 / 成就）的可用度与原因以前写死在渲染层
   * caps.js 的 DOC_SURFACE_TABLE 里，现在统一收口到这里，渲染层只读快照。
   */
  const traits = {};
  for (const g of described.games || []) {
    traits[g.key] = gf.TRAITS[g.key] || {};
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    source: 'electron/game-features.js',
    games,
    matrix,
    traits,
  };

  const body =
    '/*\n' +
    ' * 自动生成，请勿手改。\n' +
    ' *\n' +
    ' * 来源：electron/game-features.js（全项目唯一的「游戏 × 功能」真源）\n' +
    ' * 生成：node scripts/game/gen-caps-snapshot.js\n' +
    ' *\n' +
    ' * 为什么要有这份快照：能力矩阵是静态声明，设计文档 §15.4 要求「caps 走内存、\n' +
    ' * 不产生 IPC 往返」；而渲染层拿不到主进程的 electron/ 模块。\n' +
    ' * 生成脚本保证两边同源，避免「同一份名单散在多处」（曾因漏一处出过事故）。\n' +
    ' */\n\n' +
    'export const CAPS_SNAPSHOT = ' +
    JSON.stringify(payload, null, 2) +
    ';\n\n' +
    'export default CAPS_SNAPSHOT;\n';

  return { payload, body };
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const { payload, body } = build();

  if (checkOnly) {
    if (!fs.existsSync(OUT_PATH)) {
      console.error('[gen-caps] 快照不存在，请先运行：node scripts/game/gen-caps-snapshot.js');
      process.exit(1);
    }
    const old = fs.readFileSync(OUT_PATH, 'utf8');
    // 比对内容（忽略 generatedAt 的差异：只有它变了不算不同步）
    const stripTime = (s) => s.replace(/"generatedAt":\s*"[^"]*"/, '"generatedAt": ""');
    if (stripTime(old) !== stripTime(body)) {
      console.error('[gen-caps] ❌ 快照已过期，请重新生成：node scripts/game/gen-caps-snapshot.js');
      process.exit(1);
    }
    console.log(`[gen-caps] ✅ 快照与 game-features.js 一致（${payload.games.length} 款游戏）`);
    return;
  }

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, body, 'utf8');
  console.log(`[gen-caps] 已生成 ${path.relative(SRC, OUT_PATH)}`);
  console.log(`[gen-caps]   ${payload.games.length} 款游戏，矩阵覆盖 ${Object.keys(payload.matrix).length} 款`);
}

main();
