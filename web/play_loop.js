// Fixed 30 Hz Play E1M1 simulation loop, ambient/3D audio pump, sector FX sync, and intermission flow.

import { buildBloodHudQuads, buildIntermissionQuads } from "./hud.js";
import { INPUT_JUMP, INPUT_USE, INPUT_USE_ITEM } from "./input.js";

const SIM_DT = 1 / 30;
const MAX_FRAME_DT = 0.1;
const MAX_CATCH_UP_TICKS = 4;
const HUD_FLAG_DEAD = 1;
const HUD_FLAG_LEVEL_EXITED = 2;

export function createPlayLoop({ wasm, input, audio, getRenderer, onError, gameUi }) {
  let active = false;
  let accum = 0;
  let clock120 = 0;
  let deadTicks = 0;
  let lastHud = null;
  let lastQavQuads = [];
  let audioTotal = 0;
  let lastSfxId = 0;
  let curSkill = 2;

  function renderHud(classicHudVisible = false, intermissionTileVisible = false) {
    gameUi?.updateHud(lastHud, { classicHudVisible, intermissionTileVisible, audioTotal, lastSfxId });
  }

  function drainAudio() {
    while (true) {
      const batch = wasm.simPopAudio();
      if (!batch || batch.length === 0) break;
      audioTotal += batch.length;
      lastSfxId = batch[batch.length - 1].sfxId;
      audio?.playEvents(batch);
    }
  }

  function syncWorldFx(glr, exited) {
    if (glr && typeof wasm.sectorFxState === "function") {
      glr.updateSectorFx(wasm.sectorFxState());
    }
    if (exited) {
      audio?.stopAmbientVoices?.();
    } else if (audio && typeof audio.updateAmbientChannels === "function") {
      audio.updateAmbientChannels(wasm.ambientState());
    }
  }

  function failSession(title, message) {
    stop();
    renderHud(false);
    onError?.(title, message);
    return false;
  }

  function startSession(skillOverride) {
    if (!wasm.isReady()) return false;
    const skill = skillOverride !== undefined ? Math.max(0, Math.min(4, skillOverride | 0)) : curSkill;
    curSkill = skill;
    const rc = typeof wasm.resetSkill === "function" ? wasm.resetSkill(skill) : wasm.simReset();
    if (rc === undefined || rc < 0) {
      return failSession("Could not start Play E1M1", `b2_sim_reset_skill(${skill}) returned error code ${rc}.`);
    }
    const glr = getRenderer();
    if (glr) {
      const rr = glr.refreshSceneBuffers(wasm);
      if (rr < 0) {
        return failSession("Could not start Play E1M1", `refreshSceneBuffers failed with code ${rr}.`);
      }
    }
    audio?.stopAllVoices();
    gameUi?.hideIntermission();
    active = true;
    accum = 0;
    clock120 = 0;
    deadTicks = 0;
    audioTotal = 0;
    lastSfxId = 0;
    input.clearAll();
    const initial = wasm.simTick({ inputBits: 0, moveFwd: 0, moveSide: 0, yawDelta: 0, pitchDelta: 0 });
    if (!initial || initial.error < 0 || !initial.hud) {
      return failSession("Could not start Play E1M1", `b2_sim_tick returned error code ${initial?.error ?? -1}.`);
    }
    lastHud = initial.hud;
    clock120 = 4;
    if (initial.audioCount > 0) drainAudio();
    lastQavQuads = wasm.qavQuads();
    syncWorldFx(glr, (lastHud.flags & HUD_FLAG_LEVEL_EXITED) !== 0);
    audio?.setMusicActive(true);
    renderHud(Boolean(glr && glr.getAtlas().getTileMetrics(2200).width > 0));
    return true;
  }

  function stop() {
    active = false;
    accum = 0;
    deadTicks = 0;
    lastHud = null;
    lastQavQuads = [];
    audioTotal = 0;
    lastSfxId = 0;
    gameUi?.hideIntermission();
    audio?.stopAllVoices();
    audio?.setMusicActive(false);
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

      const exited = Boolean(lastHud && (lastHud.flags & HUD_FLAG_LEVEL_EXITED) !== 0);
      const simIn = input.consumeSimInput();
      if (exited) {
        if ((simIn.inputBits & (INPUT_USE_ITEM | INPUT_JUMP)) !== 0) {
          startSession();
          return;
        }
        continue;
      }

      const isDead = Boolean(lastHud && (lastHud.flags & HUD_FLAG_DEAD) !== 0);
      if (isDead && deadTicks > 60 && (simIn.inputBits & INPUT_USE) !== 0) {
        startSession();
        return;
      }

      const res = wasm.simTick(simIn);
      if (!res || res.error < 0) {
        failSession("Simulation stopped", `b2_sim_tick returned error code ${res?.error ?? -1}.`);
        return;
      }
      lastHud = res.hud;
      if ((lastHud.flags & HUD_FLAG_DEAD) !== 0) {
        deadTicks += 1;
      } else {
        deadTicks = 0;
      }
      clock120 += 4;
      if (res.audioCount > 0) drainAudio();
    }

    if (ticks === MAX_CATCH_UP_TICKS && accum > SIM_DT) {
      accum = 0;
    }

    glr.syncDirtyScene(wasm);
    if (!lastHud) return;

    const exited = (lastHud.flags & HUD_FLAG_LEVEL_EXITED) !== 0;
    syncWorldFx(glr, exited);

    // pkg/sim emits raw Build yaw radians (0 = +X); mat4LookDirRoll & sprites expect GL yaw (0 = -Z).
    const viewYaw = lastHud.yawRad + Math.PI * 0.5;
    audio?.updateListener(lastHud.eyePos, viewYaw, lastHud.pitchRad);
    glr.setPal(lastHud.palId);

    const isRunning = input.keysHeld.has("ShiftLeft") || input.keysHeld.has("ShiftRight");
    const hudQuads = exited
      ? buildIntermissionQuads(glr.getAtlas())
      : buildBloodHudQuads(lastHud, glr.getAtlas(), { clock120, isRunning });
    if (ticks > 0) {
      lastQavQuads = exited ? [] : wasm.qavQuads();
      renderHud(hudQuads.length > 0 && !exited, exited && hudQuads.length > 0);
    }

    const cam = {
      x: lastHud.eyePos[0],
      y: lastHud.eyePos[1],
      z: lastHud.eyePos[2],
      yaw: viewYaw,
      pitch: lastHud.pitchRad,
      roll: lastHud.deathRollRad || 0,
    };
    const screenTint = {
      pain: lastHud.painEffect,
      pickup: lastHud.pickupEffect,
      blind: lastHud.blindEffect,
      choke: lastHud.chokeEffect || 0,
    };
    const curStack = wasm.cameraStack(lastHud.curSector);
    glr.render(wasm, cam, curStack >= 0 ? curStack : 0, clock120 / 120, lastQavQuads, hudQuads, screenTint);
  }

  return {
    startSession,
    stop,
    frame,
    renderHud,
    isActive: () => active,
    setSkill: (sk) => { curSkill = Math.max(0, Math.min(4, sk | 0)); },
    getSkill: () => curSkill,
    getLastHud: () => lastHud,
    getAudioTotal: () => audioTotal,
  };
}
