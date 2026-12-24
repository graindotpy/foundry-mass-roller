/**
 * Who can see a roll. Foundry v14 replaced "roll modes" (publicroll, gmroll, blindroll, selfroll) with "message
 * visibility modes" (public, gm, blind, self), and dnd5e takes whichever names its Foundry version uses. The
 * module works with the v14 names throughout and converts only when it hands a mode to Foundry or dnd5e.
 */

/** The modes the module offers, in display order. */
export const MODES = ["public", "gm", "blind", "self"];

/** Foundry v13's names, by v14 name. */
const LEGACY_NAMES = { public: "publicroll", gm: "gmroll", blind: "blindroll", self: "selfroll" };

/**
 * The module's name for a mode given under either Foundry version's name. Saved options and macros written on v13
 * keep working after an upgrade this way.
 * @param {*} mode
 * @returns {string|null}  One of MODES, or null when it isn't a mode the module knows.
 */
export function canonicalMode(mode) {
  if ( MODES.includes(mode) ) return mode;
  if ( mode === "ic" ) return "public"; // v14's in-character mode; dnd5e rolls treat it as public too
  return MODES.find(m => LEGACY_NAMES[m] === mode) ?? null;
}

/** Is this a Foundry version with the old roll mode names? */
export function usesLegacyModes() {
  return (globalThis.game?.release?.generation ?? 14) < 14;
}

/**
 * The name the running Foundry version uses for a mode.
 * @param {*} mode             A mode under either name.
 * @param {boolean} [legacy]   Use the v13 names.
 * @returns {string|null}
 */
export function nativeMode(mode, legacy = usesLegacyModes()) {
  const m = canonicalMode(mode);
  return (m && legacy) ? LEGACY_NAMES[m] : m;
}

/** The mode this user has picked in the chat sidebar. */
export function currentMode() {
  return canonicalMode(game.settings.get("core", usesLegacyModes() ? "rollMode" : "messageMode")) ?? "public";
}

/** The modes as select options, labelled by Foundry. */
export function modeChoices() {
  const config = usesLegacyModes() ? CONFIG.Dice.rollModes : CONFIG.ChatMessage.modes;
  return MODES.map(value => {
    const entry = config[nativeMode(value)];
    return { value, label: game.i18n.localize(entry?.label ?? entry ?? value) };
  });
}

/**
 * Set the whisper and blind fields of chat message data for a mode.
 * @param {object} data
 * @param {string} mode  A mode under either name.
 */
export function applyMode(data, mode) {
  const cls = ChatMessage.implementation;
  if ( usesLegacyModes() ) cls.applyRollMode(data, nativeMode(mode));
  else cls.applyMode(data, nativeMode(mode));
}
