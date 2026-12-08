import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDC, buildRollCall, collectTargets, summarize, combineRollModes } from "../scripts/roller.mjs";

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
  const c = buildRollCall({ type: "save", ability: "dex", dc: "15", advantage: "advantage", rollMode: "gmroll" });
  assert.equal(c.method, "rollSavingThrow");
  assert.deepEqual(c.config, { ability: "dex", target: 15, advantage: true });
  assert.deepEqual(c.dialog, { configure: false });
  assert.deepEqual(c.message, { create: false, rollMode: "gmroll" });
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

test("combineRollModes", () => {
  assert.equal(combineRollModes(["publicroll", undefined, null], false), "publicroll");
  assert.equal(combineRollModes(["publicroll", "gmroll"], false), "gmroll");
  assert.equal(combineRollModes(["gmroll", "blindroll"], false), "blindroll");
  assert.equal(combineRollModes(["gmroll", "selfroll"], false), "selfroll");
  assert.equal(combineRollModes(["selfroll", "blindroll"], true), "selfroll");
  assert.equal(combineRollModes(["selfroll", "blindroll"], false), null);
  assert.equal(combineRollModes(["nonsense"], false), "publicroll");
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
