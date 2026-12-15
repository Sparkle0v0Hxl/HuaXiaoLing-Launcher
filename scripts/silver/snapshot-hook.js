// 抓 getGameDataV7 的响应明文，提取版本快照（version / build / manifest md5）
const TAG = '[SNAP]';

function tohex(p, n) {
  try {
    if (p.isNull() || n <= 0) return '';
    const u = new Uint8Array(p.readByteArray(Math.min(n, 8192)));
    let s = '';
    for (let i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16);
    return s;
  } catch (e) { return ''; }
}

/* 在 sret / rax 里找 {begin,end} 的 vector，命中就以 UTF-8 读出来 */
function dumpVec(base, span, tag) {
  if (!base || base.isNull()) return null;
  for (let o = 0; o < span; o += 8) {
    let b = null;
    try { b = base.add(o).readPointer(); } catch (e) { continue; }
    if (!b || b.isNull()) continue;
    for (const w of [8, 16]) {
      let e2 = null;
      try { e2 = base.add(o + w).readPointer(); } catch (e) { continue; }
      if (!e2 || e2.isNull()) continue;
      const n = e2.sub(b).toInt32();
      if (n <= 8 || n > 4 * 1024 * 1024) continue;
      let s = '';
      try { s = b.readUtf8String(n); } catch (e) { continue; }
      if (!s || s[0] !== '{') continue;
      if (!/"appId"\s*:\s*"silver"/.test(s)) continue;
      if (!/"version"\s*:/.test(s)) continue;
      return s;
    }
  }
  return null;
}

const lb = Process.getModuleByName('launchbase_dynamic.dll');
const addr = lb.findExportByName(
  '?DecryptResponse@Session@hecrypto@@QEAA?AV?$optional@V?$vector@EV?$allocator@E@std@@@std@@@std@@AEBV?$basic_string@DU?$char_traits@D@std@@V?$allocator@D@2@@4@PEAH@Z'
);

let sent = false;
Interceptor.attach(addr, {
  onEnter: function (a) { this.sret = a[0]; },
  onLeave: function (r) {
    if (sent) return;
    const txt = dumpVec(r, 0x80) || dumpVec(this.sret, 0x80);
    if (!txt) return;
    sent = true;
    send({ snapshot: txt });
  }
});

send({ log: TAG + ' hooked, waiting for getGameDataV7' });