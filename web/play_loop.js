// Fixed 30 Hz Play E1M1 simulation loop, audio drain counter, and numeric HUD updater.

import { INPUT_JUMP, INPUT_USE } from "./input.js";

const SIM_DT = 1 / 30;
const MAX_FRAME_DT = 0.1;
const MAX_CATCH_UP_TICKS = 4;

const WEAPON_NAMES = {
  1: "Pitchfork",
  2: "Flare Gun",
  3: "Shotgun",
};

const MSG_TEXT = {
  0: "",
  1: "Locked",
  2: "Picked up item",
  3: "Level complete — press R to restart",
  4: "Dead — press R / Use / Jump to restart",
};

function formatKeys(mask) {
  const names = [];
  if (mask & 1) names.push("Skull");
  if (mask & 2) names.push("Eye");
  if (mask & 4) names.push("Fire");
  if (mask & 8) names.push("Dagger");
  if (mask & 16) names.push("Spider");
  if (mask & 32) names.push("Moon");
  return names.length > 0 ? names.join(", ") : "None";
}

export function createPlayLoop({ wasm, input, getRenderer, onError, dom }) {
  let active = false;
  let accum = 0;
  let clock120 = 0;
  let lastHud = null;
  let lastQavQuads = [];
  let audioTotal = 0;
  let lastSfxId = 0;

  function renderHud() {
    const h = lastHud;
    const weapon = h ? (WEAPON_NAMES[h.weaponId] || `#${h.weaponId}`) : "—";
    const ammo = h ? (h.ammoCur < 0 ? "∞" : `${h.ammoCur} / ${h.ammoReserve}`) : "—";
    const keys = h ? formatKeys(h.keysMask) : "—";
    const msg = h ? (MSG_TEXT[h.msgId] || "") : "";
    const sector = h ? String(h.curSector) : "—";
    const audioStr = audioTotal > 0 ? `${audioTotal} (last ${lastSfxId})` : "0";

    if (dom.playHp) dom.playHp.textContent = h ? String(h.health) : "—";
    if (dom.playAmmo) dom.playAmmo.textContent = ammo;
    if (dom.playWeapon) dom.playWeapon.textContent = weapon;
    if (dom.playKeys) dom.playKeys.textContent = keys;
    if (dom.playSector) dom.playSector.textContent = sector;
    if (dom.playMsg) dom.playMsg.textContent = msg || "—";
    if (dom.playAudio) dom.playAudio.textContent = audioStr;

    if (dom.hudHp) dom.hudHp.textContent = h ? `HP ${h.health}` : "HP —";
    if (dom.hudAmmo) dom.hudAmmo.textContent = h ? `AMMO ${ammo}` : "AMMO —";
    if (dom.hudWeapon) dom.hudWeapon.textContent = weapon;
    if (dom.hudKeys) dom.hudKeys.textContent = `KEYS ${keys}`;
    if (dom.hudSector) dom.hudSector.textContent = `SEC ${sector}`;
    if (dom.hudMsg) {
      dom.hudMsg.textContent = msg;
      dom.hudMsg.hidden = !msg;
    }
  }

  function startSession() {
    if (!wasm.isReady()) return false;
    const rc = wasm.simReset();
    if (rc === undefined || rc < 0) {
      active = false;
      onError?.("Could not start Play E1M1", `b2_sim_reset returned error code ${rc}.`);
      return false;
    }
    const glr = getRenderer();
    if (glr) {
      glr.refreshSceneBuffers(wasm);
    }
    active = true;
    accum = 0;
    clock120 = 0;
    audioTotal = 0;
    lastSfxId = 0;
    input.clearAll();
    const initial = wasm.simTick({ inputBits: 0, moveFwd: 0, moveSide: 0, yawDelta: 0, pitchDelta: 0 });
    if (!initial || initial.error < 0 || !initial.hud) {
      active = false;
      onError?.("Could not start Play E1M1", `b2_sim_tick returned error code ${initial?.error ?? -1}.`);
      return false;
    }
    lastHud = initial.hud;
    clock120 = 4;
    if (initial.audioCount > 0) drainAudio();
    lastQavQuads = wasm.qavQuads();
    renderHud();
    return true;
  }

  function stop() {
    active = false;
    accum = 0;
    lastHud = null;
    lastQavQuads = [];
    audioTotal = 0;
    lastSfxId = 0;
  }

  function drainAudio() {
    while (true) {
      const batch = wasm.simPopAudio();
      if (!batch || batch.length === 0) break;
      audioTotal += batch.length;
      lastSfxId = batch[batch.length - 1].sfxId;
    }
  }

  function frame(dtSec) {
    const glr = getRenderer();
    if (!active || !glr || !glr.isSceneReady() || !wasm.isReady()) return;

    const clampedDt = Math.min(MAX_FRAME_DT, Math.max(0, dtSec));
    accum += clampedDt;

    let ticks = 0;
    while (accum >= SIM_DT && ticks < MAX_CATCH_UP_TICKS) {
      accum -= SIM_DT;
      ticks += 1;

      if (input.consumeReset()) {
        startSession();
        return;
      }

      const simIn = input.consumeSimInput();
      if (lastHud && lastHud.msgId === 4 && (simIn.inputBits & (INPUT_USE | INPUT_JUMP)) !== 0) {
        startSession();
        return;
      }

      const res = wasm.simTick(simIn);
      if (!res || res.error < 0) {
        active = false;
        onError?.("Simulation stopped", `b2_sim_tick returned error code ${res?.error ?? -1}.`);
        return;
      }
      lastHud = res.hud;
      clock120 += 4;
      if (res.audioCount > 0) drainAudio();
    }

    if (ticks === MAX_CATCH_UP_TICKS && accum > SIM_DT) {
      accum = 0;
    }

    glr.syncDirtyScene(wasm);
    if (ticks > 0) {
      lastQavQuads = wasm.qavQuads();
      renderHud();
    }

    if (!lastHud) return;
    // pkg/sim emits raw Build yaw radians (0 = +X); mat4LookDir & sprites expect GL yaw (0 = -Z).
    const viewYaw = lastHud.yawRad + Math.PI * 0.5;
    const cam = {
      x: lastHud.eyePos[0],
      y: lastHud.eyePos[1],
      z: lastHud.eyePos[2],
      yaw: viewYaw,
      pitch: lastHud.pitchRad,
    };
    const curStack = wasm.cameraStack(lastHud.curSector);
    glr.render(wasm, cam, curStack >= 0 ? curStack : 0, clock120 / 120, lastQavQuads);
  }

  return {
    startSession,
    stop,
    frame,
    renderHud,
    isActive: () => active,
    getLastHud: () => lastHud,
    getAudioTotal: () => audioTotal,
  };
}
