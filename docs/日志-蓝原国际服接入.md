# 蓝原国际服接入（自主执行）

用户 m20095 授权：国际服与官服启动器若不能共用，则提示用户需要国际服启动器、由我代下载，下载后定位到国际服启动器，做与官服启动器相同的托管启动。用户已睡觉，要求写日志、列任务清单，压缩上下文前必须先写日志。

## 已完成的前置（只读分析）

见 `docs/日志-蓝原国际服差异量化.md`。要点：
- 国际服官方启动器安装包已下载：`H:\deepseek-harness\default-workspace\_azur-intl\setup_TC_1022.exe`（190,939,688 字节，1.0.2.2 TC）
- 包内 `res/app_config.dat`（192 字节）用包内自带 `napi-cutils` 解密得：launcherId `1a3ee4447516436a9ec4b5d1ec1635e2`、gameId `43`、appId `434`、channelCode `C500`
- 官方接口域：`https://api-grp-rgn1.jimi-global.com`
- 已取到国际服完整文件清单：40,753 个文件 / 82.31 GB
- 与国服比对：路径+MD5 相同 32,323 个（51.00 GB，可硬链接）；需独立下载 8,430 条（31.31 GB）；需删除 8,067 条

## 关键判断：启动器能否共用

实测两套启动器目录同构（21 个同名文件），但**内容不同**：

| | 官服 | B服 | 国际服 |
| --- | --- | --- | --- |
| launcher.exe 版本 | 1.0.1.1 | 1.0.2.3 | 1.0.2.2 |
| launcher.exe 大小 | 211,137,128 | 211,132,008 | 211,137,064 |
| resources/app.asar | 29,420,674 | 29,422,438 | 29,419,302 |
| res/app_config.dat | 192 B | 368 B | 192 B |

asar 内 234 个文件，国际服与官服各 7 个 Next.js 构建产物不同（哈希不同），`main.js` 也不同。国际服的接口域是 `jimi-global.com`，国服是 `manjuu.com`。

**结论：不能共用一套启动器目录。** 国际服必须用自己那一份启动器（含自己的 asar 与 app_config.dat）。这与 B服 的做法一致 —— 花筱灵现在也是每个渠道一个独立启动器目录，靠 `azur-channel.js` 识别 channelCode。

## 执行计划（任务清单）

1. 解包国际服安装包 → 落地为独立启动器目录 `H:\AzurPromilia global\1.0.2.2`
2. 代码：`azur-channel.js` 的 `KNOWN_CHANNELS` 加 `C500`；`INSTALLER_URLS` 填 C500 官方地址
3. 代码：`azur-channel-files.js` 的 `channelCodeOf` 加 `global → C500`；放开 `code !== 'C001'` 的提前返回；补 `CDN_PREFIX.C500`；`quickReady` 按渠道分表
4. 代码：`runtime.js` 给 `AzurPromilia_Data/StreamingAssets/.res` 加 `.r` 配对白名单，否则 50.65 GB 会被拷贝而非链接
5. 下载 31.31 GB 差异文件到国际服运行时（以官服为源硬链接 51 GB）
6. 同步运行副本 + 逐字节校验
7. 实机验收：切到国际服 → 启动 → 核对进程与登录渠道

## 进行中记录

（按步骤追加）
