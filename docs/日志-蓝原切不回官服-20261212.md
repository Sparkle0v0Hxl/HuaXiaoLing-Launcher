# 蓝原硬链接后「切不回官服」修复日志（2026-12-12）

## 一、现象（用户反馈，别的用户遇到的）

> 「蓝原硬链接完后，官服/B服的切换，会点不回去官服了」

即：硬链接生成运行时 → 切到 B 服 → 想切回官服时点不动 / 报错，停在 B 服出不来。
本机装了官服 / B服 / 国际服三套启动器，**复现不了**，属于特定环境问题。

## 二、排查路径

沿用「先看源目录/启动器从哪来」的思路，逐段读完链路：

| 环节 | 文件 | 结论 |
|---|---|---|
| 切服入口 | `electron/servers-ipc.js:340` `servers:activate` | 蓝原在 550 行单独处理，改启动器 `res/app_config.dat` |
| 守卫 | 371/374 行 `server.incomplete` / `path` 存在性 | 官服行 path 与状态都正常（实测配置里 `[在]`），未触发 |
| 渠道配置获取 | `electron/azur-channel.js:136` `acquireChannelConfig` | C000/C001/C500 三份内置样本齐全，不依赖用户装两套启动器 |
| 启动器挑选 | `electron/azur-launcher.js:422` `findLauncherForChannel` | **★ 缺陷在这里** |
| 族判定 | `launcherFamily()` 读启动器 asar 尾部特征串 | 读不到时返回 `''` |

## 三、根因：族判定自相矛盾，读不到 asar 时拒绝切服

`findLauncherForChannel` 原来有两处对 `family` 的判定，矛盾：

```js
const family = launcherFamily(item.dir);            // 读 asar，失败 → ''
if (wantFamily && family && family !== wantFamily) continue;   // A: 空族「放行」
...
if (!familyMatchOnly && wantFamily && family === wantFamily) {  // B: 空族「不兜底」
  familyMatchOnly = { ... needsConfig: true };
}
```

- A 处写的是「族不符**才**跳过」：`family === ''` 不满足不符 → **放行**继续比配置；
- B 处写的是「族**必须明确相等**才记兜底」：`family === ''` 不满足 → **不记**。

于是 `family === ''` 时这个候选两头落空：既没进精确匹配（配置不等于目标渠道样本），
也没进兜底候选，循环结束返回：

```js
return { ok: false, error: '无法确认蓝色星原启动器的渠道，请检查所选 launcher.exe 和官方渠道配置。' };
```

`servers:activate` 拿到 `ok:false` 直接 `throw`（servers-ipc.js:556），
**`game.activeServerId` 不会改**。用户看到的就是：切 B 服成功，点官服报错、停在 B 服。

### `launcherFamily()` 为什么会读不到

它读的是启动器目录里 `resources/app.asar` 尾部的特征串（`jimi-global` / `manjuu.com`）。
以下任一情况都会让它返回 `''`：
- 安全软件正在扫描 / 锁定这个 29 MB 的 asar；
- 目录权限受限（`fs.statSync` / `openSync` 抛异常）；
- 刚做完几十 GB 硬链接，磁盘繁忙导致读超时；
- 用户把启动器装在只读介质或特殊路径上。

这三种在「刚硬链接完」时高度叠加 —— 正是用户报障的场景。

## 四、修法：用渠道配置本身认族

`app_config.dat` 只有三份已知样本（C000 / C001 / C500），谁能对上就是哪个渠道，
进而推出族。这比读 29 MB 的 asar 既快又稳，而且**在 asar 读不到时正好补上缺的那一环**：

```js
const asarFamily = launcherFamily(item.dir);
const config = fs.readFileSync(path.join(item.dir, 'res', 'app_config.dat'));
let configCode = '';
for (const code of ['C000', 'C001', 'C500']) {
  const sample = channels.bundledConfigPath(code);
  if (sample && config.equals(fs.readFileSync(sample))) { configCode = code; break; }
}
const configFamily = configCode === 'C500' ? 'global' : configCode ? 'cn' : '';
const family = asarFamily || configFamily;   // asar 优先，读不到用配置推
```

三点改动：
1. **族有两个来源**：asar 优先，读不到就用配置推出的族 —— 消除 `family === ''` 的死角；
2. **精确匹配改为按 `configCode`**：原来在循环里 `if (channelCode && code !== channelCode) continue`，
   现在先算出 `configCode` 再整体判定，逻辑更直白；
3. **兜底条件不再要求族非空**（因为族现在至少有一个来源），但仍是「族对才兜底」——
   国际服目标遇到国服配置依旧拒绝，不会跨族乱认。

## 五、验证（真机，7/7）

`.tmp/verify-azur-family.js`：

```
PASS  样本 C000 → 认出 C000 / 族 cn
PASS  样本 C001 → 认出 C001 / 族 cn
PASS  样本 C500 → 认出 C500 / 族 global
PASS  非样本内容 → 认不出族（不瞎猜）
PASS  真实环境挑选 C000 正常   H:\AzurPromilia\1.0.1.1
PASS  真实环境挑选 C001 正常   H:\AzurPromilia bilibili\1.0.2.3
PASS  真实环境挑选 C500 正常   H:\AzurPromilia global\1.0.2.2
7/7 passed
```

- 前 4 条验证「配置 → 渠道 → 族」的判定（修复的核心逻辑）；
- 后 3 条是本机三套真实启动器的回归，确认没把正常路径改坏。
- `node --check electron/azur-launcher.js` 通过。

### 为什么没用临时目录跑完整 `findLauncherForChannel`

试过，失败两次，原因是函数会遍历「注册表卸载表 + 所有盘符」，
而本机三套真实启动器的配置**完全匹配**，优先级高于临时目录的「兜底候选」——
这是正确行为（精确匹配优于兜底），但会让测试结果被真实目录盖掉。
所以拆成「核心判定单测 + 真实环境回归」两段，各验各的。

## 六、踩坑

1. **「族读不到」是这类问题的隐藏死角**：代码里 A/B 两处对同一变量的容错方向相反，
   单看任何一处都像对的，合起来才暴露。读这类判定要**把同一个变量的所有分支连起来看**。
2. **本机正常 ≠ 没问题**：本机装了三套启动器、asar 都能读，所以永远复现不了。
   排查这类要按「哪个前提在本机不成立」反推，而不是试图复现。
3. **别用 29 MB 的 asar 当唯一身份来源**：渠道配置只有 192/368 字节且只有三份样本，
   比对又快又准，应该优先。asar 特征串只作辅助。
4. 测试隔离要彻底：`LAUNCHER_ROOTS` 清空也不够，函数还会扫注册表卸载表和所有盘符。
   涉及「全盘发现」的函数，单测要么注入候选来源，要么只测纯判定函数。
