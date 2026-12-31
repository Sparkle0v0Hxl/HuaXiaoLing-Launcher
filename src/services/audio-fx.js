'use strict';

/**
 * 音效服务：Web Audio 音效链（对齐网易云鲸云音效）、音量 / 静音、无损切回原声。
 */

const AUDIO_FX_PRESETS = [
  { key: 'off', label: '原声', desc: '纯净直出，彻底脱离音效链，保持原始音色。', group: '基础' },
  { key: 'wide', label: '沉浸环绕', desc: '立体声场展宽 + 轻度空间包裹，低频稳居中轴。', group: '鲸云' },
  { key: 'headphone', label: '3D 丽音', desc: 'HRTF 空间环绕 + 高频空气感，戴耳机定位更立体。', group: '鲸云' },
  { key: 'bass', label: '超重低音', desc: '55Hz 亚低频下潜 + 120Hz 弹性低音，配压限防破音。', group: '鲸云' },
  { key: 'vocal', label: '纯净人声', desc: '滤除低频浑浊，突出人声存在感与咬字细节。', group: '鲸云' },
  { key: 'vinyl', label: '黑胶唱片', desc: '温暖中低频 + 模拟磁带谐波，高频柔滑耐听。', group: '鲸云' },
  { key: 'acg', label: '二次元', desc: '女声与器乐通透提亮，低频紧致，适合 ACG 与 OST。', group: '鲸云' },
  { key: 'live', label: '演唱会现场', desc: '自然大厅混响 + 空气感高架，还原 Live 氛围。', group: '声场' },
  { key: 'hall', label: '音乐厅', desc: '温暖宽广的经典厅堂混响，尾音柔和不刺耳。', group: '声场' },
  { key: 'car', label: '车载环绕', desc: '模拟车厢低频补偿与包围声场，动态更饱满。', group: '声场' },
  { key: 'room', label: '录音棚', desc: '极短早反射近场听感，干净紧致。', group: '声场' },
  { key: 'stadium', label: '体育场', desc: '大型场馆预延迟与长尾混响，气势宏大。', group: '声场' },
  { key: 'cave', label: '空灵回响', desc: '深邃长尾混响 + 低频氛围，空旷沉浸。', group: '声场' },
  { key: 'treble', label: '清澈高音', desc: '提亮 6kHz/12kHz 空气感，细节更清透。', group: '场景' },
  { key: 'warm', label: '温暖电子管', desc: '柔和削去齿音毛刺，中低频更厚润。', group: '场景' },
  { key: 'night', label: '深夜助眠', desc: '压缩音量起伏并柔化高频，小声听也不累耳。', group: '场景' },
  { key: 'lofi', label: '复古收音机', desc: '经典带通滤波 + 温暖饱和，怀旧质感。', group: '场景' },
];
const AUDIO_FX_KEYS = AUDIO_FX_PRESETS.map((item) => item.key);
const AUDIO_FX_STORAGE = 'vela:audio-fx';

function saveSoundSettings() {
  try {
    localStorage.setItem('vela:sound-settings', JSON.stringify(state.sound));
  } catch {
    /* optional local preference */
  }
}

function saveAudioFx() {
  try {
    localStorage.setItem(AUDIO_FX_STORAGE, JSON.stringify(state.audioFx));
  } catch {
    /* optional local preference */
  }
}

function audioFxLabel() {
  const preset = AUDIO_FX_PRESETS.find((item) => item.key === state.audioFx.preset);
  return state.audioFx.preset === 'off' ? '原声' : preset ? preset.label : '原声';
}

/* ---------- Web Audio 音效链 ---------- */

let audioFxGraph = null;
let audioFxOrbit = null;
let audioFxFallback = false;

function applySongVolume() {
  const audio = document.querySelector('#song-audio');
  if (!audio) return;
  audio.volume = Math.max(0, Math.min(1, state.songVolume / 100));
  audio.muted = Boolean(state.songMuted);
  syncVolumeUi();
}

function syncVolumeUi() {
  const muted = Boolean(state.songMuted);
  const value = String(Math.round(state.songVolume));

  const miniRange = document.querySelector('#mini-volume');
  if (miniRange && document.activeElement !== miniRange) miniRange.value = value;
  const miniValue = document.querySelector('#mini-volume-value');
  if (miniValue) miniValue.textContent = muted ? '静音' : value;

  const mainRange = document.querySelector('#song-volume-main');
  if (mainRange && document.activeElement !== mainRange) mainRange.value = value;
  const mainValue = document.querySelector('#song-volume-main-value');
  if (mainValue) mainValue.textContent = muted ? '静音' : `${value}%`;

  const settingsRange = document.querySelector('#song-volume');
  if (settingsRange && document.activeElement !== settingsRange) settingsRange.value = value;
  const settingsValue = document.querySelector('#song-volume-value');
  if (settingsValue) settingsValue.textContent = `${value}%`;

  const iconHref = muted || state.songVolume === 0 ? '#i-volume-x' : '#i-volume';
  document
    .querySelectorAll('#mini-volume-use, #song-mute-use, #dock-volume-use')
    .forEach((use) => {
      use.setAttribute('href', iconHref);
    });

  const fxOn = state.audioFx.preset !== 'off';
  const fxLabel = audioFxLabel();
  document.querySelectorAll('.song-fx-btn').forEach((button) => {
    button.classList.toggle('active', fxOn);
    const span = button.querySelector('span');
    if (span) span.textContent = fxOn ? fxLabel : '音效';
  });
  document.querySelectorAll('[data-action="open-audio-fx"].mini-btn').forEach((button) => {
    button.classList.toggle('active', state.audioFx.preset !== 'off');
  });
  document.querySelectorAll('[data-action="mini-mute"], [data-action="song-mute"]').forEach((button) => {
    button.classList.toggle('is-muted', muted);
    button.title = muted ? '取消静音' : '静音';
  });
}

function setSongVolume(value) {
  const next = Math.max(0, Math.min(100, Number(value) || 0));
  state.songVolume = next;
  if (next > 0) state.songMuted = false;
  try {
    localStorage.setItem('vela:song-volume', String(next));
    localStorage.setItem('vela:song-muted', state.songMuted ? '1' : '0');
  } catch {
    /* optional local preference */
  }
  applySongVolume();
}

function toggleSongMute() {
  state.songMuted = !state.songMuted;
  try {
    localStorage.setItem('vela:song-muted', state.songMuted ? '1' : '0');
  } catch {
    /* optional local preference */
  }
  applySongVolume();
  return state.songMuted;
}

function makeReverbImpulse(context, seconds = 2.2, decay = 2.8, damping = 0.45) {
  const rate = context.sampleRate;
  const length = Math.max(1, Math.floor(rate * seconds));
  const impulse = context.createBuffer(2, length, rate);
  const damp = Math.max(0.05, Math.min(0.92, damping));
  for (let channel = 0; channel < 2; channel += 1) {
    const data = impulse.getChannelData(channel);
    let lp = 0;
    for (let index = 0; index < length; index += 1) {
      const env = Math.pow(1 - index / length, decay);
      const white = Math.random() * 2 - 1;
      lp = lp * damp + white * (1 - damp);
      data[index] = lp * env;
    }
  }
  return impulse;
}

function makeSoftClipCurve(drive = 1.6) {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i += 1) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = ((1 + drive) * x) / (1 + drive * Math.abs(x));
  }
  return curve;
}

function ensureAudioFxGraph(audio) {
  if (audioFxGraph && audioFxGraph.audio === audio) return audioFxGraph;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (String(audio.getAttribute('crossorigin') || '') !== 'anonymous') return null;
  if (audio.readyState < 2) return null;
  try {
    const context = new AudioCtor();
    const source = context.createMediaElementSource(audio);
    const input = context.createGain();
    const output = context.createGain();
    const limiter = context.createDynamicsCompressor();
    limiter.threshold.value = -1.2;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.12;
    input.connect(output);
    output.connect(limiter);
    limiter.connect(context.destination);
    source.connect(input);
    audioFxGraph = { audio, context, source, input, output, limiter, chain: [] };
    return audioFxGraph;
  } catch {
    return null;
  }
}

function clearAudioFxChain(graph) {
  if (audioFxOrbit) {
    clearInterval(audioFxOrbit);
    audioFxOrbit = null;
  }
  for (const node of graph.chain) {
    try {
      node.disconnect();
    } catch {
      /* already detached */
    }
  }
  graph.chain = [];
  try {
    graph.input.disconnect();
  } catch {
    /* ignore */
  }
}

function buildAudioFxChain(graph, preset, intensity) {
  const { context, input, output } = graph;
  clearAudioFxChain(graph);
  const amount = Math.max(0, Math.min(1, intensity / 100));
  if (preset === 'off' || amount <= 0) {
    input.connect(output);
    return;
  }

  if (preset === 'wide') {
    const lowMono = context.createBiquadFilter();
    lowMono.type = 'lowpass';
    lowMono.frequency.value = 160;
    const highPass = context.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.value = 160;
    const splitter = context.createChannelSplitter(2);
    const merger = context.createChannelMerger(2);
    const left = context.createGain();
    const right = context.createGain();
    const delayR = context.createDelay(0.1);
    const crossL = context.createGain();
    const crossR = context.createGain();
    const air = context.createBiquadFilter();
    const dry = context.createGain();
    const wet = context.createGain();
    const reverb = context.createConvolver();
    left.gain.value = 1 + 0.22 * amount;
    right.gain.value = 1 + 0.22 * amount;
    delayR.delayTime.value = 0.006 + 0.01 * amount;
    crossL.gain.value = -0.16 * amount;
    crossR.gain.value = -0.16 * amount;
    air.type = 'highshelf';
    air.frequency.value = 8500;
    air.gain.value = 1.5 + 2.5 * amount;
    dry.gain.value = 1 - 0.1 * amount;
    wet.gain.value = 0.14 * amount;
    reverb.buffer = makeReverbImpulse(context, 0.9, 3.6, 0.55);

    input.connect(lowMono);
    lowMono.connect(output);
    input.connect(highPass);
    highPass.connect(splitter);
    splitter.connect(left, 0);
    left.connect(merger, 0, 0);
    splitter.connect(crossL, 1);
    crossL.connect(merger, 0, 0);
    splitter.connect(delayR, 1);
    delayR.connect(right);
    right.connect(merger, 0, 1);
    splitter.connect(crossR, 0);
    crossR.connect(merger, 0, 1);
    merger.connect(air);
    air.connect(dry);
    dry.connect(output);
    air.connect(reverb);
    reverb.connect(wet);
    wet.connect(output);
    graph.chain.push(lowMono, highPass, splitter, merger, left, right, delayR, crossL, crossR, air, dry, wet, reverb);
    return;
  }

  if (preset === 'headphone') {
    const dry = context.createGain();
    const panner = context.createPanner();
    const shimmer = context.createBiquadFilter();
    const wet = context.createGain();
    const reverb = context.createConvolver();
    dry.gain.value = 0.72 - 0.18 * amount;
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1;
    panner.maxDistance = 6;
    panner.rolloffFactor = 0.55;
    shimmer.type = 'highshelf';
    shimmer.frequency.value = 9000;
    shimmer.gain.value = 1.8 + 3.2 * amount;
    wet.gain.value = 0.12 + 0.16 * amount;
    reverb.buffer = makeReverbImpulse(context, 1.1, 3.4, 0.5);
    input.connect(dry);
    dry.connect(shimmer);
    input.connect(panner);
    panner.connect(shimmer);
    shimmer.connect(output);
    panner.connect(reverb);
    reverb.connect(wet);
    wet.connect(output);
    graph.chain.push(dry, panner, shimmer, wet, reverb);
    const radius = 0.5 + 0.85 * amount;
    let angle = 0;
    const orbit = () => {
      angle += 0.04;
      const x = Math.sin(angle) * radius;
      const z = Math.cos(angle) * radius - 0.55;
      try {
        panner.positionX.setTargetAtTime(x, context.currentTime, 0.14);
        panner.positionZ.setTargetAtTime(z, context.currentTime, 0.14);
      } catch {
        panner.setPosition(x, 0, z);
      }
    };
    orbit();
    audioFxOrbit = setInterval(orbit, 90);
    return;
  }

  if (preset === 'bass') {
    const sub = context.createBiquadFilter();
    const punch = context.createBiquadFilter();
    const mud = context.createBiquadFilter();
    const compressor = context.createDynamicsCompressor();
    sub.type = 'lowshelf';
    sub.frequency.value = 58;
    sub.gain.value = 3 + 7.5 * amount;
    punch.type = 'peaking';
    punch.frequency.value = 120;
    punch.Q.value = 1.0;
    punch.gain.value = 2 + 4.5 * amount;
    mud.type = 'peaking';
    mud.frequency.value = 340;
    mud.Q.value = 1.2;
    mud.gain.value = -(1 + 2 * amount);
    compressor.threshold.value = -14;
    compressor.ratio.value = 3.5;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.18;
    input.connect(sub);
    sub.connect(punch);
    punch.connect(mud);
    mud.connect(compressor);
    compressor.connect(output);
    graph.chain.push(sub, punch, mud, compressor);
    return;
  }

  if (preset === 'vocal') {
    const highpass = context.createBiquadFilter();
    const mudCut = context.createBiquadFilter();
    const presence = context.createBiquadFilter();
    const clarity = context.createBiquadFilter();
    const comp = context.createDynamicsCompressor();
    highpass.type = 'highpass';
    highpass.frequency.value = 85;
    mudCut.type = 'peaking';
    mudCut.frequency.value = 280;
    mudCut.Q.value = 1.1;
    mudCut.gain.value = -(1 + 2.5 * amount);
    presence.type = 'peaking';
    presence.frequency.value = 2800;
    presence.Q.value = 1.15;
    presence.gain.value = 2.5 + 5.5 * amount;
    clarity.type = 'highshelf';
    clarity.frequency.value = 6500;
    clarity.gain.value = 1.2 + 3.2 * amount;
    comp.threshold.value = -18;
    comp.ratio.value = 2.6;
    input.connect(highpass);
    highpass.connect(mudCut);
    mudCut.connect(presence);
    presence.connect(clarity);
    clarity.connect(comp);
    comp.connect(output);
    graph.chain.push(highpass, mudCut, presence, clarity, comp);
    return;
  }

  if (preset === 'vinyl') {
    const hp = context.createBiquadFilter();
    const warmth = context.createBiquadFilter();
    const rolloff = context.createBiquadFilter();
    const shaper = context.createWaveShaper();
    const dry = context.createGain();
    const wet = context.createGain();
    const reverb = context.createConvolver();
    hp.type = 'highpass';
    hp.frequency.value = 42;
    warmth.type = 'peaking';
    warmth.frequency.value = 240;
    warmth.Q.value = 0.85;
    warmth.gain.value = 2 + 4 * amount;
    rolloff.type = 'lowpass';
    rolloff.frequency.value = 13500 - 4500 * amount;
    rolloff.Q.value = 0.7;
    shaper.curve = makeSoftClipCurve(0.8 + 1.8 * amount);
    shaper.oversample = '2x';
    dry.gain.value = 0.92;
    wet.gain.value = 0.1 + 0.16 * amount;
    reverb.buffer = makeReverbImpulse(context, 0.75, 4.2, 0.65);
    input.connect(hp);
    hp.connect(warmth);
    warmth.connect(shaper);
    shaper.connect(rolloff);
    rolloff.connect(dry);
    dry.connect(output);
    rolloff.connect(reverb);
    reverb.connect(wet);
    wet.connect(output);
    graph.chain.push(hp, warmth, shaper, rolloff, dry, wet, reverb);
    return;
  }

  if (preset === 'acg') {
    const tightBass = context.createBiquadFilter();
    const vocalSweet = context.createBiquadFilter();
    const sparkle = context.createBiquadFilter();
    const air = context.createBiquadFilter();
    tightBass.type = 'peaking';
    tightBass.frequency.value = 95;
    tightBass.Q.value = 1.2;
    tightBass.gain.value = 1.5 + 3.5 * amount;
    vocalSweet.type = 'peaking';
    vocalSweet.frequency.value = 3400;
    vocalSweet.Q.value = 1.0;
    vocalSweet.gain.value = 1.8 + 3.8 * amount;
    sparkle.type = 'highshelf';
    sparkle.frequency.value = 7500;
    sparkle.gain.value = 2 + 4.2 * amount;
    air.type = 'peaking';
    air.frequency.value = 13000;
    air.Q.value = 0.9;
    air.gain.value = 1 + 2.8 * amount;
    input.connect(tightBass);
    tightBass.connect(vocalSweet);
    vocalSweet.connect(sparkle);
    sparkle.connect(air);
    air.connect(output);
    graph.chain.push(tightBass, vocalSweet, sparkle, air);
    return;
  }

  if (preset === 'car') {
    const low = context.createBiquadFilter();
    const mid = context.createBiquadFilter();
    const splitter = context.createChannelSplitter(2);
    const merger = context.createChannelMerger(2);
    const delayR = context.createDelay(0.1);
    const comp = context.createDynamicsCompressor();
    low.type = 'lowshelf';
    low.frequency.value = 110;
    low.gain.value = 2.5 + 5.5 * amount;
    mid.type = 'peaking';
    mid.frequency.value = 2200;
    mid.Q.value = 1.0;
    mid.gain.value = 1 + 2.5 * amount;
    delayR.delayTime.value = 0.005 + 0.007 * amount;
    comp.threshold.value = -16;
    comp.ratio.value = 3.2;
    input.connect(low);
    low.connect(mid);
    mid.connect(splitter);
    splitter.connect(merger, 0, 0);
    splitter.connect(delayR, 1);
    delayR.connect(merger, 0, 1);
    merger.connect(comp);
    comp.connect(output);
    graph.chain.push(low, mid, splitter, delayR, merger, comp);
    return;
  }

  if (preset === 'hall') {
    const dry = context.createGain();
    const wet = context.createGain();
    const pre = context.createDelay(0.15);
    const convolver = context.createConvolver();
    dry.gain.value = 1 - 0.22 * amount;
    wet.gain.value = 0.26 + 0.45 * amount;
    pre.delayTime.value = 0.018 + 0.016 * amount;
    convolver.buffer = makeReverbImpulse(context, 2.4, 2.7, 0.52);
    input.connect(dry);
    dry.connect(output);
    input.connect(pre);
    pre.connect(convolver);
    convolver.connect(wet);
    wet.connect(output);
    graph.chain.push(dry, wet, pre, convolver);
    return;
  }

  if (preset === 'room') {
    const dry = context.createGain();
    const wet = context.createGain();
    const convolver = context.createConvolver();
    dry.gain.value = 1 - 0.14 * amount;
    wet.gain.value = 0.14 + 0.24 * amount;
    convolver.buffer = makeReverbImpulse(context, 0.55, 4.8, 0.5);
    input.connect(dry);
    dry.connect(output);
    input.connect(convolver);
    convolver.connect(wet);
    wet.connect(output);
    graph.chain.push(dry, wet, convolver);
    return;
  }

  if (preset === 'cave') {
    const dry = context.createGain();
    const wet = context.createGain();
    const convolver = context.createConvolver();
    const low = context.createBiquadFilter();
    dry.gain.value = 1 - 0.28 * amount;
    wet.gain.value = 0.34 + 0.48 * amount;
    low.type = 'lowshelf';
    low.frequency.value = 220;
    low.gain.value = 1.5 + 4 * amount;
    convolver.buffer = makeReverbImpulse(context, 4.2, 1.8, 0.62);
    input.connect(dry);
    dry.connect(output);
    input.connect(convolver);
    convolver.connect(low);
    low.connect(wet);
    wet.connect(output);
    graph.chain.push(dry, wet, convolver, low);
    return;
  }

  if (preset === 'stadium') {
    const dry = context.createGain();
    const wet = context.createGain();
    const convolver = context.createConvolver();
    const pre = context.createDelay(0.3);
    dry.gain.value = 1 - 0.32 * amount;
    wet.gain.value = 0.3 + 0.52 * amount;
    pre.delayTime.value = 0.03 + 0.045 * amount;
    convolver.buffer = makeReverbImpulse(context, 5.2, 1.35, 0.58);
    input.connect(dry);
    dry.connect(output);
    input.connect(pre);
    pre.connect(convolver);
    convolver.connect(wet);
    wet.connect(output);
    graph.chain.push(dry, wet, convolver, pre);
    return;
  }

  if (preset === 'treble') {
    const shelf = context.createBiquadFilter();
    const air = context.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = 6000;
    shelf.gain.value = 2 + 6.5 * amount;
    air.type = 'highshelf';
    air.frequency.value = 12000;
    air.gain.value = 1 + 3.5 * amount;
    input.connect(shelf);
    shelf.connect(air);
    air.connect(output);
    graph.chain.push(shelf, air);
    return;
  }

  if (preset === 'warm') {
    const low = context.createBiquadFilter();
    const cut = context.createBiquadFilter();
    const shaper = context.createWaveShaper();
    low.type = 'lowshelf';
    low.frequency.value = 180;
    low.gain.value = 1.5 + 4 * amount;
    cut.type = 'highshelf';
    cut.frequency.value = 6800;
    cut.gain.value = -(1.2 + 4.5 * amount);
    shaper.curve = makeSoftClipCurve(0.4 + 1.0 * amount);
    input.connect(low);
    low.connect(shaper);
    shaper.connect(cut);
    cut.connect(output);
    graph.chain.push(low, shaper, cut);
    return;
  }

  if (preset === 'lofi') {
    const hp = context.createBiquadFilter();
    const lp = context.createBiquadFilter();
    const shaper = context.createWaveShaper();
    hp.type = 'highpass';
    hp.frequency.value = 380;
    lp.type = 'lowpass';
    lp.frequency.value = 3200;
    shaper.curve = makeSoftClipCurve(1 + 5 * amount);
    input.connect(hp);
    hp.connect(lp);
    lp.connect(shaper);
    shaper.connect(output);
    graph.chain.push(hp, lp, shaper);
    return;
  }

  if (preset === 'night') {
    const hp = context.createBiquadFilter();
    const lp = context.createBiquadFilter();
    const compressor = context.createDynamicsCompressor();
    const gain = context.createGain();
    hp.type = 'highpass';
    hp.frequency.value = 60;
    lp.type = 'highshelf';
    lp.frequency.value = 8000;
    lp.gain.value = -(1.5 + 3.5 * amount);
    compressor.threshold.value = -28 - 10 * amount;
    compressor.ratio.value = 5.5;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.22;
    gain.gain.value = 1 + 0.3 * amount;
    input.connect(hp);
    hp.connect(lp);
    lp.connect(compressor);
    compressor.connect(gain);
    gain.connect(output);
    graph.chain.push(hp, lp, compressor, gain);
    return;
  }

  if (preset === 'live') {
    const dry = context.createGain();
    const wet = context.createGain();
    const pre = context.createDelay(0.15);
    const air = context.createBiquadFilter();
    const convolver = context.createConvolver();
    dry.gain.value = 1 - 0.18 * amount;
    wet.gain.value = 0.2 + 0.34 * amount;
    pre.delayTime.value = 0.015 + 0.015 * amount;
    air.type = 'highshelf';
    air.frequency.value = 8000;
    air.gain.value = 1.2 + 3 * amount;
    convolver.buffer = makeReverbImpulse(context, 1.7, 2.9, 0.48);
    input.connect(dry);
    dry.connect(air);
    air.connect(output);
    input.connect(pre);
    pre.connect(convolver);
    convolver.connect(wet);
    wet.connect(output);
    graph.chain.push(dry, wet, pre, air, convolver);
    return;
  }

  input.connect(output);
}

let audioFxWatchdog = null;

function clearFxWatchdog() {
  if (audioFxWatchdog) {
    clearTimeout(audioFxWatchdog);
    audioFxWatchdog = null;
  }
}

function armFxWatchdog(audio) {
  clearFxWatchdog();
  if (state.audioFx.preset === 'off') return;
  const startTime = audio.currentTime;
  audioFxWatchdog = setTimeout(() => {
    audioFxWatchdog = null;
    if (state.audioFx.preset === 'off') return;
    if (audio.paused) return;
    if (Math.abs(audio.currentTime - startTime) > 0.05) return;
    disableAudioFxOnError();
  }, 1800);
}

function applyAudioFx() {
  const audio = document.querySelector('#song-audio');
  if (!audio) return;
  const fx = state.audioFx;
  if (fx.preset === 'off' || !fx.enabled) {
    clearFxWatchdog();
    if (audioFxGraph) buildAudioFxChain(audioFxGraph, 'off', 0);
    document.body.dataset.audioFx = 'off';
    return;
  }
  if (audioFxFallback) {
    document.body.dataset.audioFx = 'off';
    return;
  }
  const graph = ensureAudioFxGraph(audio);
  if (!graph) return;
  if (graph.context.state === 'suspended') graph.context.resume().catch(() => {});
  buildAudioFxChain(graph, fx.preset, fx.intensity);
  document.body.dataset.audioFx = fx.preset;
  if (!audio.paused) armFxWatchdog(audio);
}

function reloadSongForFx(resumeState = null) {
  const audio = document.querySelector('#song-audio');
  const song = currentSongEntry();
  if (!audio || !song?.url) return;
  const time = resumeState ? resumeState.time : audio.currentTime || 0;
  const wasPlaying = resumeState ? resumeState.wasPlaying : Boolean(audio.src) && !audio.paused;
  audio.dataset.songKey = `${state.songIndex}:${song.url}`;
  audio.src = song.url;
  audio.load();
  audio.addEventListener(
    'loadedmetadata',
    () => {
      if (time > 0) {
        try {
          audio.currentTime = time;
        } catch {
          /* ignore */
        }
      }
      if (wasPlaying) audio.play().catch(() => {});
    },
    { once: true }
  );
}

function detachAudioFxGraphAndResetAudio() {
  const old = document.querySelector('#song-audio');
  const resumeState = old
    ? {
        time: Number.isFinite(old.currentTime) ? old.currentTime : 0,
        wasPlaying: Boolean(old.src) && !old.paused,
      }
    : null;
  if (audioFxGraph) {
    try {
      clearAudioFxChain(audioFxGraph);
    } catch {
      /* ignore */
    }
    try {
      audioFxGraph.context.close().catch(() => {});
    } catch {
      /* already closed */
    }
    audioFxGraph = null;
  }
  replaceTaintedAudioElement();
  applySongVolume();
  try {
    if (typeof bindSongLyrics === 'function') bindSongLyrics();
  } catch {
    /* song view may not be mounted */
  }
  return resumeState;
}

function setAudioFxPreset(preset) {
  const next = AUDIO_FX_KEYS.includes(preset) ? preset : 'off';
  state.audioFx.preset = next;
  state.audioFx.enabled = next !== 'off';
  if (next !== 'off') audioFxFallback = false;
  saveAudioFx();

  const audio = document.querySelector('#song-audio');
  const needsCors = next !== 'off' && !audioFxFallback;
  if (audio) {
    const hasCors = audio.getAttribute('crossorigin');
    if (needsCors && hasCors !== 'anonymous') {
      audio.setAttribute('crossorigin', 'anonymous');
      reloadSongForFx();
    } else if (!needsCors) {
      if (audioFxGraph) {
        const resumeState = detachAudioFxGraphAndResetAudio();
        reloadSongForFx(resumeState);
      } else if (hasCors !== null) {
        audio.removeAttribute('crossorigin');
        reloadSongForFx();
      }
    }
  }
  applyAudioFx();
  updateSongChrome();
  return next;
}

function setAudioFxIntensity(value) {
  const next = Math.max(0, Math.min(100, Number(value) || 0));
  state.audioFx.intensity = next;
  saveAudioFx();
  applyAudioFx();
  return next;
}

function disableAudioFxOnError() {
  if (audioFxFallback) return;
  if (state.audioFx.preset === 'off') return;
  audioFxFallback = true;
  state.audioFx.preset = 'off';
  state.audioFx.enabled = false;
  saveAudioFx();
  const resumeState = detachAudioFxGraphAndResetAudio();
  document.body.dataset.audioFx = 'off';
  reloadSongForFx(resumeState);
  console.info('[音效] 当前音源不支持跨域读取，已自动切回原声');
}

function replaceTaintedAudioElement() {
  const old = document.querySelector('#song-audio');
  if (!old) return;
  try {
    const volume = old.volume;
    const muted = old.muted;
    const playbackRate = old.playbackRate || 1;
    const loop = old.loop;
    try {
      old.pause();
      old.removeAttribute('src');
      old.load();
    } catch {
      /* ignore */
    }
    const fresh = old.cloneNode(false);
    fresh.removeAttribute('crossorigin');
    fresh.removeAttribute('src');
    delete fresh.dataset.chromeBound;
    delete fresh.dataset.fxErrorBound;
    delete fresh.dataset.songKey;
    fresh.volume = volume;
    fresh.muted = muted;
    fresh.playbackRate = playbackRate;
    fresh.loop = loop;
    old.replaceWith(fresh);
  } catch {
    /* DOM 替换失败就退回旧行为 */
  }
}
