#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SRC_CSS = path.join(ROOT, 'src', 'styles.css');
const OUT_CSS = path.join(ROOT, 'src-esm', 'styles.css');

function minifyCss(css) {
  let out = '';
  let i = 0;
  const n = css.length;
  let quote = '';

  while (i < n) {
    const ch = css[i];
    const next = css[i + 1];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(css[i] === '*' && css[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      while (i < n && (css[i] === ' ' || css[i] === '\t' || css[i] === '\r' || css[i] === '\n')) i += 1;
      const prev = out[out.length - 1] || '';
      const nxt = css[i] || '';
      if (prev && nxt && !'{}:;,>~'.includes(prev) && !'{}:;,>~)'.includes(nxt)) {
        out += ' ';
      }
      continue;
    }

    if (ch === ';' && next === '}') {
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out.trim() + '\n';
}

const raw = fs.readFileSync(SRC_CSS, 'utf8');
const min = minifyCss(raw);
fs.writeFileSync(OUT_CSS, min, 'utf8');
const pct = (((raw.length - min.length) / raw.length) * 100).toFixed(1);
console.log(`[minify:css] ${SRC_CSS} (${raw.length} B) -> ${OUT_CSS} (${min.length} B), saved ${pct}%`);
