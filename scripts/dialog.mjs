import {
  MODULE_ID, ROLL_TYPES, ADV_MODES, collectTargets, massRoll, parseDC, toolLabel
} from "./roller.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Options remembered between uses of the dialog (per user, client setting). */
export const DEFAULT_OPTIONS = {
  type: "save",
  ability: "dex",
  skill: "prc",
  tool: "",
  abilityOverride: "",
  dc: "",
  advantage: "normal",
  bonus: "",
  rollMode: "",
  prompt: false,
  individualCards: false
};

/**
 * The mass roll dialog: pick a roll, a DC and the tokens, then roll for all of them.
 */
export class MassRollDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {object} options
   * @param {import("./roller.mjs").MassRollTarget[]} [options.targets]  Defaults to the controlled tokens.
   * @param {object} [options.preset]  Roll options to start from instead of the remembered ones.
   */
  constructor({ targets, preset, ...options } = {}) {
    super(options);
    this.targets = targets ?? MassRollDialog.selectedTargets();
    this.excluded = new Set();
    this.preset = preset ?? null;
  }

  static DEFAULT_OPTIONS = {
    id: "mass-roller-dialog",
    tag: "form",
    classes: ["mass-roller"],
    window: { title: "MASSROLLER.Name", icon: "fa-solid fa-dice-d20", resizable: true },
    position: { width: 440, height: "auto" },
    form: { handler: MassRollDialog.#onSubmit, closeOnSubmit: false },
    actions: {
      useSelection: MassRollDialog.#onUseSelection,
      toggleTarget: MassRollDialog.#onToggleTarget
    }
  };

  static PARTS = {
    form: { template: `modules/${MODULE_ID}/templates/dialog.hbs`, scrollable: [".targets"] },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  /** Targets from the tokens the current user has selected on the canvas. */
  static selectedTargets() {
    return collectTargets(canvas.tokens?.controlled ?? []);
  }

  /** Open the dialog for the current selection (or warn when nothing usable is selected). */
  static open(options = {}) {
    const dialog = new this(options);
    if ( !dialog.targets.length ) {
      ui.notifications.warn("MASSROLLER.Warn.NoTokens", { localize: true });
      return null;
    }
    dialog.render({ force: true });
    return dialog;
  }

  /* -------------------------------------------- */

  /** The options the form starts from. */
  get initialOptions() {
    let saved = {};
    try { saved = game.settings.get(MODULE_ID, "lastOptions") ?? {}; } catch {}
    return { ...DEFAULT_OPTIONS, ...saved, ...(this.preset ?? {}) };
  }

  /** @override */
  async _prepareContext(options) {
    const o = this.initialOptions;
    const sorted = obj => Object.entries(obj)
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, game.i18n.lang));
    const abilities = Object.entries(CONFIG.DND5E.abilities).map(([value, a]) => ({ value, label: a.label }));
    const skills = sorted(Object.fromEntries(Object.entries(CONFIG.DND5E.skills).map(([k, s]) => [k, s.label])));
    const tools = sorted(Object.fromEntries(Object.keys(CONFIG.DND5E.tools).map(k => [k, toolLabel(k)])));
    const tool = o.tool && (o.tool in CONFIG.DND5E.tools) ? o.tool : (tools[0]?.value ?? "");
    const rollModes = Object.entries(CONFIG.Dice.rollModes).map(([value, m]) => ({
      value, label: game.i18n.localize(m.label ?? m)
    }));
    return {
      o: { ...o, tool, rollMode: o.rollMode || game.settings.get("core", "rollMode") },
      types: ROLL_TYPES.map(value => ({ value, label: game.i18n.localize(`MASSROLLER.Type.${value}`) })),
      advModes: ADV_MODES.map(value => ({ value, label: game.i18n.localize(`MASSROLLER.Advantage.${value}`) })),
      abilities, skills, tools, rollModes,
      targets: this.targets.map((t, i) => ({
        index: i, name: t.name, img: t.img, included: !this.excluded.has(i)
      })),
      count: this.targets.length - this.excluded.size,
      buttons: [{ type: "submit", icon: "fa-solid fa-dice-d20", label: "MASSROLLER.Roll" }]
    };
  }

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    const type = this.element.querySelector("[name=type]");
    const sync = () => {
      for ( const el of this.element.querySelectorAll("[data-show-for]") ) {
        el.hidden = !el.dataset.showFor.split(" ").includes(type.value);
      }
      // Concentration saves default to DC 10 in dnd5e.
      const dc = this.element.querySelector("[name=dc]");
      dc.placeholder = type.value === "concentration" ? "10" : game.i18n.localize("MASSROLLER.NoDC");
      this.setPosition({ height: "auto" });
    };
    type.addEventListener("change", sync);
    sync();
  }

  /* -------------------------------------------- */

  /** Re-read the canvas selection, keeping the form's current values. */
  static #onUseSelection(event, target) {
    this.preset = this.#readForm();
    this.targets = MassRollDialog.selectedTargets();
    this.excluded.clear();
    this.render();
  }

  /** Include or exclude one target. */
  static #onToggleTarget(event, target) {
    const i = Number(target.closest("[data-index]").dataset.index);
    if ( this.excluded.has(i) ) this.excluded.delete(i);
    else this.excluded.add(i);
    this.preset = this.#readForm();
    this.render();
  }

  /** Current form values as roll options. */
  #readForm() {
    const fd = new foundry.applications.ux.FormDataExtended(this.element);
    return MassRollDialog.toOptions(fd.object);
  }

  /** Normalize raw form values. */
  static toOptions(raw) {
    return {
      type: raw.type,
      ability: raw.ability,
      skill: raw.skill,
      tool: raw.tool,
      abilityOverride: raw.abilityOverride ?? "",
      dc: raw.dc ?? "",
      advantage: raw.advantage || "normal",
      bonus: raw.bonus ?? "",
      rollMode: raw.rollMode,
      prompt: !!raw.prompt,
      individualCards: !!raw.individualCards
    };
  }

  /** Roll for every included target. */
  static async #onSubmit(event, form, formData) {
    const o = MassRollDialog.toOptions(formData.object);
    const bonus = o.bonus.trim();
    if ( bonus && !Roll.validate(bonus) ) {
      // A thrown error is shown as a notification and keeps the dialog open.
      throw new Error(game.i18n.format("MASSROLLER.Warn.BadBonus", { bonus }));
    }
    await game.settings.set(MODULE_ID, "lastOptions", o);
    const targets = this.targets.filter((t, i) => !this.excluded.has(i));
    if ( !targets.length ) throw new Error(game.i18n.localize("MASSROLLER.Warn.NoTokens"));
    // Close before rolling so a second click can't roll twice.
    await this.close({ submitted: true });
    const usesOverride = ["skill", "tool", "concentration"].includes(o.type);
    await massRoll(targets, {
      ...o,
      ability: usesOverride ? (o.abilityOverride || undefined) : o.ability,
      dc: parseDC(o.dc)
    });
  }
}
