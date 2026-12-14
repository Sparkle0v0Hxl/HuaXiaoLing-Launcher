/*
 * 自动生成，请勿手改。
 *
 * 来源：electron/game-features.js（全项目唯一的「游戏 × 功能」真源）
 * 生成：node scripts/game/gen-caps-snapshot.js
 *
 * 为什么要有这份快照：能力矩阵是静态声明，设计文档 §15.4 要求「caps 走内存、
 * 不产生 IPC 往返」；而渲染层拿不到主进程的 electron/ 模块。
 * 生成脚本保证两边同源，避免「同一份名单散在多处」（曾因漏一处出过事故）。
 */

export const CAPS_SNAPSHOT = {
  "generatedAt": "2026-12-07T15:16:02.545Z",
  "source": "electron/game-features.js",
  "games": [
    {
      "key": "genshin",
      "name": "原神",
      "subtitle": "Genshin Impact",
      "vendor": "mihoyo",
      "accent": "#7dd3c7",
      "login": {
        "provider": "miyoushe",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "starrail",
      "name": "崩坏：星穹铁道",
      "subtitle": "Honkai: Star Rail",
      "vendor": "mihoyo",
      "accent": "#b49bff",
      "login": {
        "provider": "miyoushe",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "zzz",
      "name": "绝区零",
      "subtitle": "Zenless Zone Zero",
      "vendor": "mihoyo",
      "accent": "#ffb347",
      "login": {
        "provider": "miyoushe",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "hyg",
      "name": "星布谷地",
      "subtitle": "Petit Planet",
      "vendor": "mihoyo",
      "accent": "#ffcf76",
      "login": null
    },
    {
      "key": "bh3",
      "name": "崩坏3",
      "subtitle": "Honkai Impact 3rd",
      "vendor": "mihoyo",
      "accent": "#7db2ff",
      "login": {
        "provider": "miyoushe",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "endfield",
      "name": "明日方舟：终末地",
      "subtitle": "Arknights: Endfield",
      "vendor": "hypergryph",
      "accent": "#f0c674",
      "login": {
        "provider": "hypergryph",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "arknights",
      "name": "明日方舟",
      "subtitle": "Arknights",
      "vendor": "hypergryph",
      "accent": "#c9d1d9",
      "login": {
        "provider": "hypergryph",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "neverness",
      "name": "异环",
      "subtitle": "Neverness to Everness",
      "vendor": "perfectworld",
      "accent": "#89c2a8",
      "login": {
        "provider": "perfectworld",
        "methods": [
          "password"
        ]
      }
    },
    {
      "key": "wutheringwaves",
      "name": "鸣潮",
      "subtitle": "Wuthering Waves",
      "vendor": "kuro",
      "accent": "#4fc3d9",
      "login": {
        "provider": "kuro",
        "methods": [
          "qrcode",
          "sms",
          "password"
        ]
      }
    },
    {
      "key": "azurpromilia",
      "name": "蓝色星原：旅谣",
      "subtitle": "Azur Promilia",
      "vendor": "manjuu",
      "accent": "#5fc7e8",
      "login": null
    }
  ],
  "matrix": {
    "genshin": [
      "daily-note",
      "gacha",
      "abyss",
      "theater",
      "stygian",
      "play-time",
      "screenshot",
      "graphics",
      "install-manager",
      "notice"
    ],
    "starrail": [
      "daily-note",
      "gacha",
      "forgotten-hall",
      "pure-fiction",
      "apocalyptic-shadow",
      "simulated-universe",
      "play-time",
      "screenshot",
      "graphics",
      "install-manager",
      "notice"
    ],
    "zzz": [
      "daily-note",
      "gacha",
      "shiyu-defense",
      "deadly-assault",
      "play-time",
      "screenshot",
      "graphics",
      "install-manager",
      "notice"
    ],
    "bh3": [
      "daily-note",
      "ultra-endless",
      "battle-field",
      "play-time",
      "screenshot",
      "graphics",
      "install-manager",
      "notice"
    ],
    "hyg": [
      "play-time",
      "screenshot",
      "install-manager",
      "notice"
    ],
    "endfield": [
      "daily-note",
      "gacha",
      "war-echoes",
      "play-time",
      "screenshot",
      "install-manager",
      "notice"
    ],
    "neverness": [
      "gacha",
      "play-time",
      "screenshot",
      "install-manager",
      "notice"
    ],
    "arknights": [
      "play-time",
      "screenshot",
      "install-manager",
      "notice"
    ],
    "wutheringwaves": [
      "gacha",
      "play-time",
      "screenshot",
      "install-manager",
      "notice"
    ],
    "azurpromilia": [
      "play-time",
      "screenshot",
      "notice"
    ]
  }
};

export default CAPS_SNAPSHOT;
