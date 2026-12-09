import { MODULE_ID, collectTargets, massRoll, rollOne, summarize, postSummary } from "./roller.mjs";
import { MassRollDialog } from "./dialog.mjs";
import { addDamageControls, applyDamageToSummary, undoDamage } from "./damage.mjs";

/** Open the dialog for the tokens currently selected on the canvas. */
function openForSelection(options = {}) {
  return MassRollDialog.open(options);
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "lastOptions", {
    scope: "client",
    config: false,
    type: Object,
    default: {}
  });
  game.settings.register(MODULE_ID, "lastDamage", {
    scope: "client",
    config: false,
    type: Object,
    default: {}
  });

  game.keybindings.register(MODULE_ID, "open", {
    name: "MASSROLLER.Keybinding.Open",
    hint: "MASSROLLER.Keybinding.OpenHint",
    editable: [{ key: "KeyR", modifiers: ["Shift"] }],
    onDown: () => {
      if ( !canvas.ready ) return false;
      openForSelection();
      return true;
    }
  });
});

Hooks.once("ready", () => {
  if ( game.system.id !== "dnd5e" ) {
    ui.notifications.warn("MASSROLLER.Warn.System", { localize: true });
    return;
  }
  const mod = game.modules.get(MODULE_ID);
  mod.api = {
    /** Open the dialog. `targets` defaults to the selected tokens; `preset` fills in the form. */
    open: openForSelection,
    /** Roll without the dialog, e.g. from a macro: `api.roll({ type: "save", ability: "dex", dc: 15 })`. */
    roll: (options, tokens) => massRoll(collectTargets(tokens ?? canvas.tokens.controlled), options),
    /** Roll damage and apply it to a summary message's results: `api.applyDamage(message, { formula: "8d6",
     *  type: "fire", onSave: "half" })`. */
    applyDamage: applyDamageToSummary,
    undoDamage,
    collectTargets, massRoll, rollOne, summarize, postSummary,
    MassRollDialog
  };
});

/* -------------------------------------------- */
/*  Right-click: Token HUD button               */
/* -------------------------------------------- */

/**
 * The tokens the HUD button would roll for: the selection, plus the right-clicked token if it isn't selected.
 * @param {TokenHUD} hud
 * @returns {number}
 */
function hudRollCount(hud) {
  const controlled = canvas.tokens?.controlled ?? [];
  const token = hud?.object;
  return controlled.length + ((token && !controlled.includes(token)) ? 1 : 0);
}

/**
 * Show the HUD button only when it would roll for more than one token, and keep its count current.
 * One token can still use Shift+R or the token controls button.
 * @param {TokenHUD} hud
 * @param {HTMLElement} button
 */
function refreshHudButton(hud, button) {
  const count = hudRollCount(hud);
  button.classList.toggle("mass-roller-hidden", count < 2);
  button.dataset.tooltip = game.i18n.format("MASSROLLER.HudTooltip", { count });
  button.setAttribute("aria-label", button.dataset.tooltip);
  button.innerHTML = `<i class="fa-solid fa-dice-d20"></i><span class="count">${count}</span>`;
}

Hooks.on("renderTokenHUD", (hud, html) => {
  if ( game.system.id !== "dnd5e" ) return;
  const col = html.querySelector(".col.left") ?? html.querySelector(".col");
  if ( !col ) return;
  let button = col.querySelector(".mass-roller-hud");
  if ( !button ) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "control-icon mass-roller-hud";
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      // Right-clicking a token that isn't selected only opens its HUD; roll for the selection plus that token.
      const token = hud.object;
      if ( token && !token.controlled ) token.control({ releaseOthers: false });
      hud.close();
      openForSelection();
    });
    col.append(button);
  }
  refreshHudButton(hud, button);
});

// Selecting or releasing tokens while the HUD is open (e.g. shift-click) shows or hides the button.
let hudRefreshQueued = false;
Hooks.on("controlToken", () => {
  if ( hudRefreshQueued ) return;
  hudRefreshQueued = true;
  // releaseAll and box selection fire this once per token; refresh once after they finish.
  queueMicrotask(() => {
    hudRefreshQueued = false;
    const hud = canvas.hud?.token;
    const button = hud?.rendered ? hud.element?.querySelector(".mass-roller-hud") : null;
    if ( button ) refreshHudButton(hud, button);
  });
});

/* -------------------------------------------- */
/*  Token controls button                       */
/* -------------------------------------------- */

Hooks.on("getSceneControlButtons", controls => {
  if ( game.system.id !== "dnd5e" ) return;
  const tokens = controls.tokens;
  if ( !tokens?.tools ) return;
  tokens.tools.massRoller = {
    name: "massRoller",
    title: "MASSROLLER.ControlTitle",
    icon: "fa-solid fa-dice-d20",
    order: Object.keys(tokens.tools).length,
    button: true,
    visible: true,
    onChange: () => openForSelection()
  };
});

/* -------------------------------------------- */
/*  Chat summary buttons                        */
/* -------------------------------------------- */

Hooks.on("renderChatMessageHTML", (message, html) => {
  if ( !message.getFlag(MODULE_ID, "summary") ) return;
  addDamageControls(message, html);
  for ( const button of html.querySelectorAll("[data-mass-roller-select]") ) {
    button.addEventListener("click", event => {
      event.preventDefault();
      selectResults(message, button.dataset.massRollerSelect === "pass");
    });
  }
  // Clicking a row pans to that token.
  for ( const row of html.querySelectorAll(".mass-roller-summary .result[data-token-uuid]") ) {
    row.addEventListener("click", async event => {
      if ( event.target.closest("button") ) return;
      const token = await fromUuid(row.dataset.tokenUuid);
      if ( token?.object && (token.parent === canvas.scene) ) {
        token.object.control({ releaseOthers: !event.shiftKey });
        canvas.animatePan({ x: token.object.center.x, y: token.object.center.y });
      }
    });
  }
});

/**
 * Select the tokens that passed (or failed) a mass roll on the current scene.
 * @param {ChatMessage} message
 * @param {boolean} passed
 */
function selectResults(message, passed) {
  const results = message.getFlag(MODULE_ID, "results") ?? [];
  const wanted = results.filter(r => r.success === passed).map(r => r.tokenUuid).filter(Boolean);
  const tokens = wanted.map(uuid => fromUuidSync(uuid)?.object)
    .filter(t => t && (t.document.parent === canvas.scene) && t.isOwner);
  canvas.tokens.releaseAll();
  for ( const t of tokens ) t.control({ releaseOthers: false });
  if ( !tokens.length ) ui.notifications.info("MASSROLLER.Warn.NoneToSelect", { localize: true });
}
