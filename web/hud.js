// Classic Blood ART status bar quad builder matching NBlood view.cpp:1892-1975.

import { MAX_UI_QUADS } from "./gl_qav.js";

const TILE_STATUS_BAR = 2200;
const TILE_RUN_LED = 2202;
const TILE_ARMOR_FIRE = 2207;
const TILE_ARMOR_SPIRIT = 2208;
const TILE_ARMOR_BODY = 2209;
const TILE_DIGITS_HP = 2190;
const TILE_DIGITS_KEY_BASE = 2220;
const TILE_DIGITS_SMALL = 2230;
const TILE_DIGITS_AMMO = 2240;
const MAX_ARMOR_RAW = 3200;

function pushStatNumber(out, atlas, value, widthChars, baseTile, startX, centerY, shade = 0, palId = 0) {
  const baseMetrics = atlas.getTileMetrics(baseTile);
  if (baseMetrics.width <= 0) return;
  const stepX = baseMetrics.width + 1;
  const clamped = Math.max(0, Math.min(widthChars === 2 ? 99 : 999, Math.floor(value)));
  const str = String(clamped).padStart(widthChars, " ");
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    if (ch < 48 || ch > 57) continue;
    if (out.length >= MAX_UI_QUADS) return;
    out.push({
      tileId: baseTile + (ch - 48),
      centerX: startX + i * stepX,
      centerY,
      scaleX: 1,
      scaleY: 1,
      angleRad: 0,
      shade,
      palId,
      statFlags: 0,
    });
  }
}

function pushArmorGauge(out, atlas, tileId, rawValue, gaugeX, gaugeY, numX, numY) {
  if (rawValue <= 0 || out.length >= MAX_UI_QUADS) return;
  const ratio = Math.max(0, Math.min(1, rawValue / MAX_ARMOR_RAW));
  out.push({
    tileId,
    x: gaugeX,
    y: gaugeY,
    cropRatioX: ratio,
    shade: 0,
    palId: 0,
    statFlags: 0,
  });
  pushStatNumber(out, atlas, rawValue >> 4, 3, TILE_DIGITS_SMALL, numX, numY, 0, 0);
}

export function buildBloodHudQuads(hud, atlas, { clock120 = 0, isRunning = false } = {}) {
  if (!hud || !atlas) return [];
  const barMetrics = atlas.getTileMetrics(TILE_STATUS_BAR);
  if (barMetrics.width <= 0 || barMetrics.height <= 0) return [];

  const quads = [
    {
      tileId: TILE_STATUS_BAR,
      centerX: 160,
      centerY: 172,
      scaleX: 1,
      scaleY: 1,
      angleRad: 0,
      shade: 16,
      palId: 0,
      statFlags: 0,
    },
  ];

  // Blink big red health digits when HP < 16 (and alive), matching view.cpp:1895.
  if (hud.health >= 16 || hud.health <= 0 || (clock120 & 16) !== 0) {
    pushStatNumber(quads, atlas, hud.health, 3, TILE_DIGITS_HP, 86, 183, 0, 0);
  }

  // Hide big blue ammo counter for Pitchfork (weaponId 1 or negative ammoCur).
  if (hud.weaponId > 1 && hud.ammoCur >= 0) {
    pushStatNumber(quads, atlas, hud.ammoCur, 3, TILE_DIGITS_AMMO, 216, 183, 0, 0);
  }

  // Populate active weapon slot's reserve column (Flare = slot 1, Shells = slot 2).
  if (hud.weaponId === 2 && hud.ammoReserve >= 0) {
    pushStatNumber(quads, atlas, hud.ammoReserve, 3, TILE_DIGITS_SMALL, 135, 182, -128, 10);
  } else if (hud.weaponId === 3 && hud.ammoReserve >= 0) {
    pushStatNumber(quads, atlas, hud.ammoReserve, 3, TILE_DIGITS_SMALL, 135, 188, -128, 10);
  }

  pushArmorGauge(quads, atlas, TILE_ARMOR_FIRE, hud.armorFire, 44, 174, 50, 177);
  pushArmorGauge(quads, atlas, TILE_ARMOR_BODY, hud.armorBody, 44, 182, 50, 185);
  pushArmorGauge(quads, atlas, TILE_ARMOR_SPIRIT, hud.armorSpirit, 44, 190, 50, 193);

  for (let i = 0; i < 6; i++) {
    if (quads.length >= MAX_UI_QUADS) break;
    const owned = (hud.keysMask & (1 << i)) !== 0;
    quads.push({
      tileId: TILE_DIGITS_KEY_BASE + i,
      centerX: 73 + (i & 1) * 173,
      centerY: 171 + (i >> 1) * 11,
      scaleX: 1,
      scaleY: 1,
      angleRad: 0,
      shade: owned ? 0 : 40,
      palId: owned ? 0 : 5,
      statFlags: 0,
    });
  }

  const ledShade = isRunning ? 16 : 40;
  for (const ledX of [118, 201]) {
    if (quads.length >= MAX_UI_QUADS) break;
    quads.push({
      tileId: TILE_RUN_LED,
      centerX: ledX,
      centerY: 185,
      scaleX: 1,
      scaleY: 1,
      angleRad: 0,
      shade: ledShade,
      palId: 0,
      statFlags: 0,
    });
  }

  return quads;
}
