/**
 * Mass Roller: the rolling logic, kept separate from the UI so it can be called from macros
 * (`game.modules.get("mass-roller").api.roll(...)`) and tested on its own.
 */
import { applyMode, canonicalMode, currentMode, nativeMode } from "./modes.mjs";

export const MODULE_ID = "mass-roller";

/** Roll types the dialog offers, in display order. */
export const ROLL_TYPES = ["save", "check", "skill", "tool", "concentration"];

/** Advantage modes the dialog offers. */
export const ADV_MODES = ["normal", "advantage", "disadvantage"];

/**
 * @typedef MassRollOptions
 * @property {string} type             One of ROLL_TYPES.
 * @property {string} [ability]        Ability key (save, check, and an optional override for skill/tool).
 * @property {string} [skill]          Skill key, for type "skill".
 * @property {string} [tool]           Tool key, for type "tool".
 * @property {number|null} [dc]        Difficulty class. Null or undefined rolls without a DC.
 * @property {string} [advantage]      One of ADV_MODES. "normal" keeps each actor's own advantage state.
 * @property {string} [bonus]          Situational bonus formula added to every roll, e.g. "1d4".
 * @property {string} [rollMode]       Who sees the rolls: public, gm, blind or self (Foundry v13's names, such as
 *                                     gmroll, work too). Defaults to the mode picked in the chat sidebar.
 * @property {boolean} [prompt]        Show dnd5e's roll configuration dialog for each actor.
 * @property {boolean} [individualCards]  Also post each actor's own roll card to chat.
 */

/**
 * @typedef MassRollTarget
 * @property {Actor} actor
 * @property {TokenDocument|null} token
 * @property {string} name   Display name (the token's name when there is one).
 * @property {string} img
 */

/**
 * @typedef MassRollResult
 * @property {MassRollTarget} target
 * @property {Roll|null} roll        Null when the roll was cancelled or could not be made.
 * @property {boolean|null} success  Null when there is no DC or no roll.
 * @property {string} [error]
 */

/**
 * Parse a DC from user input. Blank, non-numeric, or non-positive values mean "no DC".
 * @param {*} value
 * @returns {number|null}
 */
export function parseDC(value) {
  if ( value === null || value === undefined ) return null;
  const s = String(value).trim();
  if ( !s ) return null;
  const n = Number(s);
  if ( !Number.isFinite(n) || (n <= 0) ) return null;
  return Math.floor(n);
}

/**
 * Work out which actors to roll for from a list of tokens (placeables or documents).
 * Skips tokens without an actor, actors without abilities (groups, vehicles without them), and actors the
 * current user does not own. Linked tokens of the same actor are rolled once.
 * @param {Array<Token|TokenDocument>} tokens
 * @param {object} [options]
 * @param {(actor: Actor) => boolean} [options.canRoll]  Override the ownership check (for tests).
 * @returns {MassRollTarget[]}
 */
export function collectTargets(tokens, { canRoll } = {}) {
  canRoll ??= actor => actor.isOwner;
  const seen = new Set();
  const targets = [];
  for ( const t of tokens ?? [] ) {
    const token = t?.document ?? t;
    const actor = token?.actor;
    if ( !actor || !actor.system?.abilities ) continue;
    if ( !canRoll(actor) ) continue;
    const key = actor.uuid;
    if ( seen.has(key) ) continue;
    seen.add(key);
    targets.push({ actor, token, name: token.name ?? actor.name, img: token.texture?.src ?? actor.img });
  }
  return targets;
}

/**
 * Build the dnd5e method name and arguments for one actor's roll.
 * @param {MassRollOptions} options
 * @returns {{ method: string, config: object, dialog: object, message: object }}
 */
export function buildRollCall(options) {
  const { type, ability, skill, tool, advantage, bonus, rollMode, prompt, individualCards } = options;
  const dc = parseDC(options.dc);
  const config = {};
  let method;
  switch ( type ) {
    case "save":
      method = "rollSavingThrow";
      config.ability = ability;
      break;
    case "check":
      method = "rollAbilityCheck";
      config.ability = ability;
      break;
    case "skill":
      method = "rollSkill";
      config.skill = skill;
      if ( ability ) config.ability = ability;
      break;
    case "tool":
      method = "rollToolCheck";
      config.tool = tool;
      if ( ability ) config.ability = ability;
      break;
    case "concentration":
      method = "rollConcentration";
      if ( ability ) config.ability = ability;
      break;
    default:
      throw new Error(`Mass Roller: unknown roll type "${type}"`);
  }
  if ( dc !== null ) config.target = dc;
  // Only pass a mode the user chose: passing `false` would not cancel an actor's own advantage, and passing
  // `true` combines with it the way dnd5e does (advantage + disadvantage = a normal roll).
  if ( advantage === "advantage" ) config.advantage = true;
  else if ( advantage === "disadvantage" ) config.disadvantage = true;
  const b = bonus?.trim();
  if ( b ) config.rolls = [{ parts: [b], data: {}, options: {} }];
  const message = { create: !!individualCards };
  const mode = nativeMode(rollMode);
  if ( mode ) message.rollMode = mode;
  return { method, config, dialog: { configure: !!prompt }, message };
}

/**
 * Pass/fail counts for a set of results.
 * @param {MassRollResult[]} results
 * @returns {{ total: number, rolled: number, passed: number, failed: number, skipped: number }}
 */
export function summarize(results) {
  const out = { total: results.length, rolled: 0, passed: 0, failed: 0, skipped: 0 };
  for ( const r of results ) {
    if ( !r.roll ) { out.skipped++; continue; }
    out.rolled++;
    if ( r.success === true ) out.passed++;
    else if ( r.success === false ) out.failed++;
  }
  return out;
}

/**
 * Combine several roll modes into one for the summary message, so that nobody can read the summary who couldn't
 * read every roll in it. Foundry's rules for roll messages: gm is readable by GMs and the author, blind by
 * GMs only, self by the author only.
 * Blind and self together leave only a GM author: for anyone else nobody may read both, so `rollMode` is null.
 * @param {Array<string|null|undefined>} modes  Modes under either Foundry version's names.
 * @param {boolean} isGM  Whether the user posting the summary is a GM.
 * @returns {string|null}  The mode to use (see MODES in modes.mjs), or null when no summary should be posted.
 */
export function combineRollModes(modes, isGM) {
  const set = new Set(modes.map(canonicalMode));
  if ( set.has("blind") && set.has("self") ) return isGM ? "self" : null;
  for ( const m of ["self", "blind", "gm"] ) if ( set.has(m) ) return m;
  return "public";
}

/**
 * Roll for one target.
 * @param {MassRollTarget} target
 * @param {MassRollOptions} options
 * @returns {Promise<MassRollResult>}
 */
export async function rollOne(target, options) {
  const { method, config, dialog, message } = buildRollCall(options);
  const dc = parseDC(options.dc);
  try {
    if ( typeof target.actor[method] !== "function" ) throw new Error(`${target.actor.name} can't make this roll`);
    if ( (method === "rollConcentration") && !target.actor.system?.attributes?.concentration ) {
      throw new Error(`${target.actor.name} can't make a concentration save`);
    }
    // The roll mode can be changed in dnd5e's per-roll dialog. Only saves and checks copy it back onto our
    // message config, so read it from the roll process for every roll type.
    let rollMode = options.rollMode ?? null;
    const hookId = Hooks.on("dnd5e.postRollConfiguration", (rolls, cfg, dlg, msg) => {
      if ( (cfg.subject === target.actor) && msg?.rollMode ) rollMode = msg.rollMode;
    });
    let rolls;
    try {
      rolls = await target.actor[method](config, dialog, message);
    } finally {
      Hooks.off("dnd5e.postRollConfiguration", hookId);
    }
    const roll = Array.isArray(rolls) ? (rolls[0] ?? null) : (rolls ?? null);
    if ( !roll ) return { target, roll: null, success: null };
    // Concentration saves default to DC 10 in dnd5e, so read the DC back from the roll rather than the input.
    const target_ = roll.options?.target ?? dc;
    const success = Number.isFinite(target_) ? (roll.total >= target_) : null;
    return { target, roll, success, dc: Number.isFinite(target_) ? target_ : null, rollMode };
  } catch ( err ) {
    console.error(`${MODULE_ID} |`, err);
    return { target, roll: null, success: null, error: err.message };
  }
}

/**
 * Roll for every target, one after the other, then post one summary message to chat.
 * @param {MassRollTarget[]} targets
 * @param {MassRollOptions} options
 * @returns {Promise<{ results: MassRollResult[], summary: object, message: ChatMessage|null }>}
 */
export async function massRoll(targets, options) {
  const results = [];
  for ( const t of targets ) results.push(await rollOne(t, options));
  const summary = summarize(results);
  const message = results.length ? await postSummary(results, summary, options) : null;
  return { results, summary, message };
}

/* -------------------------------------------- */
/*  Labels                                      */
/* -------------------------------------------- */

/** Label for an ability key. */
export function abilityLabel(key) {
  return CONFIG.DND5E.abilities[key]?.label ?? key ?? "";
}

/** Label for a skill key. */
export function skillLabel(key) {
  return CONFIG.DND5E.skills[key]?.label ?? key ?? "";
}

/** Label for a tool key. */
export function toolLabel(key) {
  try {
    return dnd5e.documents.Trait.keyLabel(key, { trait: "tool" }) ?? key;
  } catch {
    return key;
  }
}

/**
 * Human-readable title for a roll, e.g. "Dexterity Saving Throw".
 * @param {MassRollOptions} options
 * @returns {string}
 */
export function rollTitle(options) {
  const f = (k, d) => game.i18n.format(`MASSROLLER.Title.${k}`, d);
  const ab = options.ability ? abilityLabel(options.ability) : "";
  switch ( options.type ) {
    case "save": return f("Save", { ability: ab });
    case "check": return f("Check", { ability: ab });
    case "skill": return ab ? f("SkillAbility", { skill: skillLabel(options.skill), ability: ab })
      : f("Skill", { skill: skillLabel(options.skill) });
    case "tool": return ab ? f("ToolAbility", { tool: toolLabel(options.tool), ability: ab })
      : f("Tool", { tool: toolLabel(options.tool) });
    case "concentration": return f("Concentration", {});
    default: return options.type;
  }
}

/* -------------------------------------------- */
/*  Chat summary                                */
/* -------------------------------------------- */

/**
 * Post the summary card. The rolls ride along on the message so dice animations (Dice So Nice) play and
 * the roll mode hides them from players the same way it hides any roll.
 * @param {MassRollResult[]} results
 * @param {object} summary
 * @param {MassRollOptions} options
 * @returns {Promise<ChatMessage|null>}
 */
export async function postSummary(results, summary, options) {
  const dcs = [...new Set(results.map(r => r.dc).filter(d => d != null))];
  const dc = dcs.length === 1 ? dcs[0] : null;
  const rows = results.map(r => {
    const d20 = r.roll?.dice?.[0];
    const natural = d20?.total;
    return {
      name: r.target.name,
      img: r.target.img,
      tokenUuid: r.target.token?.uuid ?? "",
      actorUuid: r.target.actor.uuid,
      total: r.roll?.total ?? null,
      formula: r.roll?.formula ?? "",
      natural,
      nat20: natural === 20,
      nat1: natural === 1,
      rolled: !!r.roll,
      success: r.success,
      dc: r.dc ?? null,
      error: r.error ?? null
    };
  });
  const content = await foundry.applications.handlebars.renderTemplate(
    `modules/${MODULE_ID}/templates/summary.hbs`,
    {
      title: rollTitle(options),
      dc,
      hasDC: rows.some(r => r.dc != null),
      advantage: options.advantage && (options.advantage !== "normal")
        ? game.i18n.localize(`MASSROLLER.Advantage.${options.advantage}`) : null,
      bonus: options.bonus?.trim() || null,
      summary,
      rows
    }
  );
  // The summary is as private as every roll in it (a roll made blind in its own dialog stays blind).
  const rollMode = combineRollModes([
    canonicalMode(options.rollMode) ?? currentMode(), ...results.map(r => r.rollMode)
  ], game.user.isGM);
  if ( !rollMode ) {
    ui.notifications.warn("MASSROLLER.Warn.NoSummary", { localize: true });
    return null;
  }
  // The rolls ride on the summary so Foundry applies its roll visibility rules to it (a blind non-roll message
  // would still show its author the results). With individual cards on, each roll already has its own message
  // and dice animation, so leave them off unless they are needed to keep a player's blind summary hidden.
  const needRolls = !options.individualCards || ((rollMode === "blind") && !game.user.isGM);
  const rolls = needRolls ? results.map(r => r.roll).filter(Boolean) : [];
  const data = {
    author: game.user.id,
    speaker: { alias: game.i18n.localize("MASSROLLER.Name") },
    content,
    rolls,
    sound: rolls.length ? CONFIG.sounds.dice : null,
    flags: {
      [MODULE_ID]: {
        summary: true,
        results: rows.map(({ tokenUuid, actorUuid, success, total, name }) => ({ tokenUuid, actorUuid, success, total, name }))
      }
    }
  };
  applyMode(data, rollMode);
  return ChatMessage.implementation.create(data);
}
