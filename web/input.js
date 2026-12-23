// Shared Pointer Lock, mouse look remainder accumulator, and Play/Free-Cam input state.

export const MOUSE_SENS = 0.0024;
export const PITCH_LIMIT = (80 * Math.PI) / 180;
const RAD_TO_BUILD_ANG = 2048 / (2 * Math.PI);

export const INPUT_FIRE = 1;
export const INPUT_ALT_FIRE = 2;
export const INPUT_USE = 4;
export const INPUT_JUMP = 8;
export const INPUT_CROUCH = 16;
export const INPUT_RUN = 32;
export const INPUT_PREV_WPN = 64;
export const INPUT_NEXT_WPN = 128;
export const INPUT_WPN_SLOT_SHIFT = 8;
export const INPUT_GRANT_TEST_WEAPONS = 4096;
export const INPUT_PREV_ITEM = 1 << 13;
export const INPUT_NEXT_ITEM = 1 << 14;
export const INPUT_USE_ITEM = 1 << 15;
export const INPUT_USE_MEDKIT = 1 << 16;
export const INPUT_USE_BEAST_VISION = 1 << 17;
export const INPUT_USE_CRYSTAL_BALL = 1 << 18;

export const PAN_KEYS = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
]);

export const FLY_KEYS = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Space", "ShiftLeft", "ShiftRight", "KeyQ", "KeyE",
]);

export const PLAY_KEYS = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Space", "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "KeyC",
  "KeyE", "KeyF", "KeyG", "KeyR", "Enter", "KeyM", "KeyB", "KeyI", "KeyV",
  "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7",
  "BracketLeft", "BracketRight",
]);

export const CTRL_SAFE_PLAY_KEYS = new Set([
  "ControlLeft", "ControlRight", "KeyW", "KeyA", "KeyS", "KeyD",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space",
  "ShiftLeft", "ShiftRight", "KeyC", "KeyE", "KeyF", "KeyG",
  "Enter", "KeyM", "KeyB", "KeyI", "KeyV",
  "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7",
  "BracketLeft", "BracketRight",
]);

export function createInputController(glCanvas, { getMode, getAutoAim = () => 0, onFreeCamLook }) {
  const keysHeld = new Set();
  let dragging = false;
  let dragPointerId = null;
  let dragLastX = 0;
  let dragLastY = 0;

  let mouseButtons = 0;
  let yawRadAccum = 0;
  let pitchRadAccum = 0;
  let pendingUse = false;
  let pendingJump = false;
  let pendingPrevWpn = false;
  let pendingNextWpn = false;
  let pendingWeaponSlot = 0;
  let pendingGrantWeapons = false;
  let pendingReset = false;
  let pendingPrevItem = false;
  let pendingNextItem = false;
  let pendingUseItem = false;
  let pendingUseMedkit = false;
  let pendingUseBeast = false;
  let pendingUseCrystal = false;

  function requestLock() {
    if (document.pointerLockElement !== glCanvas && glCanvas.requestPointerLock) {
      const res = glCanvas.requestPointerLock();
      if (res && typeof res.catch === "function") res.catch(() => {});
    }
  }

  function exitLock() {
    if (document.pointerLockElement === glCanvas) {
      document.exitPointerLock?.();
    }
  }

  function applyLookDelta(dx, dy) {
    const mode = getMode();
    if (mode === "3d") {
      onFreeCamLook?.(dx * MOUSE_SENS, -dy * MOUSE_SENS);
    } else if (mode === "play") {
      // Mouse up (dy < 0) produces positive pitch_rad (look up, negative Build dz).
      yawRadAccum += dx * MOUSE_SENS;
      pitchRadAccum -= dy * MOUSE_SENS;
    }
  }

  function clearPlayEdges() {
    pendingUse = false;
    pendingJump = false;
    pendingPrevWpn = false;
    pendingNextWpn = false;
    pendingWeaponSlot = 0;
    pendingGrantWeapons = false;
    pendingReset = false;
    pendingPrevItem = false;
    pendingNextItem = false;
    pendingUseItem = false;
    pendingUseMedkit = false;
    pendingUseBeast = false;
    pendingUseCrystal = false;
  }

  function clearAll() {
    keysHeld.clear();
    mouseButtons = 0;
    yawRadAccum = 0;
    pitchRadAccum = 0;
    clearPlayEdges();
  }

  function handlePlayKeyDown(code, isRepeat) {
    keysHeld.add(code);
    if (isRepeat) return;
    if (code === "KeyE" || code === "KeyF") pendingUse = true;
    else if (code === "Space") pendingJump = true;
    else if (code === "BracketLeft") pendingPrevItem = true;
    else if (code === "BracketRight") pendingNextItem = true;
    else if (code === "Enter") pendingUseItem = true;
    else if (code === "KeyM") pendingUseMedkit = true;
    else if (code === "KeyB") pendingUseBeast = true;
    else if (code === "KeyI" || code === "KeyV") pendingUseCrystal = true;
    else if (code.startsWith("Digit")) {
      const slot = code.charCodeAt(5) - 48;
      if (slot >= 1 && slot <= 7) pendingWeaponSlot = slot;
    } else if (code === "KeyG") pendingGrantWeapons = true;
    else if (code === "KeyR") pendingReset = true;
  }

  function queueGrantWeapons() {
    pendingGrantWeapons = true;
  }

  function queueReset() {
    pendingReset = true;
  }

  function consumeReset() {
    const r = pendingReset;
    pendingReset = false;
    return r;
  }

  function consumeSimInput() {
    const yawUnits = Math.round(yawRadAccum * RAD_TO_BUILD_ANG);
    const pitchUnits = Math.round(pitchRadAccum * RAD_TO_BUILD_ANG);
    yawRadAccum -= yawUnits / RAD_TO_BUILD_ANG;
    pitchRadAccum -= pitchUnits / RAD_TO_BUILD_ANG;

    const fwd = (keysHeld.has("KeyW") || keysHeld.has("ArrowUp") ? 127 : 0) -
      (keysHeld.has("KeyS") || keysHeld.has("ArrowDown") ? 127 : 0);
    const side = (keysHeld.has("KeyD") || keysHeld.has("ArrowRight") ? 127 : 0) -
      (keysHeld.has("KeyA") || keysHeld.has("ArrowLeft") ? 127 : 0);

    let bits = (getAutoAim() & 3) << 19;
    if ((mouseButtons & 1) !== 0 || keysHeld.has("ControlLeft")) bits |= INPUT_FIRE;
    if ((mouseButtons & 2) !== 0) bits |= INPUT_ALT_FIRE;
    if (pendingUse) bits |= INPUT_USE;
    if (pendingJump || keysHeld.has("Space")) bits |= INPUT_JUMP;
    if (keysHeld.has("KeyC") || keysHeld.has("ControlRight")) bits |= INPUT_CROUCH;
    if (keysHeld.has("ShiftLeft") || keysHeld.has("ShiftRight")) bits |= INPUT_RUN;
    if (pendingPrevWpn) bits |= INPUT_PREV_WPN;
    if (pendingNextWpn) bits |= INPUT_NEXT_WPN;
    if (pendingWeaponSlot >= 1 && pendingWeaponSlot <= 7) {
      bits |= pendingWeaponSlot << INPUT_WPN_SLOT_SHIFT;
    }
    if (pendingGrantWeapons) bits |= INPUT_GRANT_TEST_WEAPONS;
    if (pendingPrevItem) bits |= INPUT_PREV_ITEM;
    if (pendingNextItem) bits |= INPUT_NEXT_ITEM;
    if (pendingUseItem) bits |= INPUT_USE_ITEM;
    if (pendingUseMedkit) bits |= INPUT_USE_MEDKIT;
    if (pendingUseBeast) bits |= INPUT_USE_BEAST_VISION;
    if (pendingUseCrystal) bits |= INPUT_USE_CRYSTAL_BALL;

    pendingUse = false;
    pendingJump = false;
    pendingPrevWpn = false;
    pendingNextWpn = false;
    pendingWeaponSlot = 0;
    pendingGrantWeapons = false;
    pendingPrevItem = false;
    pendingNextItem = false;
    pendingUseItem = false;
    pendingUseMedkit = false;
    pendingUseBeast = false;
    pendingUseCrystal = false;

    return {
      inputBits: bits >>> 0,
      moveFwd: fwd,
      moveSide: side,
      yawDelta: yawUnits,
      pitchDelta: pitchUnits,
    };
  }

  const onMouseMove = (e) => {
    const mode = getMode();
    if ((mode !== "3d" && mode !== "play") || document.pointerLockElement !== glCanvas) return;
    applyLookDelta(e.movementX, e.movementY);
  };
  const onMouseDown = (e) => {
    if (getMode() === "play" && document.pointerLockElement === glCanvas) {
      mouseButtons = e.buttons;
    }
  };
  const onMouseUp = (e) => {
    if (getMode() === "play") mouseButtons = e.buttons;
  };
  const onPointerLockChange = () => {
    if (document.pointerLockElement !== glCanvas) {
      mouseButtons = 0;
    }
  };

  function bindPointerEvents() {
    glCanvas.addEventListener("pointerdown", (e) => {
      const mode = getMode();
      if (mode !== "3d" && mode !== "play") return;
      if (mode === "play") {
        mouseButtons = e.buttons;
        requestLock();
        return;
      }
      if (e.button !== 0) return;
      dragging = true;
      dragPointerId = e.pointerId;
      dragLastX = e.clientX;
      dragLastY = e.clientY;
      glCanvas.setPointerCapture(e.pointerId);
      requestLock();
    });
    glCanvas.addEventListener("pointermove", (e) => {
      if (getMode() !== "3d" || document.pointerLockElement === glCanvas) return;
      if (!dragging || e.pointerId !== dragPointerId) return;
      const dx = e.clientX - dragLastX;
      const dy = e.clientY - dragLastY;
      dragLastX = e.clientX;
      dragLastY = e.clientY;
      applyLookDelta(dx, dy);
    });
    const endDrag = (e) => {
      if (e && e.pointerId === dragPointerId) {
        dragging = false;
        dragPointerId = null;
      }
      mouseButtons = e?.buttons ?? 0;
    };
    glCanvas.addEventListener("pointerup", endDrag);
    glCanvas.addEventListener("pointercancel", endDrag);
    glCanvas.addEventListener("contextmenu", (e) => {
      if (getMode() === "play") e.preventDefault();
    });
    glCanvas.addEventListener("wheel", (e) => {
      if (getMode() !== "play") return;
      e.preventDefault();
      if (e.deltaY > 0) pendingNextWpn = true;
      else if (e.deltaY < 0) pendingPrevWpn = true;
    }, { passive: false });
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("pointerlockchange", onPointerLockChange);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
  }

  function dispose() {
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("pointerlockchange", onPointerLockChange);
    window.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mouseup", onMouseUp);
  }

  return {
    keysHeld,
    bindPointerEvents,
    dispose,
    handlePlayKeyDown,
    consumeSimInput,
    consumeReset,
    queueGrantWeapons,
    queueReset,
    requestLock,
    exitLock,
    clearAll,
  };
}
