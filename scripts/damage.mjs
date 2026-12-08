/**
 * Mass Roller: roll damage once and apply it to everyone on a summary card, full on a failed save and half
 * (or none, or full) on a successful one. Damage goes through dnd5e's Actor#applyDamage, so resistances,
 * immunities, vulnerabilities and temp HP all count.
 */
import { MODULE_ID } from "./roller.mjs";

/** What happens to damage on a successful save. */
export const ON_SAVE = { half: 0.5, none: 0, full: 1 };

/**
 * The damage multiplier for one result.
 * @param {boolean|null} success  The save result; null when the roll had no DC (everyone takes full damage).
 * @param {string} onSave         A key of ON_SAVE.
 * @returns {number}
 */
export function damageMultiplier(success, onSave) {
  if ( success === true ) return ON_SAVE[onSave] ?? ON_SAVE.half;
  return 1;
}

/** Pending damage work per summary message, so applications and undos on one card run one at a time. */
const queues = new Map();

/**
 * Run `fn` after every earlier damage operation on the same message has finished.
 * @param {string} messageId
 * @param {() => Promise<*>} fn
 * @returns {Promise<*>}
 */
export function serialize(messageId, fn) {
  const prev = queues.get(messageId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  queues.set(messageId, tail);
  tail.then(() => { if ( queues.get(messageId) === tail ) queues.delete(messageId); });
  return next;
}

/** Current HP and temp HP of an actor. */
function hpOf(actor) {
  const hp = actor?.system?.attributes?.hp;
  const source = actor?.system?._source?.attributes?.hp;
  return { value: hp?.value ?? 0, temp: hp?.temp ?? 0, tempmax: source?.tempmax ?? 0 };
}

/** The actor for one stored result: the token's actor (unlinked tokens have their own), else the actor. */
function actorFor(result) {
  const token = result.tokenUuid ? fromUuidSync(result.tokenUuid) : null;
  return token?.actor ?? (result.actorUuid ? fromUuidSync(result.actorUuid) : null);
}

/**
 * Roll damage and apply it to every result on a summary message.
 * @param {ChatMessage} message  A Mass Roller summary message.
 * @param {object} options
 * @param {string} options.formula      Damage formula, e.g. "8d6" or "28".
 * @param {string} [options.type]       A key of CONFIG.DND5E.damageTypes.
 * @param {string} [options.onSave]     A key of ON_SAVE.
 * @returns {Promise<object|null>}      The application record stored on the message, or null if nothing happened.
 */
export function applyDamageToSummary(message, options) {
  return serialize(message.id, () => _applyDamage(message, options));
}

async function _applyDamage(message, { formula, type, onSave = "half" }) {
  formula = String(formula ?? "").trim();
  if ( !formula || !Roll.validate(formula) ) {
    ui.notifications.error(game.i18n.format("MASSROLLER.Damage.BadFormula", { formula }));
    return null;
  }
  if ( type && !(type in CONFIG.DND5E.damageTypes) ) type = undefined;
  const results = message.getFlag(MODULE_ID, "results") ?? [];
  const roll = new CONFIG.Dice.DamageRoll(formula, {}, { type, properties: [] });
  await roll.evaluate();

  // Show the damage roll with the same visibility as the summary it belongs to.
  const typeLabel = type ? CONFIG.DND5E.damageTypes[type]?.label : "";
  await ChatMessage.implementation.create({
    author: game.user.id,
    speaker: { alias: game.i18n.localize("MASSROLLER.Name") },
    flavor: game.i18n.format("MASSROLLER.Damage.Flavor", { type: typeLabel ?? "" }).trim(),
    rolls: [roll],
    sound: CONFIG.sounds.dice,
    whisper: message.whisper,
    blind: message.blind,
    flags: { [MODULE_ID]: { damageFor: message.id } }
  });

  const applied = [];
  for ( const r of results ) {
    if ( typeof r.total !== "number" ) continue; // not rolled
    const actor = actorFor(r);
    if ( !actor?.system?.attributes?.hp ) continue;
    const multiplier = damageMultiplier(r.success, onSave);
    const before = hpOf(actor);
    if ( multiplier > 0 ) {
      await actor.applyDamage([{ value: roll.total, type, properties: new Set() }], { multiplier });
    }
    const after = hpOf(actor);
    applied.push({
      tokenUuid: r.tokenUuid, actorUuid: r.actorUuid, success: r.success, multiplier,
      name: r.name ?? actor.name,
      lostValue: before.value - after.value,
      lostTemp: before.temp - after.temp,
      lostTempMax: before.tempmax - after.tempmax // some damage also lowers max HP
    });
  }

  const record = {
    id: foundry.utils.randomID(), formula, total: roll.total, type: type ?? null, onSave,
    applied, undone: false, user: game.user.id
  };
  const history = foundry.utils.deepClone(message.getFlag(MODULE_ID, "damage") ?? []);
  history.push(record);
  await message.setFlag(MODULE_ID, "damage", history);
  return record;
}

/**
 * Undo one damage application: give back exactly the HP and temp HP it took.
 * @param {ChatMessage} message
 * @param {string} id  The record's id.
 */
export function undoDamage(message, id) {
  return serialize(message.id, () => _undoDamage(message, id));
}

async function _undoDamage(message, id) {
  const history = foundry.utils.deepClone(message.getFlag(MODULE_ID, "damage") ?? []);
  const record = history.find(h => h.id === id);
  if ( !record || record.undone ) return;
  for ( const a of record.applied ) {
    const actor = actorFor(a);
    const hp = actor?.system?.attributes?.hp;
    const lostTempMax = a.lostTempMax ?? 0;
    if ( !hp || (!a.lostValue && !a.lostTemp && !lostTempMax) ) continue;
    // Clamp to the effective maximum (max + tempmax), including any max HP this damage took away.
    const sourceTempMax = actor.system._source.attributes.hp.tempmax ?? 0;
    const effectiveMax = (hp.effectiveMax ?? ((hp.max ?? Infinity) + (hp.tempmax ?? 0))) + lostTempMax;
    await actor.update({
      "system.attributes.hp.tempmax": sourceTempMax + lostTempMax,
      "system.attributes.hp.value": Math.clamp(hp.value + a.lostValue, 0, Math.max(effectiveMax, 0)),
      "system.attributes.hp.temp": Math.max(0, hp.temp + a.lostTemp)
    });
  }
  record.undone = true;
  await message.setFlag(MODULE_ID, "damage", history);
}

/* -------------------------------------------- */
/*  Card controls (GM only)                     */
/* -------------------------------------------- */

/**
 * Add the damage box to a rendered summary message. Added at render time rather than stored in the
 * message content, so only GMs ever see it.
 * @param {ChatMessage} message
 * @param {HTMLElement} html
 */
export function addDamageControls(message, html) {
  if ( !game.user.isGM || !message.isContentVisible ) return;
  const summary = html.querySelector(".mass-roller-summary");
  if ( !summary ) return;
  const results = message.getFlag(MODULE_ID, "results") ?? [];
  if ( !results.some(r => typeof r.total === "number") ) return;
  const hasDC = results.some(r => typeof r.success === "boolean");
  const last = game.settings.get(MODULE_ID, "lastDamage") ?? {};
  const t = k => game.i18n.localize(`MASSROLLER.Damage.${k}`);
  const esc = foundry.utils.escapeHTML;

  const box = document.createElement("div");
  box.className = "mass-roller-damage";
  const typeOptions = [`<option value="">${t("Untyped")}</option>`]
    .concat(Object.entries(CONFIG.DND5E.damageTypes).map(([k, d]) =>
      `<option value="${k}" ${k === last.type ? "selected" : ""}>${esc(d.label)}</option>`)).join("");
  const saveOptions = Object.keys(ON_SAVE).map(k =>
    `<option value="${k}" ${k === (last.onSave ?? "half") ? "selected" : ""}>${t(`OnSave.${k}`)}</option>`).join("");
  box.innerHTML = `
    <div class="damage-inputs">
      <input type="text" name="formula" placeholder="${t("FormulaPlaceholder")}" aria-label="${t("Formula")}">
      <select name="type" aria-label="${t("Type")}">${typeOptions}</select>
    </div>
    <div class="damage-inputs">
      ${hasDC ? `<select name="onSave" aria-label="${t("OnSaveLabel")}">${saveOptions}</select>` : `<span class="all-full">${t("AllFull")}</span>`}
      <button type="button" data-mass-roller-damage="apply"><i class="fa-solid fa-burst"></i> ${t("Apply")}</button>
    </div>`;

  // Applications so far.
  for ( const rec of message.getFlag(MODULE_ID, "damage") ?? [] ) {
    const row = document.createElement("div");
    row.className = `damage-record${rec.undone ? " undone" : ""}`;
    const typeLabel = rec.type ? (CONFIG.DND5E.damageTypes[rec.type]?.label ?? rec.type) : "";
    const who = rec.applied.map(a => `${esc(a.name)} −${a.lostValue + a.lostTemp}`).join(", ");
    row.innerHTML = `<span class="what"><strong>${rec.total}</strong> ${esc(typeLabel)} <span class="formula">(${esc(rec.formula)})</span>: ${who || t("Nobody")}</span>`
      + (rec.undone ? `<span class="undone-tag">${t("Undone")}</span>`
        : `<button type="button" class="undo" data-mass-roller-undo="${rec.id}" data-tooltip="${t("UndoHint")}"><i class="fa-solid fa-rotate-left"></i> ${t("Undo")}</button>`);
    box.append(row);
  }
  summary.append(box);

  const apply = box.querySelector("[data-mass-roller-damage=apply]");
  const formula = box.querySelector("[name=formula]");
  const go = async () => {
    if ( apply.disabled ) return;
    apply.disabled = true;
    try {
      const options = {
        formula: formula.value,
        type: box.querySelector("[name=type]").value || undefined,
        onSave: box.querySelector("[name=onSave]")?.value ?? "half"
      };
      await game.settings.set(MODULE_ID, "lastDamage", { type: options.type ?? "", onSave: options.onSave });
      await applyDamageToSummary(message, options);
    } finally {
      apply.disabled = false;
    }
  };
  apply.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); go(); });
  formula.addEventListener("keydown", event => {
    if ( event.key === "Enter" ) { event.preventDefault(); event.stopPropagation(); go(); }
  });
  for ( const el of box.querySelectorAll("input, select") ) el.addEventListener("click", e => e.stopPropagation());
  for ( const b of box.querySelectorAll("[data-mass-roller-undo]") ) {
    b.addEventListener("click", event => {
      event.preventDefault(); event.stopPropagation();
      b.disabled = true;
      undoDamage(message, b.dataset.massRollerUndo);
    });
  }
}
