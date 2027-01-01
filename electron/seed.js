'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const { app } = require('electron');

// 2.4.0 合并：新增明日方舟 / 崩坏3 两个内置游戏，种子版本随之升到 7，
// 老存档会在下一次 ensureSeedData 时补齐这两个条目和它们的渠道行。
// v8：新增鸣潮（官服/B服/国际服三渠道）。老存档升级后由 ensureSeedData 补齐。
// v9：鸣潮渠道表加 WeGame 行（转换功能的渠道目标）。老存档补渠道行走 :858 的缺失渠道逻辑。
// v10：新增蓝色星原（官服/B服）。v9 之前就装过的存档里没有这个条目，启动页也就没有它的卡片和
//      「官方启动器」按钮；升到 10 让 ensureSeedData 把它们补齐。
// v11：蓝色星原加 B服 / 国际服两条渠道行（2026-11-26 官方已开放，用户确认）。
//      老存档补渠道行走下面「缺失渠道」那段逻辑，不会动用户已配好的官服行。
// v12：新增星布谷地（Petit Planet，hyg，2026-12-02 接入，12-04 上线）。
//      必须升版本：ensureSeedData 开头有 `seedVersion >= SEED_VERSION 就 return` 的闸门，
//      不升的话老存档永远走不到「补齐缺失内置游戏」那一段 —— 表现就是「代码明明接入了，
//      界面上却完全没有这款游戏」（实测老存档 seedVersion=11、games 里 9 款、缺 hyg）。
const SEED_VERSION = 14; // 14：2026-12-13 白银之城加 B服 / 国际服渠道

const GENSHIN = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#0a2b31"/><stop offset=".48" stop-color="#15525a"/><stop offset="1" stop-color="#07181d"/>
    </linearGradient>
    <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#fff4cf"/><stop offset=".55" stop-color="#f4d99a"/><stop offset="1" stop-color="#d8a95d"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#07181d" stop-opacity="0"/><stop offset=".7" stop-color="#07181d" stop-opacity=".86"/><stop offset="1" stop-color="#07181d"/>
    </linearGradient>
    <filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="24"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#sky)"/>
  <circle cx="300" cy="270" r="150" fill="#8fe6d5" opacity=".13" filter="url(#blur)"/>
  <circle cx="300" cy="270" r="78" fill="url(#sun)" opacity=".9"/>
  <circle cx="300" cy="270" r="118" fill="none" stroke="#d8f4e8" stroke-width="1" opacity=".3"/>
  <g opacity=".85">
    <path d="M-40 545 C 80 455, 150 505, 245 440 L 330 510 L 430 455 C 510 500, 570 480, 650 540 L 650 640 L -40 640 Z" fill="#0b3037"/>
    <path d="M20 600 C 120 520, 220 570, 310 505 L 420 585 L 520 520 C 570 550, 610 545, 650 570 L 650 700 L 20 700 Z" fill="#081f24"/>
  </g>
  <g fill="none" stroke="#d6fff1" stroke-linecap="round">
    <path d="M96 360 C 170 300, 208 380, 285 330" stroke-width="1.6" opacity=".5"/>
    <path d="M320 410 C 390 360, 430 430, 510 372" stroke-width="1.2" opacity=".35"/>
    <path d="M150 248 C 210 208, 240 260, 296 228" stroke-width="1" opacity=".3"/>
  </g>
  <g fill="#eafff8">
    <circle cx="120" cy="150" r="1.6" opacity=".6"/><circle cx="480" cy="130" r="1.2" opacity=".45"/>
    <circle cx="520" cy="250" r="1.5" opacity=".55"/><circle cx="100" cy="300" r="1" opacity=".35"/>
  </g>
  <g transform="translate(414 150) rotate(18)" fill="#f8e7b0">
    <path d="M0-26c5 14 10 20 26 26C10 7 5 13 0 28-5 13-10 7-26 0-10-6-5-12 0-26Z" opacity=".9"/>
  </g>
  <path d="M0 600 H600 V800 H0 Z" fill="url(#fade)"/>
  <path d="M60 676 H190" stroke="#8fe6d5" stroke-width="2" opacity=".75"/>
</svg>`;

const STARRAIL = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="#0a0a18"/><stop offset=".5" stop-color="#161334"/><stop offset="1" stop-color="#080812"/>
    </linearGradient>
    <linearGradient id="trail" x1="0" y1="0" x2="1" y2=".4">
      <stop stop-color="#b8a4ff" stop-opacity="0"/><stop offset=".4" stop-color="#d8ccff" stop-opacity=".9"/>
      <stop offset=".72" stop-color="#7f6bff" stop-opacity=".6"/><stop offset="1" stop-color="#7f6bff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#080812" stop-opacity="0"/><stop offset=".72" stop-color="#080812" stop-opacity=".86"/><stop offset="1" stop-color="#080812"/>
    </linearGradient>
    <filter id="blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="26"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#bg)"/>
  <circle cx="390" cy="250" r="170" fill="#7f6bff" opacity=".14" filter="url(#blur)"/>
  <circle cx="390" cy="250" r="96" fill="#14102b" stroke="#b9a7ff" stroke-width="1.2" opacity=".85"/>
  <ellipse cx="390" cy="250" rx="160" ry="42" fill="none" stroke="#c9bbff" stroke-width="1" opacity=".38" transform="rotate(-18 390 250)"/>
  <path d="M-80 620 C 110 520, 200 620, 380 500 S 620 430, 700 460" fill="none" stroke="url(#trail)" stroke-width="3" opacity=".9"/>
  <path d="M-80 650 C 110 550, 200 650, 380 530 S 620 460, 700 490" fill="none" stroke="url(#trail)" stroke-width="1" opacity=".4"/>
  <g fill="#efe9ff">
    <circle cx="110" cy="130" r="1.6" opacity=".8"/><circle cx="180" cy="230" r="1" opacity=".5"/>
    <circle cx="500" cy="130" r="1.3" opacity=".6"/><circle cx="540" cy="330" r="1.7" opacity=".7"/>
    <circle cx="80" cy="390" r="1.2" opacity=".45"/><circle cx="250" cy="100" r="1" opacity=".35"/>
    <circle cx="450" cy="430" r="1.1" opacity=".4"/>
  </g>
  <g stroke="#d8ccff" stroke-width=".8" opacity=".28">
    <path d="M390 154v192M294 250h192"/>
    <path d="M322 182l136 136M458 182L322 318"/>
  </g>
  <g transform="translate(150 520) rotate(-12)" fill="#b9a7ff" opacity=".65">
    <rect x="0" y="0" width="58" height="26" rx="5" opacity=".4"/>
    <rect x="72" y="0" width="26" height="26" rx="5" opacity=".25"/>
    <rect x="20" y="36" width="86" height="3" rx="1.5" opacity=".7"/>
  </g>
  <path d="M0 600 H600 V800 H0 Z" fill="url(#fade)"/>
  <path d="M60 676 H190" stroke="#b9a7ff" stroke-width="2" opacity=".8"/>
</svg>`;

const ZZZ = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="#0d0d10"/><stop offset=".55" stop-color="#1b1712"/><stop offset="1" stop-color="#0a0908"/>
    </linearGradient>
    <linearGradient id="glow" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#ffd166"/><stop offset="1" stop-color="#ff7a1a" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#0a0908" stop-opacity="0"/><stop offset=".7" stop-color="#0a0908" stop-opacity=".88"/><stop offset="1" stop-color="#0a0908"/>
    </linearGradient>
    <filter id="blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="24"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#bg)"/>
  <circle cx="310" cy="330" r="170" fill="#ff8a1f" opacity=".18" filter="url(#blur)"/>
  <g transform="rotate(-18 300 330)">
    <rect x="118" y="202" width="364" height="250" rx="14" fill="#111014" stroke="#ffb23e" stroke-width="1.4" opacity=".95"/>
    <rect x="140" y="224" width="320" height="186" rx="7" fill="#1b1712" stroke="#ff9d2e" stroke-width="1" opacity=".7"/>
    <path d="M140 410 L460 224" stroke="#ff7a1a" stroke-width="1" opacity=".32"/>
    <path d="M140 380 L400 224" stroke="#ffd166" stroke-width=".7" opacity=".22"/>
    <circle cx="300" cy="316" r="45" fill="none" stroke="#ffcf5c" stroke-width="2" opacity=".8"/>
    <path d="M272 316h56M300 288v56" stroke="#ffcf5c" stroke-width="1.3" opacity=".55"/>
  </g>
  <g opacity=".5">
    <path d="M0 660 L600 520 L600 548 L0 688 Z" fill="#ff7a1a" opacity=".24"/>
    <path d="M0 705 L600 565 L600 578 L0 718 Z" fill="#ffd166" opacity=".15"/>
  </g>
  <g fill="none" stroke="#ffd166" opacity=".25">
    <path d="M80 0v800M160 0v800M240 0v800M320 0v800M400 0v800M480 0v800M560 0v800" stroke-width=".6"/>
  </g>
  <g fill="#ffe9c4">
    <circle cx="92" cy="150" r="1.4" opacity=".6"/><circle cx="500" cy="120" r="1" opacity=".4"/>
    <circle cx="520" cy="250" r="1.5" opacity=".5"/>
  </g>
  <g fill="#ffcf5c" opacity=".6">
    <rect x="80" y="470" width="7" height="7" transform="rotate(45 83 473)"/>
    <rect x="500" y="420" width="5" height="5" transform="rotate(45 502 422)"/>
    <rect x="460" y="640" width="8" height="8" transform="rotate(45 464 644)"/>
  </g>
  <path d="M0 604 H600 V800 H0 Z" fill="url(#fade)"/>
  <path d="M60 676 H190" stroke="#ffb23e" stroke-width="2" opacity=".85"/>
</svg>`;

const ENDFIELD = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="#0b0e09"/><stop offset=".52" stop-color="#1a2011"/><stop offset="1" stop-color="#090b07"/>
    </linearGradient>
    <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#eef7a6"/><stop offset=".6" stop-color="#d7e36b"/><stop offset="1" stop-color="#97a93d"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#090b07" stop-opacity="0"/><stop offset=".7" stop-color="#090b07" stop-opacity=".86"/><stop offset="1" stop-color="#090b07"/>
    </linearGradient>
    <filter id="glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="28"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#bg)"/>
  <circle cx="390" cy="260" r="150" fill="#d7e36b" opacity=".12" filter="url(#glow)"/>
  <circle cx="390" cy="260" r="82" fill="url(#sun)" opacity=".92"/>
  <circle cx="390" cy="260" r="120" fill="none" stroke="#e9f3a2" stroke-width="1" opacity=".3"/>
  <ellipse cx="390" cy="260" rx="190" ry="48" fill="none" stroke="#d7e36b" stroke-width=".9" opacity=".34" transform="rotate(-20 390 260)"/>
  <g opacity=".9">
    <path d="M-30 610 L170 470 L290 560 L450 430 L630 570 L630 700 L-30 700 Z" fill="#080a06"/>
    <path d="M-30 650 L140 540 L280 620 L430 500 L630 620 L630 760 L-30 760 Z" fill="#0d1108"/>
  </g>
  <g fill="none" stroke="#d7e36b" opacity=".42">
    <path d="M88 300v250M88 300h80M168 300v150M168 450h54M222 450v-90h46M268 360h70" stroke-width="2"/>
    <path d="M88 550h150M238 550v-44h64M302 506h54" stroke-width="1.2" opacity=".65"/>
    <circle cx="386" cy="360" r="10" stroke-width="1.5"/>
    <circle cx="386" cy="360" r="22" stroke-width="1" opacity=".5"/>
  </g>
  <g fill="#d7e36b" opacity=".8">
    <rect x="80" y="232" width="46" height="3" rx="1.5"/>
    <rect x="80" y="242" width="24" height="3" rx="1.5" opacity=".55"/>
  </g>
  <g opacity=".28" stroke="#eef7a6">
    <path d="M0 720 L600 540" stroke-width="1"/>
    <path d="M0 748 L600 568" stroke-width=".8"/>
    <path d="M0 692 L600 512" stroke-width=".6"/>
  </g>
  <g fill="#eef7a6">
    <circle cx="110" cy="140" r="1.7" opacity=".65"/><circle cx="500" cy="120" r="1.2" opacity=".4"/>
    <circle cx="530" cy="360" r="1.4" opacity=".5"/><circle cx="70" cy="400" r="1" opacity=".35"/>
  </g>
  <path d="M0 600 H600 V800 H0 Z" fill="url(#fade)"/>
  <path d="M60 676 H190" stroke="#d7e36b" stroke-width="2" opacity=".85"/>
</svg>`;

const NTE = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675">
  <defs>
    <linearGradient id="nte-sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#08111f"/>
      <stop offset=".55" stop-color="#10283d"/>
      <stop offset="1" stop-color="#061018"/>
    </linearGradient>
    <linearGradient id="nte-glow" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#67d7ff" stop-opacity="0"/>
      <stop offset=".5" stop-color="#67d7ff" stop-opacity=".85"/>
      <stop offset="1" stop-color="#f4b8ff" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="nte-fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#061018" stop-opacity="0"/>
      <stop offset="1" stop-color="#061018" stop-opacity=".85"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="675" fill="url(#nte-sky)"/>
  <circle cx="885" cy="150" r="62" fill="#dff8ff" opacity=".14"/>
  <circle cx="885" cy="150" r="32" fill="#eafcff" opacity=".72"/>
  <g fill="#0b1a29" stroke="#67d7ff" stroke-opacity=".18">
    <path d="M0 470h90v205H0zM110 430h58v245h-58zM180 500h74v175h-74zM270 390h52v285h-52zM335 460h96v215h-96zM445 420h44v255h-44zM505 360h70v315h-70zM590 450h84v225h-84zM690 330h58v345h-58zM760 470h105v205H760zM880 400h72v275h-72zM965 450h88v225h-88zM1065 380h72v295h-72zM1150 460h50v215h-50z"/>
  </g>
  <g fill="#67d7ff" opacity=".55">
    <rect x="125" y="455" width="24" height="4"/><rect x="125" y="470" width="36" height="3"/>
    <rect x="292" y="420" width="20" height="3"/><rect x="292" y="434" width="30" height="3"/>
    <rect x="525" y="392" width="28" height="3"/><rect x="525" y="407" width="18" height="3"/>
    <rect x="706" y="360" width="22" height="3"/><rect x="706" y="376" width="34" height="3"/>
    <rect x="985" y="480" width="28" height="3"/><rect x="985" y="496" width="18" height="3"/>
  </g>
  <path d="M0 520 C240 470 420 560 650 515 S980 430 1200 492" fill="none" stroke="url(#nte-glow)" stroke-width="2"/>
  <path d="M0 548 C300 500 520 590 760 540 S1030 470 1200 522" fill="none" stroke="url(#nte-glow)" stroke-width="1" opacity=".6"/>
  <g fill="#f4b8ff" opacity=".5">
    <circle cx="210" cy="150" r="1.6"/><circle cx="580" cy="90" r="1.2"/><circle cx="1050" cy="190" r="1.4"/>
    <circle cx="760" cy="220" r="1"/><circle cx="340" cy="250" r="1.2"/>
  </g>
  <path d="M0 540 H1200 V675 H0 Z" fill="url(#nte-fade)"/>
  <path d="M78 604 H236" stroke="#67d7ff" stroke-width="2" opacity=".8"/>
  <path d="M78 618 H176" stroke="#f4b8ff" stroke-width="1" opacity=".55"/>
</svg>`;

/*
 * 明日方舟：黑底 + 银白三角标识 + 红蓝双色细线。
 * 用罗德岛式的几何切割感代替原画，和其余内置封面保持同一套视觉语言。
 * （2.4.0 合并自对方开发分支的 seed.js）
 */
const ARKNIGHTS = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="ak-bg" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="#0b0d12"/><stop offset=".52" stop-color="#15181f"/><stop offset="1" stop-color="#07080b"/>
    </linearGradient>
    <linearGradient id="ak-fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#07080b" stop-opacity="0"/><stop offset=".72" stop-color="#07080b" stop-opacity=".88"/><stop offset="1" stop-color="#07080b"/>
    </linearGradient>
    <linearGradient id="ak-steel" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#f4f7fb"/><stop offset="1" stop-color="#9fb0c6"/>
    </linearGradient>
    <linearGradient id="ak-red" x1="0" y1="0" x2="1" y2="0">
      <stop stop-color="#ff4d5a" stop-opacity="0"/><stop offset=".5" stop-color="#ff4d5a" stop-opacity=".9"/><stop offset="1" stop-color="#ff4d5a" stop-opacity="0"/>
    </linearGradient>
    <filter id="ak-blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="26"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#ak-bg)"/>
  <circle cx="300" cy="300" r="185" fill="#9fb0c6" opacity=".1" filter="url(#ak-blur)"/>
  <g stroke="#c9d1d9" stroke-width=".6" opacity=".12">
    <path d="M0 120h600M0 200h600M0 280h600M0 360h600M0 440h600M0 520h600"/>
    <path d="M120 0v560M240 0v560M360 0v560M480 0v560"/>
  </g>
  <g transform="translate(300 300)">
    <path d="M0-150 L130 75 L0 25 L-130 75 Z" fill="url(#ak-steel)" opacity=".92"/>
    <path d="M0-96 L84 48 L0 16 L-84 48 Z" fill="#15181f"/>
    <path d="M0-150 L130 75 L0 25 Z" fill="#0b0d12" opacity=".28"/>
  </g>
  <path d="M-20 470 H620" stroke="url(#ak-red)" stroke-width="2"/>
  <path d="M-20 486 H620" stroke="#4d8bff" stroke-width="1" opacity=".45"/>
  <g fill="#e8eef7">
    <circle cx="96" cy="128" r="1.6" opacity=".6"/><circle cx="512" cy="112" r="1.2" opacity=".45"/>
    <circle cx="540" cy="392" r="1.5" opacity=".5"/><circle cx="82" cy="420" r="1" opacity=".35"/>
  </g>
  <g fill="#c9d1d9" opacity=".5">
    <rect x="468" y="196" width="6" height="6" transform="rotate(45 471 199)"/>
    <rect x="120" y="520" width="5" height="5" transform="rotate(45 122 522)"/>
  </g>
  <path d="M0 600 H600 V800 H0 Z" fill="url(#ak-fade)"/>
  <path d="M60 676 H190" stroke="#c9d1d9" stroke-width="2" opacity=".8"/>
</svg>`;

/*
 * 崩坏3：深海蓝紫底 + 银蓝「崩坏结晶」棱面 + 赤色裂隙细线。
 * 和其余内置封面同一套几何语言：用晶体切割感代替原画。
 * （2.4.0 合并自对方开发分支的 seed.js）
 */
const BH3 = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="bh-bg" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="#080b18"/><stop offset=".5" stop-color="#111a33"/><stop offset="1" stop-color="#05070f"/>
    </linearGradient>
    <linearGradient id="bh-fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#05070f" stop-opacity="0"/><stop offset=".72" stop-color="#05070f" stop-opacity=".88"/><stop offset="1" stop-color="#05070f"/>
    </linearGradient>
    <linearGradient id="bh-crystal" x1="0" y1="0" x2=".4" y2="1">
      <stop stop-color="#eaf3ff"/><stop offset=".55" stop-color="#8fb8ff"/><stop offset="1" stop-color="#3d6fd6"/>
    </linearGradient>
    <linearGradient id="bh-crack" x1="0" y1="0" x2="1" y2="0">
      <stop stop-color="#ff4d5a" stop-opacity="0"/><stop offset=".5" stop-color="#ff4d5a" stop-opacity=".92"/><stop offset="1" stop-color="#ff4d5a" stop-opacity="0"/>
    </linearGradient>
    <filter id="bh-blur" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="28"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#bh-bg)"/>
  <ellipse cx="300" cy="320" rx="200" ry="190" fill="#6f9dff" opacity=".16" filter="url(#bh-blur)"/>
  <ellipse cx="300" cy="320" rx="120" ry="120" fill="#ff4d5a" opacity=".07" filter="url(#bh-blur)"/>
  <g stroke="#9cc0ff" stroke-width=".6" opacity=".1">
    <path d="M0 140h600M0 230h600M0 320h600M0 410h600M0 500h600"/>
    <path d="M110 0v600M220 0v600M330 0v600M440 0v600M550 0v600"/>
  </g>
  <!-- 崩坏结晶：八面体棱面 -->
  <g transform="translate(300 310)">
    <path d="M0-190 L118-38 L0 128 L-118-38 Z" fill="url(#bh-crystal)" opacity=".9"/>
    <path d="M0-190 L118-38 L0 128 Z" fill="#ffffff" opacity=".14"/>
    <path d="M0-190 L-118-38 L0 128 Z" fill="#2a4a99" opacity=".3"/>
    <path d="M0-190 L0 128" stroke="#dbe9ff" stroke-width="1.2" opacity=".55"/>
    <path d="M-118-38 L118-38" stroke="#dbe9ff" stroke-width="1.2" opacity=".4"/>
    <path d="M0-190 L0 360" stroke="#9cc0ff" stroke-width="1" opacity=".22"/>
  </g>
  <!-- 赤色裂隙 -->
  <path d="M-20 250 L150 330 L118 372 L300 430 L268 470 L560 520" fill="none" stroke="url(#bh-crack)" stroke-width="2.4"/>
  <path d="M-20 292 L120 366 L92 404 L250 458 L222 496 L540 556" fill="none" stroke="url(#bh-crack)" stroke-width="1" opacity=".55"/>
  <g fill="#eaf3ff" opacity=".5">
    <circle cx="150" cy="132" r="1.7"/><circle cx="452" cy="196" r="1.3"/><circle cx="392" cy="96" r="1"/>
    <circle cx="228" cy="486" r="1.2"/><circle cx="500" cy="386" r="1.1"/>
  </g>
</svg>`;

/*
 * 星布谷地（Petit Planet）种子封面（2026-12-02 随适配加入）。
 *
 * 和其它内置封面同一套路：600x800 竖版占位图，等官方横版主视觉（covers/official-*-clean3）
 * 通过 getAllGameBasicInfo 的 hyg_cn 类目拿到后会被顶掉（见 main.js 的 BACKGROUND_CATEGORIES）。
 * 风格按游戏自己的调性来：暖沙色天空 + 谷地弧线 + 一颗悬挂的星，不用米家那套蓝紫。
 */
const HYG = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
  <defs>
    <linearGradient id="hy-bg" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#1a2233"/><stop offset=".45" stop-color="#31405c"/><stop offset="1" stop-color="#121722"/>
    </linearGradient>
    <linearGradient id="hy-hill-a" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#5c7fa8"/><stop offset="1" stop-color="#2c3f5c"/>
    </linearGradient>
    <linearGradient id="hy-hill-b" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#3f5c80"/><stop offset="1" stop-color="#1f2d42"/>
    </linearGradient>
    <linearGradient id="hy-hill-c" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#2a3a52"/><stop offset="1" stop-color="#141c2a"/>
    </linearGradient>
    <linearGradient id="hy-fade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#121722" stop-opacity="0"/><stop offset=".7" stop-color="#121722" stop-opacity=".9"/><stop offset="1" stop-color="#121722"/>
    </linearGradient>
    <radialGradient id="hy-star" cx=".5" cy=".5" r=".5">
      <stop stop-color="#ffe9b8"/><stop offset=".55" stop-color="#ffcf76"/><stop offset="1" stop-color="#ffcf76" stop-opacity="0"/>
    </radialGradient>
    <filter id="hy-glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="26"/></filter>
  </defs>
  <rect width="600" height="800" fill="url(#hy-bg)"/>
  <ellipse cx="300" cy="250" rx="210" ry="150" fill="#8fb4e0" opacity=".14" filter="url(#hy-glow)"/>
  <g fill="#eaf2ff">
    <circle cx="92" cy="96" r="1.8" opacity=".7"/><circle cx="470" cy="70" r="1.3" opacity=".55"/>
    <circle cx="522" cy="182" r="1.6" opacity=".6"/><circle cx="166" cy="196" r="1.1" opacity=".5"/>
    <circle cx="380" cy="140" r="1" opacity=".45"/><circle cx="248" cy="62" r="1.2" opacity=".5"/>
    <circle cx="60" cy="248" r="1" opacity=".4"/><circle cx="546" cy="300" r="1.4" opacity=".45"/>
  </g>
  <!-- 悬挂的星 -->
  <circle cx="300" cy="252" r="62" fill="url(#hy-star)" opacity=".5"/>
  <path d="M300 190 L304.6 240.4 L355 245 L304.6 249.6 L300 300 L295.4 249.6 L245 245 L295.4 240.4 Z" fill="#fff4d6"/>
  <path d="M300 214 L302.8 242.2 L331 245 L302.8 247.8 L300 276 L297.2 247.8 L269 245 L297.2 242.2 Z" fill="#ffe9b8" opacity=".85"/>
  <!-- 谷地三层弧线：后景浅、前景深 -->
  <path d="M-20 470 Q150 372 320 452 T620 436 L620 800 L-20 800 Z" fill="url(#hy-hill-a)" opacity=".78"/>
  <path d="M-20 552 Q170 470 340 542 T620 522 L620 800 L-20 800 Z" fill="url(#hy-hill-b)" opacity=".9"/>
  <path d="M-20 646 Q190 578 360 640 T620 616 L620 800 L-20 800 Z" fill="url(#hy-hill-c)"/>
  <rect y="520" width="600" height="280" fill="url(#hy-fade)"/>
  <!-- 谷地里的灯火 -->
  <g fill="#ffdca8">
    <circle cx="150" cy="612" r="2.4" opacity=".85"/><circle cx="232" cy="586" r="1.8" opacity=".7"/>
    <circle cx="392" cy="600" r="2.1" opacity=".8"/><circle cx="470" cy="628" r="1.6" opacity=".6"/>
    <circle cx="300" cy="646" r="2.6" opacity=".9"/>
  </g>
</svg>`;


const COVERS = {
  'builtin-genshin.svg': GENSHIN,
  'builtin-starrail.svg': STARRAIL,
  'builtin-zzz.svg': ZZZ,
  'builtin-endfield.svg': ENDFIELD,
  'builtin-neverness.svg': NTE,
  // 2.4.0 合并：明日方舟 / 崩坏3 的内置封面（对方分支同样用 SVG 种子封面）
  'builtin-arknights.svg': ARKNIGHTS,
  'builtin-bh3.svg': BH3,
  // 2026-12-02：星布谷地（种子封面；官方横版图由 getAllGameBasicInfo 的 hyg_cn 类目补齐）
  'builtin-hyg.svg': HYG,
};

const BUILTIN_GAMES = [
  {
    id: 'builtin-genshin',
    builtinKey: 'genshin',
    builtin: true,
    name: '原神',
    subtitle: 'Genshin Impact',
    description: '在提瓦特大陆上旅行，遇见不同的风景与人。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['开放世界', '冒险'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-genshin.svg',
    // 启动页背景直接用官方原图（2026-12-05 起去字链下线）：
    // 以前随包内置一张 official-genshin-clean3.png（把左上角烧录标题模糊掉），
    // 但那张图整个画面都被盒式模糊羽化过，用户明确要求「换图会打模糊，去掉」。
    // 官方图左边的标题由 .start-shade 压暗遮住，不需要再擦。
    startCover: 'covers/official-genshin.webp',
    accent: '#7dd3c7',
    favorite: true,
    demo: false,
    siteUrl: 'https://ys.mihoyo.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 12).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    id: 'builtin-starrail',
    builtinKey: 'starrail',
    builtin: true,
    name: '崩坏：星穹铁道',
    subtitle: 'Honkai: Star Rail',
    description: '登上星穹列车，沿着银河的轨迹前往下一站。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['回合制', '银河'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-starrail.svg',
    // 星铁官方版本图本来就没有烧录文字，直接用它：清晰、不需要去字。
    // （以前这里没写 startCover，启动时会被去字流程误擦一遍，把立绘的脸刮花）
    startCover: 'covers/official-starrail.webp',
    accent: '#b49bff',
    favorite: false,
    demo: false,
    siteUrl: 'https://sr.mihoyo.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 11).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    id: 'builtin-zzz',
    builtinKey: 'zzz',
    builtin: true,
    name: '绝区零',
    subtitle: 'Zenless Zone Zero',
    description: '在新艾利都的街头，用一次干脆的连携解决空洞里的麻烦。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['动作', '都市'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-zzz.svg',
    // 绝区零同理：官方图本身干净，用原图，避免被去字流程重画一遍。
    startCover: 'covers/official-zzz.webp',
    accent: '#ffb347',
    favorite: false,
    demo: false,
    siteUrl: 'https://zzz.mihoyo.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 10).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    id: 'builtin-neverness',
    builtinKey: 'neverness',
    builtin: true,
    name: '异环',
    subtitle: 'Neverness to Everness',
    description: '在海特洛市的霓虹与异象之间穿梭，和伙伴一起处理这座城市里的超自然麻烦。',
    version: '1.5',
    versionName: '1.5',
    tags: ['都市', '超自然', '开放世界'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/official-neverness.jpg',
    coverUrl: 'https://yh.wanmei.com/images/cover261217/box3Slide1.jpg',
    accent: '#67d7ff',
    favorite: false,
    demo: false,
    siteUrl: 'https://yh.wanmei.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 9).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    id: 'builtin-endfield',
    builtinKey: 'endfield',
    builtin: true,
    name: '明日方舟：终末地',
    subtitle: 'Arknights: Endfield',
    description: '在塔卫二的荒原上建立基地、调度干员，把工业产线一路铺向未知的边界。',
    version: '',
    tags: ['策略', '工业', '探索'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-endfield.svg',
    accent: '#d7e36b',
    favorite: false,
    demo: false,
    siteUrl: 'https://endfield.hypergryph.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 9).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    /*
     * 明日方舟 PC 端（2.4.0 合并自对方分支）：和终末地共用鹰角启动器（GRYPHLINK），
     * 但游戏本体独立安装，默认在 <盘>\Arknights，入口 Arknights.exe。
     * 渠道比米哈游多一个 B服（bilibili 渠道的鹰角启动器）和国际服三区域 / 台服，
     * 见 channelsFor() 与 ARKNIGHTS_CHANNELS。
     * 适配说明：对方条目 cover 写的是 builtin-arknights.jpg，但对方分支里并不存在
     * 该 jpg 资产（对方 COVERS 注册的也是 SVG），这里按我方种子封面机制改成 .svg。
     */
    id: 'builtin-arknights',
    builtinKey: 'arknights',
    builtin: true,
    name: '明日方舟',
    subtitle: 'Arknights',
    description: '罗德岛的干员部署在泰拉的每一处战场，守住这条通往明天的防线。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['策略', '塔防', '剧情'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-arknights.svg',
    accent: '#c9d1d9',
    favorite: false,
    demo: false,
    siteUrl: 'https://ak.hypergryph.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 8).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    /*
     * 崩坏3（2.4.0 合并自对方分支）：米家同构渠道（官服 / B服 / 国际服），
     * 无公开公告接口，启动页显示「暂无公告」是预期行为。
     * cover 同上适配为 .svg。
     */
    id: 'builtin-bh3',
    builtinKey: 'bh3',
    builtin: true,
    name: '崩坏3',
    subtitle: 'Honkai Impact 3rd',
    description: '为世界上所有的美好而战。女武神在崩坏的阴影下守卫人类的明天。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['动作', '科幻', '剧情'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-bh3.svg',
    accent: '#7fb2ff',
    favorite: false,
    demo: false,
    siteUrl: 'https://bh3.mihoyo.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 7).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    /*
     * 鸣潮（2026-11-11 接入库洛官方协议）：官服 / B服 / 国际服三渠道。
     * 官服 ↔ B服 内容 99.24% 相同，硬链接切服只下约 1.3GiB 差异件；
     * 国际服与国服内容几乎完全不同，只支持直接下载，不做硬链接互切。
     */
    id: 'builtin-wutheringwaves',
    builtinKey: 'wutheringwaves',
    builtin: true,
    name: '鸣潮',
    subtitle: 'Wuthering Waves',
    description: '在荒芜与机械共存的末世世界醒来，用声骸与共鸣的力量夺回失落的记忆。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['动作', '开放世界', '剧情'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-wutheringwaves.svg',
    accent: '#9fd8ff',
    favorite: false,
    demo: false,
    siteUrl: 'https://www.kurogames.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 6).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    /*
     * 蓝色星原：旅谣（2026-11-26 接入）。
     *
     * 官方名称「蓝色星原：旅谣」，开发商 上海蛮奈网络科技（Manjuu）。
     * 关键约束（实测确认，和终末地同类）：
     *   · 游戏进程的父进程必须是官方 launcher.exe（实测确认），否则触发 ACE
     *     「安全组件发生异常」；ACE 还拒绝外部 OpenProcess（OPEN_FAILED:5）
     *   · 所以不做「直接启动游戏」，走官方启动器托管（electron/azur-launcher.js）
     *   · launcher.exe 的清单是 highestAvailable → 必须提权才能启动（EACCES 实测过）
     *
     * 游戏本体默认在 <盘>\AzurPromilia_Game，主程序 AzurPromilia.exe（asInvoker）。
     * 官方启动器默认在 <盘>\AzurPromilia\<版本号>\launcher.exe。
     */
    id: 'builtin-azurpromilia',
    builtinKey: 'azurpromilia',
    builtin: true,
    name: '蓝色星原：旅谣',
    subtitle: 'Azur Promilia',
    description: '在澜汐大陆的云海与浮岛之间航行，与旅伴一起改写这片天地的命运。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['开放世界', '冒险', '幻想'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/official-azurpromilia.jpg',
    /*
     * 蓝原没有米哈游那套 getAllGameBasicInfo 接口，BACKGROUND_CATEGORIES 里也没有它，
     * 所以「官方横版封面」这条自动链路走不到（其他游戏是靠它拿到官方主视觉的）。
     * 这里直接把官网挖到的 3840x2160 主视觉当封面用。
     *
     * 2026-12-05 去字链下线后不再需要 -clean3 后缀（那张图本来就是没文字的官方原图，
     * 当初只是为了通过 main.js 里「不带 clean2/clean3 就清空」的闸门才改了名）。
     *
     * 之前用的是 builtin-azurpromilia.svg（600x800 竖版占位图），
     * 塞进 190x132 的横框里被拉得很难看，用户报障「主页的游戏封面也没放图」。
     */
    startCover: 'covers/official-azurpromilia.jpg',
    accent: '#5fc7e8',
    favorite: false,
    demo: false,
    siteUrl: 'https://azurpromilia.manjuu.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 5).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    /*
     * 星布谷地 / Petit Planet（2026-12-02 接入）。
     *
     * 米哈游发行，和原神/星铁/绝区零/崩坏3 同一套 HoYoPlay 体系，
     * 所以安装、更新、修复、硬链接全部复用现成的 sophon 引擎，没另写一套。
     *
     * 实测关键值（都可以用官方接口复核，不是猜的）：
     *   · 官服 hyg_cn    game_id=ERYDdvf0w8  launcher=jGHBHlcOq1
     *   · 国际服 hyg_global game_id=viiywh5G2H launcher=VYTpXlbWo8
     *   · 主程序 PetitPlanet.exe（官方 getGameConfigs 的 exe_file_name）
     *   · 安装目录 PetitPlanet Game（国服 / 国际服同名，官方 installation_dir 字段）
     *   · 当前 tag=1.0.0，本体 2244 文件 / 13.204 GiB，中文语音 14 文件 / 0.795 GiB
     *
     * 没有 B服：三个 B服 launcher 的 getAllGameBasicInfo 都不含 hyg_cn，见 HYG_CHANNELS。
     *
     * cover 用内置 SVG 种子图（HYG），startCover 留给官方横版主视觉 ——
     * hyg_cn 在 hyp_cn_games.json 里有专门的背景类目（BACKGROUND_CATEGORIES 已加），
     * 拿到后会自动落到 official-hyg-*.webp，命名必须带 clean2/clean3 后缀的规则见
     * main.js:3572 的清理逻辑，那条链路和崩坏3 完全一样，不需要为它特判。
     */
    id: 'builtin-hyg',
    builtinKey: 'hyg',
    builtin: true,
    name: '星布谷地',
    subtitle: 'Petit Planet',
    description: '在谷地的四季里打理自己的小星球，看星子从头顶慢慢走过。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['休闲', '模拟', '治愈'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/builtin-hyg.svg',
    accent: '#ffcf76',
    favorite: false,
    demo: false,
    siteUrl: 'https://hyg.mihoyo.com/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24 * 4).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
  {
    /*
     * 白银之城 / Silver Palace（2026-12-12 接入）。
     *
     * 发行 Happy Elements（乐元素），UE5 + ACE 反作弊。本机实测结构：
     *   J:\SilverPalaceGames\Silver Palace\SilverPalace\Binaries\Win64\SilverPalaceClient-Win64-Shipping.exe
     *   SilverPalace\Saved\Version\Version.txt          → 1.0.0.17（热更版本）
     *   SDKGamedata\Version\game.conf.dat                → gamePackageVersion 1.0.0.0 / cn_release
     *   SilverPalace\Saved\BasePakState\basepaks.txt      → 每个 pak 的大小 + md5（本地台账）
     *
     * 官方启动器是 Qt 原生程序（不是 Electron），更新接口是加密握手
     * （Lys-Service / Lys-Sign / Lys-Client-Pub + base64 密文体），没有免签清单可复用，
     * 所以「更新 / 预下载」只做引导，版本显示读本地 Version.txt。
     * 详见 docs/接入-白银之城-20261212.md。
     */
    id: 'builtin-silverpalace',
    builtinKey: 'silverpalace',
    builtin: true,
    name: '白银之城',
    subtitle: 'Silver Palace',
    description: '在白银之城的高塔与街巷之间追寻真相，UE5 打造的开放世界冒险。启动器会自动寻找已经安装的游戏。',
    version: '',
    tags: ['开放世界', '冒险', '幻想'],
    target: '',
    args: '',
    workDir: '',
    cover: 'covers/official-silverpalace-launcher.jpg',
    startCover: 'covers/official-silverpalace-launcher.jpg',
    accent: '#b9c6e6',
    favorite: false,
    demo: false,
    siteUrl: 'https://www.silverpalace.cn/',
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
    lastPlayed: null,
    launchCount: 0,
    playSeconds: 0,
  },
];

const SERVER_CHANNELS = [
  ['official', '官服'],
  ['bilibili', 'B服'],
  ['global', '国际服'],
];

/**
 * 蓝色星原：旅谣的渠道谱系（2026-11-26 接入）。
 *
 * 当前官方只发一条线：注册表 HKCU\Software\AzurPromilia\ 下只有
 *   35_C000            （gameId=35, channelCode=C000）
 *   Game_35_C000_SC1003V（subChannelCode=SC1003V）
 * 官网/启动器日志里 channelCode 恒为 C000、subChannelCode 恒为 SC1003V。
 *
 * 但这**不是写死只能一个渠道** —— 渠道列表本身就是给「以后做硬链接 / 多服」
 * 留的口子：等官方开国际服或 B服，或者我方接了硬链接互切，只要往下面数组
 * 里加一行就行，界面、服务器管理、切换逻辑都是照着这份列表渲染的，
 * 不需要改别处。当前只有官方一条线，所以只有一行。
 */
const AZUR_CHANNELS = [
  ['official', '官服'],
  // 2026-11-26：B站已开放下载（用户确认），渠道行先建出来，
  // 让「以官服为源硬链接生成一份 B服」这条路能走通。
  ['bilibili', 'B服'],
  // 国际服同样已开放；硬链接是纯本地操作，不依赖官方清单。
  ['global', '国际服'],
];

const ENDFIELD_CHANNELS = [
  ['official', '官服'],
  ['bilibili', 'B服'],
  ['global', '国际服'],
  ['play', 'Play'],
  ['steam', 'Steam'],
];

const NTE_CHANNELS = [
  ['official', '官服'],
  ['bilibili', 'B服'],
  ['global', '国际服'],
];

/**
 * 星布谷地的服务器谱系（2026-12-02 接入）。
 *
 * 只有官服 / 国际服，没有 B服 —— 实测三个 B服 launcher
 * （umfgRO5gh5 原神 / 6P5gHMNyK3 星铁 / xV0f4r1GT0 绝区零）
 * 的 getAllGameBasicInfo 各自只返回自己那款游戏，都不含 hyg_cn。
 * 与崩坏3 的结论一致：B服走 B站自有启动器，不在 HoYoPlay 分发体系里。
 *
 * 所以这里不能照抄 SERVER_CHANNELS（那会多出一行永远扫不到、也下不了的 B服）。
 */
/**
 * 白银之城的服务器谱系（2026-12-12 接入）：官方只发国服一条线
 * （SDKGamedata\Version\game.conf.dat 里 region=cn_release、platform=official）。
 * 注册表只有 HKLM\SOFTWARE\Happyelements\SilverPalaceLauncherCN（DeviceUDID / installKey），
 * 没有多渠道路径 —— 所以这里只建一行；将来开国际服往数组里加一行即可。
 */
/*
 * 白银之城的服务器谱系（2026-12-13 加 B服 / 国际服）。
 *
 *   · 官服（official）—— 乐元素自发行，客户端 + 启动器都在 happyelements.cn；
 *   · B服（bilibili）—— B 站渠道包，官方页面明确写「官B同服」（数据在同一个服），
 *     所以它更像「换一个下载/登录渠道」，而不是独立服务器；
 *   · 国际服（global）—— Elementa 自发行，独立启动器 + 独立 CDN，
 *     开服时四个区域服（Americas / Asia / Europe / HK-MO-TW）。
 *
 * 三个渠道的客户端都是 UE5 同一套结构（SilverPalace/Binaries/Win64/...），
 * 所以检测规则共用一份，只有下载入口和公告来源按渠道分。
 */
const SILVERPALACE_CHANNELS = [
  ['official', '官服'],
  ['bilibili', 'B服'],
  ['global', '国际服'],
];
const HYG_CHANNELS = [
  ['official', '官服'],
  ['global', '国际服'],
];

/**
 * 鸣潮的服务器谱系（2026-11-11 接入库洛官方协议）：
 *   - 国服：官服（库洛）/ B服（B站）—— 两者内容 99.24% 相同，支持硬链接互切
 *   - 国际服：库洛自发行，与国服内容几乎完全不同，只支持直接下载
 */
const KURO_CHANNELS = [
  ['official', '官服'],
  ['bilibili', 'B服'],
  ['global', '国际服'],
  // WeGame 版：同为「切换服务器」语境下的一个渠道目标。
  // 它没有独立的下载链路（转换走 wegame-convert），但作为渠道行参与排序与状态展示。
  ['wegame', 'WeGame'],
];

/**
 * 明日方舟的服务器谱系（2.4.0 合并自对方分支）：
 *   - 国服：官服（鹰角）/ B服（B站）
 *   - 国际服（Yostar 发行）：EN / JP / KR 三个区域服，数据互不相通
 *   - 台服（TW）：独立发行，与上面都不互通
 * group 用于界面分组：同属国际服的三个区域服归到一组，选中组后再挑区域。
 */
const ARKNIGHTS_CHANNELS = [
  ['official', '官服'],
  ['bilibili', 'B服'],
  ['global-en', '国际服 · 英文', 'global'],
  ['global-jp', '国际服 · 日文', 'global'],
  ['global-kr', '国际服 · 韩文', 'global'],
  ['taiwan', '台服'],
];

function channelsFor(game) {
  if (game.builtinKey === 'endfield') return ENDFIELD_CHANNELS;
  if (game.builtinKey === 'arknights') return ARKNIGHTS_CHANNELS;
  if (game.builtinKey === 'neverness') return NTE_CHANNELS;
  if (game.builtinKey === 'wutheringwaves') return KURO_CHANNELS;
  if (game.builtinKey === 'azurpromilia') return AZUR_CHANNELS;
  if (game.builtinKey === 'hyg') return HYG_CHANNELS;
  if (game.builtinKey === 'silverpalace') return SILVERPALACE_CHANNELS;
  return SERVER_CHANNELS;
}

for (const game of BUILTIN_GAMES) {
  // 2.4.0 合并：渠道行支持可选的 group 字段（明日方舟国际服三区域分组用）
  game.servers = channelsFor(game).map(([channel, name, group]) => ({
    id: `${game.id}-${channel}`,
    name,
    channel,
    path: '',
    root: '',
    ...(group ? { group } : {}),
    addedAt: new Date().toISOString(),
  }));
  game.activeServerId = game.servers[0].id;
}

/* 封面目录瘦身：每次启动跑一次，幂等。
   官方版本图会随版本更换（.png → .webp、带字版 → -clean2/-clean3），旧文件从来没被清理，
   userData/covers 会一直膨胀（实测 37MB，其中 19MB 是同一张图的旧格式残留：
   原神 png 4.7M + webp 2.7M、星铁 png 7.8M + webp 4.6M……）。
   规则（保守，绝不误删正在用的图）：
     1) 保留所有被游戏 cover / startCover 引用的文件；
     2) 保留随包内置的 data/covers（删了下次启动又会 seed 回来，白折腾磁盘）；
     3) 只处理 official-* 前缀；自定义封面（custom-*）与用户自己放的文件一概不碰；
     4) 只有该游戏「已有被引用的替代文件」时，才删它剩下的多格式残留。
   这样用户切到自定义封面、官方图暂时没人引用时，一张都不会被删。 */
function pruneStaleCovers(coversDir, games) {
  try {
    const keep = new Set(Object.keys(COVERS));
    try {
      const bundleCovers = path.join(app.getAppPath(), 'data', 'covers');
      for (const name of fs.readdirSync(bundleCovers)) keep.add(name);
    } catch {
      /* 没有内置目录就只按引用清 */
    }

    // builtinKey -> 被引用的文件集合
    const referencedBy = new Map();
    const allKeys = new Set();
    for (const game of Array.isArray(games) ? games : []) {
      for (const ref of [game.cover, game.startCover]) {
        if (typeof ref !== 'string') continue;
        const m = /^covers\/([^/\\]+)$/.exec(ref);
        if (!m) continue;
        keep.add(m[1]);
        // 从文件名反推它属于哪个游戏：official-<key>[-clean][.ext]
        const km = /^official-([a-z0-9]+)/i.exec(m[1]);
        if (!km) continue;
        if (!referencedBy.has(km[1])) referencedBy.set(km[1], new Set());
        referencedBy.get(km[1]).add(m[1]);
      }
    }

    const files = fs.readdirSync(coversDir);
    for (const name of files) {
      const km = /^official-([a-z0-9]+)/i.exec(name);
      if (km) allKeys.add(km[1]);
    }

    let removed = 0;
    let freed = 0;
    for (const name of files) {
      if (!/^official-.*\.(png|jpe?g|webp|gif|avif)$/i.test(name)) continue;
      if (keep.has(name)) continue;
      const km = /^official-([a-z0-9]+)/i.exec(name);
      // 没有同 key 的替代文件 / 该 key 已无任何引用 → 一律不动（可能是用户自定义封面占了位）
      if (!km || !referencedBy.has(km[1]) || !referencedBy.get(km[1]).size) continue;
      try {
        const size = fs.statSync(path.join(coversDir, name)).size;
        fs.unlinkSync(path.join(coversDir, name));
        removed += 1;
        freed += size;
      } catch {
        /* 被占用 / 无权限就下次再说 */
      }
    }
    if (removed) {
      console.log(
        `[封面清理] 删除 ${removed} 个过期封面，释放 ${(freed / 1048576).toFixed(1)}MB`
      );
    }
  } catch (err) {
    console.warn('[封面清理] 跳过：', err.message);
  }
}

/* 随包内置封面的「换图」机制。
   老逻辑是「本地缺文件才拷」，于是我们换了内置图之后，老用户本地那份永远不更新：
   2.7.2 换原神启动页背景时就是这么踩坑的——包里明明是新图，用户那边还是老图。
   现在按内容指纹判断这份文件归谁：
     · 是我们发的（指纹 = 上次播种记下的，或 = 历史上发过的某版）→ 直接覆盖成新图；
     · 指纹不认识 → 大概率是用户自己换过（比如拿豆包重绘），一律不动。
   指纹记在 covers/.seed-covers.json，不进 launcher-data（那玩意儿会被设置快照回推）。 */
const SEED_MANIFEST = '.seed-covers.json';

// 历史上随包内置过的封面指纹（sha1）。只用来认出「这是我们自己发的文件」，
// 认不出来的一律当用户自定义，绝不覆盖。
const LEGACY_SEEDED_SHA1 = {
  'official-genshin-clean3.png': [
    '1fcf205ea186a6d0c77c5f1b3d86f5b8425c059a', // 2.4.x ~ 2.6.x 内置版
    'ca68b8d54d64318e49349730b85a78721190188f', // 2.7.1 内置版
  ],
};

function sha1OfBuffer(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

function readSeedManifest(coversDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(coversDir, SEED_MANIFEST), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeSeedManifest(coversDir, manifest) {
  try {
    fs.writeFileSync(path.join(coversDir, SEED_MANIFEST), JSON.stringify(manifest, null, 2), 'utf8');
  } catch (error) {
    console.warn('[封面seed] 指纹清单写入失败：', error.message);
  }
}

async function ensureSeedData(store, userData) {
  const coversDir = path.join(userData, 'covers');
  await fsp.mkdir(coversDir, { recursive: true });

  for (const [fileName, content] of Object.entries(COVERS)) {
    const target = path.join(coversDir, fileName);
    try {
      await fsp.access(target);
    } catch {
      await fsp.writeFile(target, content, 'utf8');
    }
  }

  // 随包内置的官方主视觉 / 占位封面：新用户首次启动直接落到 userData/covers，
  // 不必等联网下载（下载失败就长期看不到图，见）。
  // 只拷贝确实随包内置的文件；联网生成的（*-clean2 / *-clean3）不在此列。
  // 读源用 readFileSync 而非 copyFileSync：源可能在 asar 内，asar 的 fs 不支持
  // copyFile 跨协议拷贝，但读缓冲再写一定可行。
  try {
    const bundleCovers = path.join(app.getAppPath(), 'data', 'covers');
    if (fs.existsSync(bundleCovers)) {
      const wanted = new Set();
      for (const game of BUILTIN_GAMES) {
        for (const ref of [game.cover, game.startCover]) {
          if (typeof ref === 'string' && /^covers\/(?:official|builtin)-/.test(ref)) {
            wanted.add(path.basename(ref));
          }
        }
      }
      const manifest = readSeedManifest(coversDir);
      let manifestDirty = false;
      for (const fileName of wanted) {
        const src = path.join(bundleCovers, fileName);
        const dst = path.join(coversDir, fileName);
        if (!fs.existsSync(src)) continue; // 只 seed 真随包内置的
        let srcBuf;
        try {
          srcBuf = fs.readFileSync(src);
        } catch {
          continue;
        }
        const srcHash = sha1OfBuffer(srcBuf);
        let dstSize = -1;
        try {
          const st = fs.statSync(dst);
          if (st.isFile()) dstSize = st.size;
        } catch {
          /* 不存在 */
        }
        if (dstSize < 4096) {
          // 首次播种（或文件被删/损坏）：直接落图
          try {
            fs.writeFileSync(dst, srcBuf);
            manifest[fileName] = srcHash;
            manifestDirty = true;
            console.log('[封面seed] 已从内置资源补齐：', fileName);
          } catch (err) {
            console.warn('[封面seed] 拷贝失败：', fileName, err.message);
          }
          continue;
        }
        if (dstSize === srcBuf.length) {
          // 大小一致基本就是同一份，省掉一次哈希（稳态下这里零开销）
          if (manifest[fileName] !== srcHash) {
            manifest[fileName] = srcHash;
            manifestDirty = true;
          }
          continue;
        }
        // 大小不同：判断本地这份是不是我们自己发的
        let dstHash = '';
        try {
          dstHash = sha1OfBuffer(fs.readFileSync(dst));
        } catch (err) {
          console.warn('[封面seed] 读取失败：', fileName, err.message);
          continue;
        }
        if (dstHash === srcHash) continue; // 内容一样，只是长度记错了，不动
        const logged = manifest[fileName];
        const legacy = LEGACY_SEEDED_SHA1[fileName] || [];
        const ours = (logged && dstHash === logged) || legacy.includes(dstHash);
        if (!ours) {
          console.log('[封面seed] 内置封面被用户替换过，保留原样：', fileName);
          continue;
        }
        try {
          fs.writeFileSync(dst, srcBuf);
          manifest[fileName] = srcHash;
          manifestDirty = true;
          console.log('[封面seed] 内置封面已更新到新版本：', fileName);
        } catch (err) {
          console.warn('[封面seed] 更新失败：', fileName, err.message);
        }
      }
      if (manifestDirty) writeSeedManifest(coversDir, manifest);
    }
  } catch (err) {
    console.warn('[封面seed] 跳过：', err.message);
  }

  // 放在 seed 之后跑：先把内置图补齐，再按「引用集 + 内置集」清掉历史残留。
  pruneStaleCovers(coversDir, store.data.games);

  // 异环官服行在老存档里叫「国服」，统一规范成「官服」（与其他游戏口径一致）。
  // 必须放在 seedVersion 提前 return 之前，否则存量存档永远走不到；幂等，每次启动跑一遍。
  let renamed = false;
  for (const game of Array.isArray(store.data.games) ? store.data.games : []) {
    if (game.builtinKey !== 'neverness') continue;
    for (const item of game.servers || []) {
      if (item.channel === 'official' && item.name === '国服') {
        item.name = '官服';
        renamed = true;
      }
    }
  }
  if (renamed) await store.saveNow();

  /*
   * 蓝色星原封面修正（2026-11-26，2026-12-05 改过目标值）。
   *
   * 老存档里蓝原的 cover / startCover 指向占位图 builtin-azurpromilia.svg（600x800 竖版），
   * 结果启动页卡片位显示成拉伸的竖图。这里统一改成官方横版主视觉（3840x2160）。
   *
   * 去字链下线后目标名不再带 -clean3：那张 official-azurpromilia.jpg 本来就是没文字的
   * 官方原图，当初加 -clean3 只是为了通过「不带 clean2/clean3 就清空」的闸门，
   * 现在那个闸门已经拆了（main.js 只清 -clean3），所以顺手把旧引用搬过来。
   *
   * 幂等：只认这三个旧值，用户自己换过封面就不动。
   */
  const AZUR_COVER = 'covers/official-azurpromilia.jpg';
  const AZUR_LEGACY = new Set([
    'covers/builtin-azurpromilia.svg',
    'covers/official-azurpromilia-clean3.jpg',
    'covers/official-azurpromilia.png',
    AZUR_COVER,
  ]);
  let azurCoverFixed = false;
  for (const game of Array.isArray(store.data.games) ? store.data.games : []) {
    if (game.builtinKey !== 'azurpromilia') continue;
    const cover = String(game.cover || '');
    const startCover = String(game.startCover || '');
    if (AZUR_LEGACY.has(cover) && cover !== AZUR_COVER) {
      game.cover = AZUR_COVER;
      azurCoverFixed = true;
    }
    if (AZUR_LEGACY.has(startCover) && startCover !== AZUR_COVER) {
      game.startCover = AZUR_COVER;
      azurCoverFixed = true;
    }
    if (
      azurCoverFixed &&
      typeof game.artUrl === 'string' &&
      (game.artUrl.includes('azurpromilia.manjuu.com') || /\.png(?:\?|$)/i.test(game.artUrl))
    ) {
      game.artUrl = '';
    }
    if (game.cover === AZUR_COVER) {
      try {
        const dst = path.join(coversDir, 'official-azurpromilia.jpg');
        const src = path.join(app.getAppPath(), 'data', 'covers', 'official-azurpromilia.jpg');
        let dstSize = 0;
        try {
          dstSize = fs.statSync(dst).size;
        } catch {
          dstSize = 0;
        }
        if (dstSize < 4096 && fs.existsSync(src)) {
          const buf = fs.readFileSync(src);
          fs.writeFileSync(dst, buf);
          const m = readSeedManifest(coversDir);
          m['official-azurpromilia.jpg'] = sha1OfBuffer(buf);
          writeSeedManifest(coversDir, m);
        }
        const stalePng = path.join(coversDir, 'official-azurpromilia.png');
        if (fs.existsSync(stalePng)) fs.unlinkSync(stalePng);
      } catch {
        /* 不阻塞启动 */
      }
    }
  }
  if (azurCoverFixed) await store.saveNow();

  /*
   * 异环封面修正：旧版抓了英文官网的暗红文字图（nte.perfectworld.com/.../slide2.jpg），
   * 换成国服官网无字高清主视觉（https://yh.wanmei.com/images/cover261217/box3Slide1.jpg）。
   * 用户自己换过封面（非 builtin / official-neverness.jpg）一律不动。
   */
  const NEVERNESS_COVER = 'covers/official-neverness.jpg';
  const NEVERNESS_CN_URL = 'https://yh.wanmei.com/images/cover261217/box3Slide1.jpg';
  let nevernessCoverFixed = false;
  for (const game of Array.isArray(store.data.games) ? store.data.games : []) {
    if (game.builtinKey !== 'neverness') continue;
    const cover = String(game.cover || '');
    const refs = `${game.nevernessCoverUrl || ''} ${game.artUrl || ''} ${game.coverUrl || ''}`;
    const isLegacyEn = refs.includes('nte.perfectworld.com');
    const shouldMigrate =
      cover === 'covers/builtin-neverness.svg' ||
      (cover === NEVERNESS_COVER && isLegacyEn);
    if (!shouldMigrate) continue;
    try {
      const src = path.join(app.getAppPath(), 'data', 'covers', 'official-neverness.jpg');
      const dst = path.join(coversDir, 'official-neverness.jpg');
      if (fs.existsSync(src)) {
        const buf = fs.readFileSync(src);
        fs.writeFileSync(dst, buf);
        const m = readSeedManifest(coversDir);
        m['official-neverness.jpg'] = sha1OfBuffer(buf);
        writeSeedManifest(coversDir, m);
      }
    } catch {
      /* 不阻塞启动 */
    }
    game.cover = NEVERNESS_COVER;
    game.coverUrl = NEVERNESS_CN_URL;
    game.nevernessCoverUrl = NEVERNESS_CN_URL;
    game.artUrl = NEVERNESS_CN_URL;
    nevernessCoverFixed = true;
  }
  if (nevernessCoverFixed) await store.saveNow();

  /*
   * 白银之城封面 / 官网修正（2026-12-12）。
   *
   * 2026-12-13 又换成**官方启动器自己的背景图**（2560x1440，template/localization/zh_CN/assets/启动器配图.png），
   * 落成 official-silverpalace-launcher.jpg；原来那张官网主视觉改名为
   * official-silverpalace-web.jpg 留作备份。
   *
   * 接入当天先用了自绘占位图 builtin-silverpalace.svg，随后换成官方主视觉
   * （官网 Nuxt 包里那张 1920x1080，落成 official-silverpalace.jpg），占位图已删。
   * 但老存档里 cover / startCover 仍指向那个已不存在的 SVG —— 图片直接 404，
   * 卡片和启动页都是空白。这里把旧引用搬过去。
   *
   * 同时修 siteUrl：接入时手误写成 https://www.happy elements.com/（带空格），
   * 正确是官网 https://www.silverpalace.cn/。
   *
   * 幂等：只认旧值，用户自己换过封面 / 填过官网就不动。
   */
  const SILVER_COVER = 'covers/official-silverpalace-launcher.jpg';
  const SILVER_LEGACY_COVERS = new Set([
    'covers/builtin-silverpalace.svg',
    'covers/official-silverpalace.jpg',
    'covers/official-silverpalace-launcher.jpg',
  ]);
  const SILVER_SITE = 'https://www.silverpalace.cn/';
  const SILVER_LEGACY_SITES = new Set([
    'https://www.happy elements.com/',
    '',
  ]);
  let silverFixed = false;
  for (const game of Array.isArray(store.data.games) ? store.data.games : []) {
    if (game.builtinKey !== 'silverpalace') continue;
    const cover = String(game.cover || '');
    const startCover = String(game.startCover || '');
    if (SILVER_LEGACY_COVERS.has(cover) && cover !== SILVER_COVER) {
      game.cover = SILVER_COVER;
      silverFixed = true;
    }
    if (SILVER_LEGACY_COVERS.has(startCover) && startCover !== SILVER_COVER) {
      game.startCover = SILVER_COVER;
      silverFixed = true;
    }
    const site = String(game.siteUrl || '');
    if (SILVER_LEGACY_SITES.has(site) && site !== SILVER_SITE) {
      game.siteUrl = SILVER_SITE;
      silverFixed = true;
    }
    /*
     * 2026-12-13：B服 / 国际服 —— 存量存档补上缺的渠道行。
     *
     * 官方页面写「官B同服」（B服与官服数据在同一个服），国际服则是 Elementa
     * 独立发行的另一套客户端 + CDN。三个渠道的客户端目录结构相同，所以检测规则共用。
     * 这里只补渠道行（让用户能在「切换服务器」里看到并指定路径），
     * 不碰已有渠道的 path / root —— 幂等：已有该渠道就跳过。
     */
    /*
     * 2026-12-13：启动目标从 Shipping 换成**游戏根的 UE 引导器**。
     *
     * 老存档里 game.target / server.path 存的是三层深的
     * `SilverPalace\Binaries\Win64\SilverPalaceClient-Win64-Shipping.exe`。
     * 官方启动器启动的是同目录上层的 `SilverPalaceClient.exe`
     * （UE BootstrapPackagedGame，318KB），由它拉起 Shipping 并交接环境。
     * 直启 Shipping 会在 ACE 起来后仍几十秒退出。
     *
     * 幂等：已经是引导器就跳过；引导器不存在也不动（路径可能已失效，交给检测）。
     */
    const bootFrom = (value, root) => {
      const raw = String(value || '').trim();
      if (!/-Win64-Shipping\.exe$/i.test(raw)) return '';
      const dirs = [];
      if (root) dirs.push(String(root));
      /* <根>\SilverPalace\Binaries\Win64\x.exe 上四层 = <根> */
      dirs.push(path.dirname(path.dirname(path.dirname(path.dirname(raw)))));
      for (const dir of dirs) {
        const candidate = path.join(dir, 'SilverPalaceClient.exe');
        try {
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch {
          /* 试下一个 */
        }
      }
      return '';
    };
    for (const srv of Array.isArray(game.servers) ? game.servers : []) {
      const fixed = bootFrom(srv.path, srv.root);
      if (fixed) {
        srv.path = fixed;
        srv.root = path.dirname(fixed);
        silverFixed = true;
      }
    }
    const targetFixed = bootFrom(game.target, game.workDir);
    if (targetFixed) {
      game.target = targetFixed;
      game.workDir = path.dirname(targetFixed);
      silverFixed = true;
    }
    const haveChannels = new Set((Array.isArray(game.servers) ? game.servers : []).map((srv) => String(srv.channel || '')));
    for (const [channel, name] of SILVERPALACE_CHANNELS) {
      if (haveChannels.has(channel)) continue;
      if (!Array.isArray(game.servers)) game.servers = [];
      game.servers.push({
        id: `${game.id}-${channel}`,
        name,
        channel,
        path: '',
        root: '',
        addedAt: new Date().toISOString(),
      });
      silverFixed = true;
    }
    /*
     * B服 / 国际服的客户端不在盘符扫描的那几个固定目录里：它们在各自启动器的
     *   <启动器安装根>\Game\<渠道自己的目录名>\SilverPalaceClient.exe
     * 所以从卸载注册表反推启动器根，再用 game.conf.dat 的
     * gamePackagePlatform / gamePackageRegion 认渠道（B服实测 platform=bilibili）。
     * 只填「用户没指过」的空行，手动指定的路径一律不动。
     */
    try {
      const { detectSilverClients } = require('./silver-detect');
      for (const client of detectSilverClients()) {
        const srv = (Array.isArray(game.servers) ? game.servers : []).find(
          (item) => String(item.channel || '') === client.channel
        );
        if (!srv || srv.root) continue;
        srv.root = client.root;
        srv.path = client.exe;
        silverFixed = true;
      }
    } catch {
      /* 注册表读不到就跳过，交给用户手动指定客户端路径 */
    }
  }
  if (silverFixed) await store.saveNow();

  if ((store.data.seedVersion || 0) >= SEED_VERSION) return;

  const existing = Array.isArray(store.data.games) ? store.data.games : [];
  const custom = existing.filter((game) => !game.demo && !String(game.id || '').startsWith('demo-'));
  const builtinKeys = new Set(custom.filter((game) => game.builtinKey).map((game) => game.builtinKey));
  const hiddenBuiltins = new Set(store.data.hiddenBuiltins || []);
  const missing = BUILTIN_GAMES.filter(
    (game) => !builtinKeys.has(game.builtinKey) && !hiddenBuiltins.has(game.builtinKey)
  ).map((game) => ({
    ...game,
    createdAt: new Date().toISOString(),
  }));

  store.data.games = [...missing, ...custom];
  for (const game of store.data.games) {
    if (!game.builtin) continue;
    const list = Array.isArray(game.servers) ? game.servers : [];
    if (!list.length) {
      // 2.4.0 合并：渠道行支持可选的 group 字段（明日方舟国际服三区域分组用）
      game.servers = channelsFor(game).map(([channel, name, group]) => ({
        id: `${game.id}-${channel}`,
        name,
        channel,
        path: '',
        root: '',
        ...(group ? { group } : {}),
        addedAt: new Date().toISOString(),
      }));
      game.activeServerId = game.servers[0].id;
      continue;
    }
    /*
     * 老存档里的游戏已经有服务器行了，但后来新增的渠道（比如异环的 B服）不会自己冒出来。
     * 这里把缺失的渠道补上；用户之后手动删掉的不会再被复活（seedVersion 已经记过了）。
     */
    const known = new Set(list.map((item) => item.channel));
    for (const entry of channelsFor(game)) {
      if (known.has(entry[0])) continue;
      // 补的渠道行同样带上 group（明日方舟国际服三区域）
      const [channel, name, group] = entry;
      list.push({
        id: `${game.id}-${channel}`,
        name,
        channel,
        path: '',
        root: '',
        ...(group ? { group } : {}),
        addedAt: new Date().toISOString(),
      });
    }
    game.servers = list;
    if (!game.activeServerId) game.activeServerId = list[0].id;
  }
  store.data.seedVersion = SEED_VERSION;
  store.data.seeded = true;
  await store.saveNow();
}

module.exports = { ensureSeedData, pruneStaleCovers, BUILTIN_GAMES };
