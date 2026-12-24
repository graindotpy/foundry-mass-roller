import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDC, buildRollCall, collectTargets, summarize, combineRollModes } from "../scripts/roller.mjs";
import {
  MODES, applyMode, canonicalMode, currentMode, modeChoices, nativeMode
} from "../scripts/modes.mjs";

/** Run `fn` with stand-ins for the Foundry globals of one version. */
function onFoundry(generation, setting, fn) {
  const calls = [];
  const label = { public: "Public", gm: "GM", blind: "Blind", self: "Self" };
  const old = { publicroll: "Public", gmroll: "GM", blindroll: "Blind", selfroll: "Self" };
  const entries = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { label: v }]));
  const settings = generation < 14 ? { rollMode: setting } : { messageMode: setting };
  Object.assign(globalThis, {
    game: {
      release: { generation }, i18n: { localize: k => k },
      settings: { get: (ns, key) => {
        if ( !(key in settings) ) throw new Error(`${ns}.${key} is not a setting on v${generation}`);
        return settings[key];
      } }
    },
    CONFIG: generation < 14 ? { Dice: { rollModes: entries(old) } }
      : { Dice: {}, ChatMessage: { modes: entries({ ...label, ic: "In character" }) } },
    ChatMessage: { implementation: generation < 14
      ? { applyRollMode: (data, mode) => calls.push(mode) } : { applyMode: (data, mode) => calls.push(mode) } }
  });
  try { return fn(calls); }
  finally { for ( const k of ["game", "CONFIG", "ChatMessage"] ) delete globalThis[k]; }
}

test("parseDC", () => {
  assert.equal(parseDC(""), null);
  assert.equal(parseDC(null), null);
  assert.equal(parseDC("abc"), null);
  assert.equal(parseDC("0"), null);
  assert.equal(parseDC("-3"), null);
  assert.equal(parseDC("15"), 15);
  assert.equal(parseDC(13.7), 13);
});

test("buildRollCall: save with DC and advantage", () => {
  const c = buildRollCall({ type: "save", ability: "dex", dc: "15", advantage: "advantage", rollMode: "gm" });
  assert.equal(c.method, "rollSavingThrow");
  assert.deepEqual(c.config, { ability: "dex", target: 15, advantage: true });
  assert.deepEqual(c.dialog, { configure: false });
  assert.deepEqual(c.message, { create: false, rollMode: "gm" });
});

test("buildRollCall: normal advantage passes nothing, so actor effects still apply", () => {
  const c = buildRollCall({ type: "check", ability: "str", advantage: "normal" });
  assert.deepEqual(c.config, { ability: "str" });
});

test("buildRollCall: skill with ability override, bonus, prompt and cards", () => {
  const c = buildRollCall({ type: "skill", skill: "ste", ability: "int", bonus: " 1d4 ", prompt: true,
    individualCards: true, advantage: "disadvantage" });
  assert.equal(c.method, "rollSkill");
  assert.equal(c.config.skill, "ste");
  assert.equal(c.config.ability, "int");
  assert.equal(c.config.disadvantage, true);
  assert.deepEqual(c.config.rolls, [{ parts: ["1d4"], data: {}, options: {} }]);
  assert.deepEqual(c.dialog, { configure: true });
  assert.equal(c.message.create, true);
});

test("buildRollCall: tool and concentration", () => {
  assert.equal(buildRollCall({ type: "tool", tool: "thief" }).method, "rollToolCheck");
  assert.deepEqual(buildRollCall({ type: "tool", tool: "thief" }).config, { tool: "thief" });
  const c = buildRollCall({ type: "concentration", dc: "" });
  assert.equal(c.method, "rollConcentration");
  assert.equal("target" in c.config, false);
  assert.throws(() => buildRollCall({ type: "nope" }));
});

test("collectTargets dedupes linked actors and skips unusable tokens", () => {
  const pc = { uuid: "Actor.pc", name: "PC", img: "pc.png", isOwner: true, system: { abilities: {} } };
  const npc = { uuid: "Scene.s.Token.t2.Actor.npc", name: "Goblin", img: "g.png", isOwner: true, system: { abilities: {} } };
  const group = { uuid: "Actor.g", name: "Party", isOwner: true, system: {} };
  const notMine = { uuid: "Actor.x", name: "X", isOwner: false, system: { abilities: {} } };
  const tok = (actor, name, src) => ({ document: { actor, name, texture: { src } } });
  const targets = collectTargets([tok(pc, "PC 1", "a.png"), tok(pc, "PC 2", "b.png"), tok(npc, "Goblin 1", "g1.png"),
    tok(group, "Party", "p.png"), tok(notMine, "X", "x.png"), tok(null, "Empty", "e.png")]);
  assert.deepEqual(targets.map(t => t.name), ["PC 1", "Goblin 1"]);
  assert.equal(targets[1].img, "g1.png");
});

test("summarize", () => {
  const s = summarize([
    { roll: {}, success: true }, { roll: {}, success: false }, { roll: {}, success: false },
    { roll: null, success: null }, { roll: {}, success: null }
  ]);
  assert.deepEqual(s, { total: 5, rolled: 4, passed: 1, failed: 2, skipped: 1 });
});

test("buildRollCall: the roll mode goes to dnd5e under the running Foundry's name", () => {
  const mode = rollMode => buildRollCall({ type: "check", ability: "str", rollMode }).message.rollMode;
  onFoundry(13, "publicroll", () => {
    assert.equal(mode("gm"), "gmroll");
    assert.equal(mode("gmroll"), "gmroll");
  });
  onFoundry(14, "public", () => {
    assert.equal(mode("gm"), "gm");
    assert.equal(mode("gmroll"), "gm");
  });
  for ( const none of [undefined, "", "nonsense"] ) {
    assert.equal("rollMode" in buildRollCall({ type: "check", ability: "str", rollMode: none }).message, false);
  }
});

test("combineRollModes", () => {
  assert.equal(combineRollModes(["public", undefined, null], false), "public");
  assert.equal(combineRollModes(["public", "gm"], false), "gm");
  assert.equal(combineRollModes(["gm", "blind"], false), "blind");
  assert.equal(combineRollModes(["gm", "self"], false), "self");
  assert.equal(combineRollModes(["self", "blind"], true), "self");
  assert.equal(combineRollModes(["self", "blind"], false), null);
  assert.equal(combineRollModes(["nonsense"], false), "public");
});

test("combineRollModes: old and new names mix, so nothing private is posted publicly", () => {
  assert.equal(combineRollModes(["publicroll", "gm"], false), "gm");
  assert.equal(combineRollModes(["public", "gmroll"], false), "gm");
  assert.equal(combineRollModes(["gm", "blindroll"], false), "blind");
  assert.equal(combineRollModes(["selfroll", "blind"], false), null);
});

test("roll mode names convert both ways", () => {
  assert.deepEqual(["publicroll", "gmroll", "blindroll", "selfroll"].map(canonicalMode), MODES);
  assert.deepEqual(MODES.map(canonicalMode), MODES);
  assert.equal(canonicalMode("ic"), "public");
  for ( const none of ["", undefined, null, "nonsense"] ) assert.equal(canonicalMode(none), null);
  assert.deepEqual(MODES.map(m => nativeMode(m, true)), ["publicroll", "gmroll", "blindroll", "selfroll"]);
  assert.deepEqual(MODES.map(m => nativeMode(m, false)), MODES);
  assert.equal(nativeMode("", true), null);
});

test("v13 and v14 each get their own setting, labels and message call", () => {
  const labels = ["Public", "GM", "Blind", "Self"];
  onFoundry(13, "blindroll", calls => {
    assert.equal(currentMode(), "blind");
    assert.deepEqual(modeChoices(), MODES.map((value, i) => ({ value, label: labels[i] })));
    applyMode({}, "self");
    assert.deepEqual(calls, ["selfroll"]);
  });
  onFoundry(14, "gm", calls => {
    assert.equal(currentMode(), "gm");
    assert.deepEqual(modeChoices(), MODES.map((value, i) => ({ value, label: labels[i] })));
    applyMode({}, "self");
    assert.deepEqual(calls, ["self"]);
  });
  onFoundry(14, "ic", () => assert.equal(currentMode(), "public"));
});

test("damageMultiplier", async () => {
  const { damageMultiplier } = await import("../scripts/damage.mjs");
  assert.equal(damageMultiplier(false, "half"), 1);
  assert.equal(damageMultiplier(true, "half"), 0.5);
  assert.equal(damageMultiplier(true, "none"), 0);
  assert.equal(damageMultiplier(true, "full"), 1);
  assert.equal(damageMultiplier(true, "bogus"), 0.5);
  assert.equal(damageMultiplier(null, "none"), 1);
});

test("serialize runs operations on one message in order, even after a failure", async () => {
  const { serialize } = await import("../scripts/damage.mjs");
  const log = [];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const a = serialize("m1", async () => { log.push("a start"); await wait(20); log.push("a end"); });
  const b = serialize("m1", async () => { log.push("b start"); throw new Error("boom"); });
  const c = serialize("m1", async () => { log.push("c start"); await wait(5); log.push("c end"); return 3; });
  const other = serialize("m2", async () => { log.push("other"); });
  await a; await assert.rejects(b); assert.equal(await c, 3); await other;
  assert.deepEqual(log.filter(l => l !== "other"), ["a start", "a end", "b start", "c start", "c end"]);
  assert.ok(log.indexOf("other") < log.indexOf("a end"));
});
