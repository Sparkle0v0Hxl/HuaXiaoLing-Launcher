/*
 * 音效预设常量（叶子模块，零 import）。
 *
 * 为什么单独抽：app.js 的 state 初始化要读 AUDIO_FX_KEYS / AUDIO_FX_STORAGE，
 * 而 audio-fx.js 又通过函数反向引用 app.js —— 互为循环依赖。
 * 经典脚本下靠 index.html 顺序保证 audio-fx 先执行；换 ESM 后求值顺序由
 * import 图决定，state 初始化时这些常量可能还没初始化（TDZ）。
 * 抽成零依赖的叶子模块后，它一定最先求值完，问题消失。
 */

export const AUDIO_FX_PRESETS = [
  { key: 'off', label: '原声', desc: '不做任何处理，保持原始音色。', group: '基础' },
  { key: 'wide', label: '宽阔声场', desc: '拉开左右声道，声场更开阔。', group: '空间' },
  { key: 'hall', label: '音乐厅', desc: '加入混响尾音，像在小演出厅。', group: '空间' },
  { key: 'headphone', label: '耳机 3D', desc: 'HRTF 环绕，戴耳机时定位更明显。', group: '空间' },
  { key: 'room', label: '小房间', desc: '短混响，像在卧室或书房里听。', group: '空间' },
  { key: 'cave', label: '洞穴', desc: '长尾混响 + 低频堆积，空旷回响。', group: '空间' },
  { key: 'stadium', label: '体育场', desc: '超长混响，像在大型场馆。', group: '空间' },
  { key: 'bass', label: '低音增强', desc: '加强低频，适合电子与摇滚。', group: '频段' },
  { key: 'vocal', label: '人声清晰', desc: '抬高中高频，咬字更清楚。', group: '频段' },
  { key: 'treble', label: '高音明亮', desc: '提亮高频，器乐与女声更透。', group: '频段' },
  { key: 'warm', label: '温暖模拟', desc: '柔化高频、略微加厚中低频。', group: '频段' },
  { key: 'lofi', label: '复古电话', desc: '砍掉高低频，像老收音机。', group: '频段' },
  { key: 'night', label: '深夜低扰', desc: '压缩动态并轻微降噪，适合戴耳机小声听。', group: '场景' },
  { key: 'live', label: '现场感', desc: '轻微混响 + 高频空气感，像 live 录音。', group: '场景' },
];
export const AUDIO_FX_KEYS = AUDIO_FX_PRESETS.map((item) => item.key);
export const AUDIO_FX_STORAGE = 'vela:audio-fx';
