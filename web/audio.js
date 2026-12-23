// WebAudio 3D SFX synthesizer (SOUNDS.RFF) and optional .ogg music player.

const AUDIO_FLAG_3D = 1;
const AUDIO_FLAG_LOOP = 2;
const AUDIO_FLAG_STOP_SOUND = 8;
const AUDIO_FLAG_KEEP_CHANNEL = 16;
const AUDIO_FLAG_KEEP_SOUND = 32;
const MAX_CONCURRENT_VOICES = 32;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function setParam(param, value, now) {
  if (!param) return false;
  if (typeof param.setValueAtTime === "function") {
    param.setValueAtTime(value, now);
  } else {
    param.value = value;
  }
  return true;
}

export function createAudioEngine(wasm) {
  let ctx = null;
  let masterSfxGain = 0.8;
  let sfxMuted = false;
  let musicGain = 0.45;
  let musicMuted = false;
  let soundBankReady = false;
  let disposed = false;

  const sfxCache = new Map();
  const channelVoices = new Map();
  const activeVoices = new Set();
  const ambientVoices = new Map();

  let musicEl = null;
  let musicTracks = new Map();
  let selectedTrack = "";
  let musicWanted = false;

  function ensureContext() {
    if (disposed || ctx) return ctx;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      ctx = new AudioCtx();
    } catch {
      ctx = null;
    }
    return ctx;
  }

  function unlock() {
    const ac = ensureContext();
    if (ac && ac.state === "suspended") {
      ac.resume().catch(() => {});
    }
    if (musicWanted && musicEl && musicEl.paused && !musicMuted) {
      musicEl.play().catch(() => {});
    }
  }

  function disconnectVoice(voice) {
    if (!voice || voice.stopped) return;
    voice.stopped = true;
    activeVoices.delete(voice);
    if (voice.chanId >= 0 && channelVoices.get(voice.key) === voice) {
      channelVoices.delete(voice.key);
    }
    try {
      voice.src.stop();
    } catch {
      // Source may have already finished naturally.
    }
    try {
      voice.src.disconnect();
      voice.gain.disconnect();
      if (voice.panner) voice.panner.disconnect();
    } catch {
      // Ignore already-disconnected nodes.
    }
  }

  function stopAmbientVoices() {
    for (const amb of ambientVoices.values()) {
      try {
        amb.src.stop();
      } catch {
        // Source may already be stopped.
      }
      try {
        amb.src.disconnect();
        amb.gain.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    }
    ambientVoices.clear();
  }

  function stopAllVoices() {
    for (const voice of Array.from(activeVoices)) {
      disconnectVoice(voice);
    }
    channelVoices.clear();
    stopAmbientVoices();
  }

  function updateAmbientChannels(channels) {
    if (disposed || !soundBankReady || sfxMuted || masterSfxGain <= 0 || !ctx || ctx.state !== "running") {
      if (ambientVoices.size > 0) stopAmbientVoices();
      return;
    }
    const now = ctx.currentTime;
    const seen = new Set();
    if (channels && channels.length > 0) {
      for (const ch of channels) {
        const sfxId = ch.sfxId | 0;
        const vol = clamp(ch.vol | 0, 0, 127);
        if (sfxId <= 0) continue;
        seen.add(sfxId);
        let amb = ambientVoices.get(sfxId);
        if (!amb) {
          if (vol <= 0) continue;
          const meta = getCachedSfx(sfxId);
          if (!meta) continue;
          const src = ctx.createBufferSource();
          src.buffer = meta.buffer;
          // Mandatory: all 9 E1M1 ambient SFX have loopStart == -1 in SOUNDS.RFF.
          src.loop = true;
          const gain = ctx.createGain();
          gain.gain.value = 0;
          src.connect(gain);
          gain.connect(ctx.destination);
          src.start(0);
          amb = { src, gain, relVol: Math.max(0, meta.relVol) };
          ambientVoices.set(sfxId, amb);
        }
        const target = Math.min(1.5, (vol / 127) * (amb.relVol / 100)) * masterSfxGain;
        if (typeof amb.gain.gain.setTargetAtTime === "function") {
          amb.gain.gain.setTargetAtTime(target, now, 0.05);
        } else {
          amb.gain.gain.value = target;
        }
      }
    }
    for (const [sfxId, amb] of Array.from(ambientVoices.entries())) {
      if (!seen.has(sfxId)) {
        try { amb.src.stop(); } catch {}
        try { amb.src.disconnect(); amb.gain.disconnect(); } catch {}
        ambientVoices.delete(sfxId);
      }
    }
  }

  function clearCache() {
    stopAllVoices();
    sfxCache.clear();
  }

  function setSoundBankReady(ready) {
    soundBankReady = Boolean(ready);
    clearCache();
  }

  function getCachedSfx(sfxId) {
    if (sfxCache.has(sfxId)) return sfxCache.get(sfxId);
    if (!soundBankReady || !ctx || !wasm.isReady()) return null;

    const loaded = wasm.sfxPcm(sfxId);
    if (!loaded || !loaded.pcm || loaded.pcm.byteLength === 0 || loaded.sampleRate <= 0) {
      sfxCache.set(sfxId, null);
      return null;
    }

    const pcm = loaded.pcm;
    const buffer = ctx.createBuffer(1, pcm.byteLength, loaded.sampleRate);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < pcm.byteLength; i++) {
      ch[i] = (pcm[i] - 128) / 128.0;
    }

    const entry = {
      buffer,
      sampleRate: loaded.sampleRate,
      relVol: loaded.relVol,
      pitchQ16: loaded.pitchQ16,
      pitchRange: loaded.pitchRange,
      loopStart: loaded.loopStart,
    };
    sfxCache.set(sfxId, entry);
    return entry;
  }

  function evictOldestIfFull() {
    while (activeVoices.size >= MAX_CONCURRENT_VOICES) {
      const oldest = activeVoices.values().next().value;
      if (!oldest) break;
      disconnectVoice(oldest);
    }
  }

  function playEvent(evt) {
    if (disposed || !soundBankReady || sfxMuted || masterSfxGain <= 0) return;
    if (!ctx || ctx.state !== "running") return;

    const chanId = evt.chanId | 0;
    const flags = evt.flags | 0;
    const emitter = evt.emitter ?? 0;
    if (flags & AUDIO_FLAG_STOP_SOUND) {
      for (const voice of activeVoices) {
        if (voice.emitter === emitter && voice.sfxId === evt.sfxId) disconnectVoice(voice);
      }
      return;
    }
    const key = emitter * 65536 + chanId;
    const prev = chanId >= 0 && channelVoices.get(key);
    if (prev && (flags & AUDIO_FLAG_KEEP_CHANNEL)) return;
    if (prev && (flags & AUDIO_FLAG_KEEP_SOUND) && prev.sfxId === evt.sfxId) return;
    const meta = getCachedSfx(evt.sfxId);
    if (!meta) return;
    if (prev) disconnectVoice(prev);
    evictOldestIfFull();

    const src = ctx.createBufferSource();
    src.buffer = meta.buffer;

    const baseRate = evt.pitchQ16 > 0 ? evt.pitchQ16 / 65536 : (meta.pitchQ16 > 0 ? meta.pitchQ16 / 65536 : 1.0);
    const jitter = meta.pitchRange > 0 ? ((Math.random() * 2 - 1) * meta.pitchRange) / 65536 : 0;
    src.playbackRate.value = clamp(baseRate + jitter, 0.05, 16.0);

    // Match NBlood sfx.cpp:179: chanId < 0 forces one-shot so unkeyed sounds cannot loop forever.
    if (chanId >= 0 && ((flags & AUDIO_FLAG_LOOP) !== 0 || meta.loopStart >= 0)) {
      src.loop = true;
      src.loopStart = clamp(Math.max(0, meta.loopStart) / meta.sampleRate, 0, Math.max(0, meta.buffer.duration - 0.001));
      src.loopEnd = meta.buffer.duration;
    } else {
      src.loop = false;
    }

    const gain = ctx.createGain();
    // Retail SFX.relVol spans 10..350 (percentage-like scale), not 0..255.
    const rawGain = Math.min(1.5, ((evt.vol ?? 255) / 255) * (Math.max(0, meta.relVol) / 100));
    gain.gain.value = rawGain * masterSfxGain;

    let panner = null;
    if ((flags & AUDIO_FLAG_3D) !== 0 && evt.pos) {
      panner = ctx.createPanner();
      panner.panningModel = "HRTF";
      panner.distanceModel = "inverse";
      panner.refDistance = 4.0;
      panner.maxDistance = 128.0;
      panner.rolloffFactor = 1.0;
      const now = ctx.currentTime;
      if (!setParam(panner.positionX, evt.pos[0], now) && panner.setPosition) {
        panner.setPosition(evt.pos[0], evt.pos[1], evt.pos[2]);
      } else {
        setParam(panner.positionY, evt.pos[1], now);
        setParam(panner.positionZ, evt.pos[2], now);
      }
      src.connect(gain);
      gain.connect(panner);
      panner.connect(ctx.destination);
    } else {
      src.connect(gain);
      gain.connect(ctx.destination);
    }

    const voice = { src, gain, panner, chanId, key, emitter, sfxId: evt.sfxId, stopped: false };
    activeVoices.add(voice);
    if (chanId >= 0) channelVoices.set(key, voice);
    src.onended = () => disconnectVoice(voice);
    src.start(0);
  }

  function playEvents(events) {
    if (!events || events.length === 0) return;
    for (const evt of events) {
      playEvent(evt);
    }
  }

  function updateListener(eyePos, viewYaw, pitchRad) {
    if (disposed || !ctx || !eyePos) return;
    const listener = ctx.listener;
    if (!listener) return;
    const now = ctx.currentTime;
    const cp = Math.cos(pitchRad);
    const sp = Math.sin(pitchRad);
    const sy = Math.sin(viewYaw);
    const cy = Math.cos(viewYaw);
    const fx = sy * cp;
    const fy = sp;
    const fz = -cy * cp;
    const ux = -sy * sp;
    const uy = cp;
    const uz = cy * sp;

    if (setParam(listener.positionX, eyePos[0], now)) {
      setParam(listener.positionY, eyePos[1], now);
      setParam(listener.positionZ, eyePos[2], now);
    } else if (listener.setPosition) {
      listener.setPosition(eyePos[0], eyePos[1], eyePos[2]);
    }

    if (setParam(listener.forwardX, fx, now)) {
      setParam(listener.forwardY, fy, now);
      setParam(listener.forwardZ, fz, now);
      setParam(listener.upX, ux, now);
      setParam(listener.upY, uy, now);
      setParam(listener.upZ, uz, now);
    } else if (listener.setOrientation) {
      listener.setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  function ensureMusicEl() {
    if (musicEl) return musicEl;
    musicEl = new Audio();
    musicEl.loop = true;
    musicEl.preload = "auto";
    musicEl.volume = musicMuted ? 0 : musicGain;
    return musicEl;
  }

  function syncMusicState() {
    if (!musicEl) return;
    musicEl.volume = musicMuted ? 0 : musicGain;
    if (!musicWanted || musicMuted || !selectedTrack || !musicTracks.has(selectedTrack)) {
      musicEl.pause();
    } else if (musicEl.paused) {
      musicEl.play().catch(() => {});
    }
  }

  function setMusicTrack(name, dataBuffer) {
    const upper = name.toUpperCase();
    const prev = musicTracks.get(upper);
    if (prev) URL.revokeObjectURL(prev);
    const blob = new Blob([dataBuffer], { type: "audio/ogg" });
    musicTracks.set(upper, URL.createObjectURL(blob));
    if (!selectedTrack || selectedTrack === upper || upper === "BLOOD02.OGG") {
      selectTrack(upper);
    }
  }

  function clearMusicTracks() {
    if (musicEl) {
      musicEl.pause();
      musicEl.removeAttribute("src");
      musicEl.load();
    }
    for (const url of musicTracks.values()) {
      URL.revokeObjectURL(url);
    }
    musicTracks.clear();
    selectedTrack = "";
  }

  function selectTrack(name) {
    const upper = name ? name.toUpperCase() : "";
    if (!upper || !musicTracks.has(upper)) {
      selectedTrack = "";
      if (musicEl) musicEl.pause();
      return;
    }
    selectedTrack = upper;
    const el = ensureMusicEl();
    if (el.src !== musicTracks.get(upper)) {
      el.src = musicTracks.get(upper);
    }
    syncMusicState();
  }

  function setMusicActive(active) {
    musicWanted = Boolean(active);
    syncMusicState();
  }

  function setSfxVolume(v) {
    masterSfxGain = clamp(Number(v) || 0, 0, 1);
    if (masterSfxGain <= 0) stopAmbientVoices();
  }

  function setSfxMuted(muted) {
    sfxMuted = Boolean(muted);
    if (sfxMuted) stopAllVoices();
  }

  function setMusicVolume(v) {
    musicGain = clamp(Number(v) || 0, 0, 1);
    syncMusicState();
  }

  function setMusicMuted(muted) {
    musicMuted = Boolean(muted);
    syncMusicState();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stopAllVoices();
    clearMusicTracks();
    sfxCache.clear();
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
    }
  }

  return {
    unlock,
    setSoundBankReady,
    clearCache,
    playEvents,
    updateAmbientChannels,
    updateListener,
    stopAllVoices,
    stopAmbientVoices,
    setMusicTrack,
    clearMusicTracks,
    selectTrack,
    getTrackNames: () => Array.from(musicTracks.keys()).sort((a, b) => a.localeCompare(b)),
    getSelectedTrack: () => selectedTrack,
    setMusicActive,
    setSfxVolume,
    setSfxMuted,
    setMusicVolume,
    setMusicMuted,
    isSoundBankReady: () => soundBankReady,
    getActiveVoiceCount: () => activeVoices.size,
    dispose,
  };
}
