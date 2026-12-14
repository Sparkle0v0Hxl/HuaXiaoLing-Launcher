# 蓝色星原官方启动器识别修复（2026-11-30）

## 用户诉求

- **m16389**：「还有蓝色星原，别的用户根本识别不到官方启动器」
- **m16396**：「识别到了也打不开」（后续纠正：**根本没成功识别**）
- **m16415**：「你就只有这么点盘符吗？我甚至 Y 盘都见过」——指出盘符范围不该固定
- **m16420**：「别的也不一定是这个名啊，你为啥要识别目录名，什么大毛病？就不能只识别 exe 吗？」
- **m16425**：「别人各种盘符，各种目录名，你这识别方式，还不是一样要出大问题」
- **m16431**：「然后你也得识别到是蓝原的才行吧，别的游戏也叫这个名呢？」
- **m16432**：「你这想法还是不对啊，为啥一定要想着靠目录靠名字识别」

## 根因

原 `azur-launcher.js` 的 `findLauncherForChannel` 启动器发现逻辑有三层缺陷：

1. **盘符硬编码**：`LAUNCHER_ROOTS` 只列了 H/C/D/E 四个盘的固定路径，漏了 Y/Z 等盘。
2. **只扫一级子目录**：扫描逻辑只检查 `<root>\launcher.exe` 和 `<root>\*\launcher.exe`（一级子目录），真实安装是 `H:\AzurPromilia\1.0.1.1\launcher.exe`（二级子目录），识别不到。
3. **靠目录名匹配**：扫描子目录时用 `/azurpromilia/i` 匹配目录名，目录名不叫 azurpromilia 就漏；且靠 `launcher.exe` 文件名识别，别的游戏也叫 launcher.exe，会误判。

## 修复

`electron/azur-launcher.js` 的启动器发现逻辑改为：

1. **动态获取所有逻辑盘**：`listLogicalDrives()` 用 PowerShell 查 `Win32_LogicalDisk DriveType=3`，不硬编码盘符。
2. **递归遍历**：`discoverLauncherDirs()` 递归所有逻辑盘，深度限制 6 层（`MAX_DEPTH`），跳过明显无关的系统/依赖目录（`SKIP_DIRS`）控制开销。
3. **靠蓝色星原独有文件识别**：**不靠目录名、不靠 launcher.exe 文件名**，而是靠蓝色星原**独有**的 `res/app_config.dat`（加密渠道身份文件，只有官方安装写入，别的游戏不存在）来识别。找到含 `res/app_config.dat` 的目录，确认里面有 `launcher.exe`，即为启动器目录。
4. `findLauncherForChannel` 的候选收集改用 `discoverLauncherDirs()`，精确路径 `LAUNCHER_ROOTS` 仍优先（顺序在前）。

## 验证

- `node --check electron/azur-launcher.js` exit=0。
- 实际 require 调用 `findLauncherForChannel('')`：识别到本机真实安装 **`H:\AzurPromilia\1.0.1.1\launcher.exe`**（含 `res/app_config.dat` + `launcher.exe`，二级子目录，修复前识别不到）。
- 临时构造含 `res/app_config.dat` + `launcher.exe` 的测试目录，识别逻辑正确覆盖，测试目录已清理。

## 同步

- `sync-runtime-asar.js` 运行副本同步成功（exit 0）。
- 逐字节校验 `azur-launcher.js` 源码与 asar **SAME**（sha cf13f16e3220414d）。

## 踩坑

- `azur-launcher.js` 是 CRLF 换行，`edit` 工具对 CRLF 文本替换不稳定，改用按行号 splice 的脚本方式；脚本里 `split`/`join` 要用真正的 `'\r\n'` 而非字面量 `'\\r\\n'`。
- 正则匹配含反斜杠的路径时，`\\` 转义层级容易错，改用行号查找更可靠。
