'use strict';
/*
 * 验证 cdnAuthMap 里的 spcdn* 节点是否也能取国际服/官服/B服 的清单与实体，
 * 并测速。只读，不写游戏目录（除临时测速文件）。
 */
const fs = require('node:fs');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const CASES = [
  {
    label: '国际服清单',
    rel: 'glb_release/Win64/Release/1.0.1.0/20261212-231229-972/files/zip_manifest_61_encrypt.json',
    nodes: [
      'https://spcdnprod.silverpalacegame.com/',
      'https://spcdnob.elementagames.com/',
      'https://spcdnob.silverpalacegame.com/',
    ],
  },
  {
    label: '官服清单',
    rel: 'cn_release/Win64/Release/1.0.0.0/20261209-101353-136/files/zip_manifest_44_encrypt.json',
    nodes: ['https://spcdnprod.happyelement.com.cn/', 'https://spcdnob.happyelement.cn/', 'https://spcdnob.leyuansu.com/'],
  },
  {
    label: 'B服清单',
    rel: 'cn_release/Win64/Release/1.0.0.0/20261128-235708-494/files/zip_manifest_38_encrypt.json',
    nodes: ['https://spcdnprod.happyelement.com.cn/', 'https://spcdnob.happyelement.cn/', 'https://spcdnob.leyuansu.com/'],
  },
];

const samplePath =
  'cli/app/20261212105558_6lS8UlIGNABHSPQW/dd849b6eae5a2015b61f3b613aa4a0e4/base/SilverPalace/Saved/PersistentDownloadDir/Paks/BaseSpecial-1.0.0.15-Base1-001/pakchunk1-BaseAudioAndMovie-WindowsClient.pak';

(async () => {
  for (const c of CASES) {
    for (const node of c.nodes) {
      try {
        const res = await fetch(node + c.rel, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
        const buf = Buffer.from(await res.arrayBuffer());
        console.log(`${c.label} ${node} HTTP ${res.status} ${buf.length} 字节`);
      } catch (e) {
        console.log(`${c.label} ${node} ERR ${e.message}`);
      }
    }
  }

  // 实体测速：国际服大 pak，8MB Range
  const nodes = [
    'https://spcdnprod.silverpalacegame.com/',
    'https://spcdnob.elementagames.com/',
    'https://spcdnob.silverpalacegame.com/',
    'https://sppkgprod.silverpalacegame.com/',
  ];
  for (const node of nodes) {
    const started = Date.now();
    try {
      const res = await fetch(node + samplePath, {
        headers: { 'user-agent': UA, range: 'bytes=0-8388607' },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok && res.status !== 206) {
        console.log(`实体 ${node} HTTP ${res.status}`);
        continue;
      }
      let got = 0;
      for await (const chunk of res.body) got += chunk.length;
      const sec = (Date.now() - started) / 1000;
      console.log(`实体 ${node} HTTP ${res.status} ${(got / 1048576).toFixed(1)}MB ${sec.toFixed(1)}s => ${(got / 1048576 / sec).toFixed(2)} MB/s`);
    } catch (e) {
      console.log(`实体 ${node} ERR ${e.message}`);
    }
  }
  void fs;
})();
