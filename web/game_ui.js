// Skill selector, classic HUD stats readout, and end-of-level intermission overlay helpers.

import { WEAPON_NAMES, formatHudMessage, formatKeys, formatLevelTime } from "./hud_messages.js";

const HUD_FLAG_LEVEL_EXITED = 2;

export function createGameUi(dom, { onSkillChange, onRestart }) {
  let curSkill = 2;
  let intermissionVisible = false;

  if (dom.playSkillSelect) {
    dom.playSkillSelect.value = String(curSkill);
    dom.playSkillSelect.addEventListener("change", () => {
      const parsed = Number.parseInt(dom.playSkillSelect.value, 10);
      curSkill = Number.isFinite(parsed) ? Math.max(0, Math.min(4, parsed)) : 2;
      onSkillChange?.(curSkill);
    });
  }

  if (dom.intermissionRestartBtn) {
    dom.intermissionRestartBtn.addEventListener("click", () => {
      onRestart?.();
    });
  }

  function hideIntermission() {
    intermissionVisible = false;
    if (dom.intermissionOverlay) dom.intermissionOverlay.hidden = true;
  }

  function updateHud(h, { classicHudVisible = false, intermissionTileVisible = false, audioTotal = 0, lastSfxId = 0 } = {}) {
    const weapon = h ? (WEAPON_NAMES[h.weaponId] || `#${h.weaponId}`) : "—";
    const ammo = h ? (h.ammoCur < 0 ? "∞" : `${h.ammoCur} / ${h.ammoReserve}`) : "—";
    const keys = h ? formatKeys(h.keysMask) : "—";
    const msg = h ? formatHudMessage(h.msgId, h.msgItemKind) : "";
    const sector = h ? String(h.curSector) : "—";
    const audioStr = audioTotal > 0 ? `${audioTotal} (last ${lastSfxId})` : "0";
    const exited = Boolean(h && (h.flags & HUD_FLAG_LEVEL_EXITED) !== 0);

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
    if (dom.hudBar) dom.hudBar.hidden = classicHudVisible || exited;
    if (dom.hudMsg) {
      dom.hudMsg.textContent = msg;
      dom.hudMsg.hidden = !msg || exited;
    }

    intermissionVisible = exited;
    if (dom.intermissionOverlay) {
      dom.intermissionOverlay.hidden = !exited;
      if (dom.intermissionTitle) dom.intermissionTitle.hidden = exited && intermissionTileVisible;
      if (exited && h) {
        const secDen = Math.max(h.secretsFound, h.secretsTotal);
        if (dom.intermissionKills) dom.intermissionKills.textContent = `${h.killsFound} / ${h.killsTotal}`;
        if (dom.intermissionSecrets) dom.intermissionSecrets.textContent = `${h.secretsFound} / ${secDen}`;
        if (dom.intermissionTime) dom.intermissionTime.textContent = formatLevelTime(h.levelTicks);
        if (dom.intermissionSuper) dom.intermissionSuper.hidden = !(h.superSecrets > 0);
      }
    }
  }

  return {
    getSkill: () => curSkill,
    isIntermissionVisible: () => intermissionVisible,
    hideIntermission,
    updateHud,
  };
}
