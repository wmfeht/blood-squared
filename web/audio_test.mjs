import assert from "node:assert/strict";
import { createAudioEngine } from "./audio.js";
import { decodeAudioEvents } from "./wasm_buffers.js";

const sources = [];
const node = () => ({ connect() {}, disconnect() {} });

class TestContext {
  state = "running";
  createBuffer() {
    return { getChannelData: () => new Float32Array(1) };
  }
  createBufferSource() {
    const source = {
      ...node(),
      playbackRate: {},
      start() {},
      stop() { this.stopped = true; },
    };
    sources.push(source);
    return source;
  }
  createGain() { return { ...node(), gain: {} }; }
  createPanner() { return node(); }
  async close() {}
}

const engine = createAudioEngine({
  isReady: () => true,
  sfxPcm: () => ({ pcm: new Uint8Array([128]), sampleRate: 11025, relVol: 100, loopStart: -1 }),
});
const previous = globalThis.window;
try {
  globalThis.window = { AudioContext: TestContext };
  engine.unlock();
  engine.setSoundBankReady(true);
  const buffer = new ArrayBuffer(28);
  const event = new DataView(buffer);
  event.setInt32(0, 100, true);
  event.setUint8(20, 1);
  event.setUint8(21, 255);
  for (const emitter of [1, 2, 0, 1]) {
    event.setUint16(22, emitter, true);
    engine.playEvents(decodeAudioEvents(buffer, 0, 1));
  }
  assert.equal(engine.getActiveVoiceCount(), 3);
  assert.deepEqual(sources.map(s => Boolean(s.stopped)), [true, false, false, false]);
  engine.playEvents([{ sfxId: 101, chanId: 0, emitter: 2, flags: 16 }]);
  assert.equal(sources.length, 4);
  engine.playEvents([{ sfxId: 100, chanId: -1, emitter: 2, flags: 8 }]);
  assert.equal(engine.getActiveVoiceCount(), 2);
  assert.equal(sources[1].stopped, true);
  engine.playEvents([{ sfxId: 100, chanId: 0, flags: 32 }]);
  assert.equal(sources.length, 4);
  engine.playEvents([{ sfxId: 441, chanId: 0, flags: 32 }]);
  assert.equal(sources.length, 5);
  assert.equal(sources[2].stopped, true);
} finally {
  engine.dispose();
  if (previous === undefined) delete globalThis.window;
  else globalThis.window = previous;
}
