// Classic Blood ART status bar quad builder matching NBlood view.cpp:1552-1980.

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
const TILE_DIGITS_PACK = 2250;
const TILE_THROW_GAUGE = 2260;
const TILE_PACK_FRAME = 2559;
const TILE_INTERMISSION_TITLE = 2038;
const PACK_ICONS = [2569, 2564, 2566, 2568, 2560];
const MAX_ARMOR_RAW = 3200;

export function buildIntermissionQuads(atlas) {
  if (!atlas) return [];
  const metrics = atlas.getTileMetrics(TILE_INTERMISSION_TITLE);
  if (metrics.width <= 0 || metrics.height <= 0) return [];
  return [
    {
      tileId: TILE_INTERMISSION_TITLE,
      centerX: 160,
      centerY: 20,
      scaleX: 1,
      scaleY: 1,
      angleRad: 0,
      shade: 0,
      palId: 0,
      statFlags: 0,
    },
  ];
}

function pushStatNumber(out, atlas, value, widthChars, baseTile, startX, centerY, shade = 0, palId = 0) {
  const baseMetrics = atlas.getTileMetrics(baseTile);
  if (baseMetrics.width <= 0) return;
  const stepX = baseMetrics.width + 1;
  const maxVal = widthChars === 2 ? 99 : 999;
  const clamped = Math.max(0, Math.min(maxVal, Math.floor(value)));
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

function pushPackUi(out, hud, atlas) {
  const activeId = hud.packItemId;
  const amounts = hud.packAmounts;
  if (amounts && activeId >= 0 && activeId < PACK_ICONS.length && amounts[activeId] > 0) {
    if (out.length < MAX_UI_QUADS) {
      const activeBit = (hud.packActiveMask & (1 << activeId)) !== 0;
      out.push({
        tileId: PACK_ICONS[activeId],
        centerX: 265,
        centerY: 186,
        scaleX: 1,
        scaleY: 1,
        angleRad: 0,
        shade: activeBit ? -16 : 0,
        palId: 0,
        statFlags: 0,
      });
    }
    pushStatNumber(out, atlas, amounts[activeId], 3, TILE_DIGITS_PACK, 260, 172, 0, 0);
  }

  if (amounts && hud.packItemTime > 0) {
    const ownedSlots = [];
    for (let i = 0; i < PACK_ICONS.length; i++) {
      if (amounts[i] > 0) ownedSlots.push(i);
    }
    if (ownedSlots.length > 0) {
      const slotW = 34;
      const stripY = 144;
      const startX = 160 - Math.floor(((ownedSlots.length - 1) * slotW) / 2);
      for (let idx = 0; idx < ownedSlots.length; idx++) {
        const slot = ownedSlots[idx];
        const cx = startX + idx * slotW;
        if (slot === activeId && out.length < MAX_UI_QUADS) {
          out.push({
            tileId: TILE_PACK_FRAME,
            centerX: cx,
            centerY: stripY,
            scaleX: 1,
            scaleY: 1,
            angleRad: 0,
            shade: 0,
            palId: 0,
            statFlags: 0,
          });
        }
        if (out.length < MAX_UI_QUADS) {
          const isOn = (hud.packActiveMask & (1 << slot)) !== 0;
          out.push({
            tileId: PACK_ICONS[slot],
            centerX: cx,
            centerY: stripY,
            scaleX: 1,
            scaleY: 1,
            angleRad: 0,
            shade: isOn ? -16 : 16,
            palId: 0,
            statFlags: 0,
          });
        }
        pushStatNumber(out, atlas, amounts[slot], 3, TILE_DIGITS_PACK, cx - 6, stripY - 14, 0, 0);
      }
    }
  }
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

  // hud.health is displayed HP (p.hp >> 4, 0..200); blink on low HP (1..15).
  if (hud.health >= 16 || hud.health <= 0 || (clock120 & 16) !== 0) {
    pushStatNumber(quads, atlas, hud.health, 3, TILE_DIGITS_HP, 86, 183, 0, 0);
  }

  // Hide big blue ammo counter for Pitchfork (weaponId 1 or negative ammoCur).
  if (hud.weaponId > 1 && hud.ammoCur >= 0) {
    pushStatNumber(quads, atlas, hud.ammoCur, 3, TILE_DIGITS_AMMO, 216, 183, 0, 0);
  }

  if (hud.ammo && hud.ammo.length >= 12) {
    for (let i = 1; i <= 9; i++) {
      const col = Math.floor((i - 1) / 3);
      const row = (i - 1) % 3;
      const val = i === 6 ? Math.floor(hud.ammo[i] / 10) : hud.ammo[i];
      const shade = i === hud.weaponAmmo ? -128 : 32;
      pushStatNumber(quads, atlas, val, 3, TILE_DIGITS_SMALL, 135 + col * 23, 182 + row * 6, shade, 10);
    }
    const proxShade = hud.weaponAmmo === 10 ? -128 : 32;
    const remShade = hud.weaponAmmo === 11 ? -128 : 32;
    pushStatNumber(quads, atlas, hud.ammo[10], 2, TILE_DIGITS_SMALL, 291, 194, proxShade, 10);
    pushStatNumber(quads, atlas, hud.ammo[11], 2, TILE_DIGITS_SMALL, 309, 194, remShade, 10);
  }

  if (hud.throwPower > 0 && hud.health > 0 && quads.length < MAX_UI_QUADS) {
    const ratio = Math.max(0, Math.min(1, hud.throwPower / 65536));
    quads.push({
      tileId: TILE_THROW_GAUGE,
      x: 124,
      y: 175,
      cropRatioX: ratio,
      shade: 0,
      palId: 0,
      statFlags: 0,
    });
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

  pushPackUi(quads, hud, atlas);

  return quads;
}
