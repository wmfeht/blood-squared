// Classic Blood HUD message strings, weapon names, and skill definitions.

export const WEAPON_NAMES = {
  1: "Pitchfork",
  2: "Flare Pistol",
  3: "Sawed-off",
  4: "Tommygun",
  5: "Napalm Launcher",
  6: "TNT Bundle",
  7: "Spray Can",
  8: "Tesla Cannon",
  9: "Life Leech",
  10: "Voodoo Doll",
  11: "Proximity Bomb",
  12: "Remote Detonator",
  13: "Beast",
};

export const SKILLS = [
  { id: 0, name: "Still Kicking", kills: 10 },
  { id: 1, name: "Pink on the Inside", kills: 13 },
  { id: 2, name: "Lightly Broiled", kills: 18 },
  { id: 3, name: "Well Done", kills: 25 },
  { id: 4, name: "Extra Crispy", kills: 26 },
];

const KEY_LOCKED_MESSAGES = {
  1: "You need the Skull Key",
  2: "You need the Eye Key",
  3: "You need the Fire Key",
  4: "You need the Dagger Key",
  5: "You need the Spider Key",
  6: "You need the Moon Key",
};

const PICKUP_MESSAGES = {
  41: "Picked up a Sawed-off",
  42: "Picked up a Tommygun",
  43: "Picked up a Flare Pistol",
  46: "Picked up a Napalm Launcher",
  60: "Picked up a Spray Can",
  62: "Picked up a TNT Bundle",
  63: "Picked up a Box of TNT",
  64: "Picked up a Proximity Bomb",
  65: "Picked up a Remote Detonator",
  67: "Picked up a few Shotgun Shells",
  68: "Picked up a Box of Shells",
  69: "Picked up some Tommygun Bullets",
  70: "Picked up a Voodoo Doll",
  72: "Picked up a Tommygun Drum",
  76: "Picked up some Flares",
  79: "Picked up a Gasoline Can",
  100: "Picked up the Skull Key",
  101: "Picked up the Eye Key",
  102: "Picked up the Fire Key",
  103: "Picked up the Dagger Key",
  104: "Picked up the Spider Key",
  105: "Picked up the Moon Key",
  107: "Picked up a Doctor's Bag",
  108: "Picked up a Medicine Pouch",
  109: "Picked up a Life Essence",
  110: "Picked up a Life Seed",
  114: "Picked up the Death Mask",
  115: "Picked up Jump Boots",
  117: "Guns Akimbo!",
  118: "Picked up a Diving Suit",
  121: "Picked up a Crystal Ball",
  125: "Picked up Beast Vision",
  140: "Picked up Basic Armor",
  141: "Picked up Body Armor",
  142: "Picked up Fire Armor",
  143: "Picked up Spirit Armor",
  144: "Picked up Super Armor",
};

export function formatHudMessage(msgId, msgItemKind) {
  switch (msgId | 0) {
    case 1:
      return KEY_LOCKED_MESSAGES[msgItemKind] || "That door is locked";
    case 2:
      return PICKUP_MESSAGES[msgItemKind] || "Picked up item";
    case 3:
      return "Level Complete";
    case 4:
      return "YOU ARE DEAD — PRESS R OR USE TO RESTART";
    case 5:
      return "You found a secret.";
    case 6:
      return "YOU FOUND A SUPER SECRET!";
    default:
      return "";
  }
}

export function formatKeys(mask) {
  const names = [];
  if (mask & 1) names.push("Skull");
  if (mask & 2) names.push("Eye");
  if (mask & 4) names.push("Fire");
  if (mask & 8) names.push("Dagger");
  if (mask & 16) names.push("Spider");
  if (mask & 32) names.push("Moon");
  return names.length > 0 ? names.join(", ") : "None";
}

export function formatLevelTime(levelTicks) {
  const totalSec = Math.max(0, Math.floor((levelTicks || 0) / 30));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const ss = String(totalSec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}
