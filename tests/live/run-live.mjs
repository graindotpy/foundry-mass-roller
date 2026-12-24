/**
 * Live test of Mass Roller on a private Foundry instance managed by FoundryKeeper's fk-live tool
 * (Adam-PC: ~/Documents/FoundryKeeper/live-test). Needs no LegendKeeper access.
 *
 *   node tests/live/run-live.mjs [instance=mr1]
 *
 * Runs on Foundry v13 and v14: FK_LIVE_HOME picks the test setup, and with it the Foundry version.
 *
 * Creates the instance on first use (a copy of the test world, with the FoundryKeeper module removed so
 * nothing talks to LegendKeeper), links this checkout in as the mass-roller module, holds the instance's
 * test lock, runs the checks in a headless Chrome as GM user claude2, then stops the server again.
 *
 * Env: FK_LIVE_HOME, FOUNDRY_USER (default claude2), HEADED=1, KEEP_UP=1 (leave the server running),
 *      SHOTS (screenshot folder, default <FK_LIVE_HOME>/mass-roller-shots).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE_DIR = resolve(HERE, "../..");
const HOME = resolve(process.env.FK_LIVE_HOME ?? join(homedir(), "Documents/FoundryKeeper/live-test"));
const FK = join(HOME, "repo/tools/live/fk-live.mjs");
const NAME = process.argv[2] ?? "mr1";
const INST = join(HOME, "instances", NAME);
const SHOTS = resolve(process.env.SHOTS ?? join(HOME, "mass-roller-shots"));
const USER = process.env.FOUNDRY_USER ?? "claude2";
const win = process.platform === "win32";

const fk = (...args) => {
  const r = spawnSync(process.execPath, [FK, ...args], { stdio: "inherit", env: process.env });
  if (r.status !== 0) throw new Error(`fk-live ${args.join(" ")} failed (${r.status})`);
};
function link(target, at) {
  try { if (lstatSync(at)) rmSync(at, { recursive: false, force: true }); } catch {}
  symlinkSync(resolve(target), at, win ? "junction" : "dir");
}

// 1. Instance: create once, swap FoundryKeeper out for this module.
if ( !existsSync(join(INST, "instance.json")) ) fk("init", NAME);
const fkLink = join(INST, "Data/modules/foundrykeeper");
try { if (lstatSync(fkLink)) rmSync(fkLink, { recursive: false, force: true }); } catch {}
link(MODULE_DIR, join(INST, "Data/modules/mass-roller"));
const meta = JSON.parse(readFileSync(join(INST, "instance.json"), "utf8"));
const URL_ = `http://127.0.0.1:${meta.port}`;

// 2. Lock (same format as fk-live, so `fk-live down` and the idle timer respect it).
const lockFile = join(INST, "test.lock");
try { writeFileSync(lockFile, `mass-roller live test pid ${process.pid} ${new Date().toISOString()}\n`, { flag: "wx" }); }
catch (e) {
  if (e.code !== "EEXIST") throw e;
  const pid = Number(/pid (\d+)/.exec(readFileSync(lockFile, "utf8"))?.[1]);
  let alive = false; try { process.kill(pid, 0); alive = true; } catch {}
  if (alive) { console.error(`instance ${NAME} is in use: ${readFileSync(lockFile, "utf8")}`); process.exit(1); }
  writeFileSync(lockFile, `mass-roller live test pid ${process.pid} ${new Date().toISOString()}\n`);
}
let cleaned = false;
const cleanUp = () => {
  if ( cleaned ) return; cleaned = true;
  rmSync(lockFile, { force: true });
  if ( process.env.KEEP_UP ) { console.log("KEEP_UP set: server left running (stop with fk-live down)"); return; }
  try { fk("stop", NAME); } catch (e) { console.error(e.message); }
};
process.on("exit", cleanUp);
process.on("SIGINT", () => process.exit(130));

// 3. Run.
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
};

let browser;
try {
  fk("start", NAME);
  mkdirSync(SHOTS, { recursive: true });
  const { chromium } = await import(pathToFileURL(join(HOME, "node_modules/playwright-core/index.mjs")).href);
  browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED,
    args: ["--enable-gpu", "--ignore-gpu-blocklist"] });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  let phase = "login";
  // dnd5e reports its own spell lists as missing when its compendiums don't load, which happens when several
  // instances share one copy of them.
  const pageError = (p, e) => {
    const text = `[${p}] ${e.stack ?? e}`;
    if ( /could not be found to register as spell list/.test(text) && !/mass-roller/.test(text) ) dnd5eNoise++;
    else errors.push(text);
  };
  let dnd5eNoise = 0;
  page.on("pageerror", e => pageError(phase, e));
  const deprecated = [];
  page.on("console", m => {
    if ( !/mass-roller/i.test(m.text()) ) return;
    if ( m.type() === "error" ) errors.push(m.text());
    else if ( /deprecat|backwards-compatible|since version/i.test(m.text()) ) deprecated.push(`[${phase}] ${m.text()}`);
  });

  const login = async (p = page, user = USER) => {
    await p.goto(`${URL_}/join`);
    await p.selectOption('select[name="userid"], select[name="userId"]', { label: user }); // v13, v14
    await p.click('button[name="join"]');
    await p.waitForFunction(() => window.game?.ready === true, null, { timeout: 120000 });
  };
  await login();

  // Enable the module (and make sure FoundryKeeper is off) then reload.
  const needsReload = await page.evaluate(async () => {
    const conf = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration"));
    const want = { ...conf, "mass-roller": true, foundrykeeper: false };
    if ( conf["mass-roller"] === true && !conf.foundrykeeper ) return false;
    await game.settings.set("core", "moduleConfiguration", want);
    return true;
  });
  if ( needsReload ) {
    await page.waitForTimeout(1000);
    await login();
  }
  const versions = await page.evaluate(() => ({
    foundry: game.version, dnd5e: game.system.version, active: game.modules.get("mass-roller")?.active,
    api: !!game.modules.get("mass-roller")?.api, title: game.modules.get("mass-roller")?.title,
    gpu: (() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      const ext = gl?.getExtension("WEBGL_debug_renderer_info");
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    })()
  }));
  console.log("versions", versions);
  check("module active with API", versions.active && versions.api);
  check("title has the [Grainserver] prefix", versions.title?.startsWith("[Grainserver] "), versions.title);
  // dnd5e's own roll dialog uses the running Foundry's names for the roll modes.
  const v13 = Number.parseInt(versions.foundry) < 14;
  const blindName = v13 ? "blindroll" : "blind";

  phase = "fixture";
  // Fixture: a scene with three actors (two linked PCs, one unlinked NPC placed twice).
  await page.evaluate(async () => {
    for ( const s of game.scenes.filter(s => s.name === "Mass Roller Test") ) await s.delete();
    for ( const a of game.actors.filter(a => a.name.startsWith("MR ")) ) await a.delete();
    for ( const u of game.users.filter(u => u.name === "MR Player") ) await u.delete();
    await ChatMessage.deleteDocuments(game.messages.filter(m => m.getFlag("mass-roller", "summary")).map(m => m.id));
    const mk = (name, type, abilities, extra = {}) => Actor.create({
      name, type, img: "icons/svg/mystery-man.svg",
      system: { abilities: Object.fromEntries(Object.entries(abilities).map(([k, v]) => [k, { value: v }])), ...extra }
    });
    const fighter = await mk("MR Fighter", "character", { str: 18, dex: 10, con: 16 });
    await fighter.update({ "system.abilities.str.proficient": 1, "system.abilities.con.proficient": 1 });
    const rogue = await mk("MR Rogue", "character", { str: 8, dex: 20, con: 12 });
    const goblin = await mk("MR Goblin", "npc", { str: 8, dex: 14, con: 10 });
    const scene = await Scene.create({ name: "Mass Roller Test", width: 2000, height: 1400, grid: { size: 100 } });
    // Activating redraws the canvas for everyone; wait for that draw to finish before adding tokens,
    // or Foundry draws token rulers against a half-built grid layer.
    const drawn = new Promise(r => Hooks.on("canvasReady", c => { if ( c.scene?.id === scene.id ) r(); }));
    await scene.activate();
    if ( canvas.scene?.id !== scene.id ) await scene.view();
    await Promise.race([drawn, new Promise(r => setTimeout(r, 15000))]);
    const t = (actor, x, y, name) => ({ ...actor.prototypeToken.toObject(), actorId: actor.id, x, y, name,
      actorLink: actor.type === "character" });
    await scene.createEmbeddedDocuments("Token", [
      t(fighter, 500, 500, "Fighter"), t(rogue, 700, 500, "Rogue"),
      t(goblin, 900, 500, "Goblin 1"), t(goblin, 1100, 500, "Goblin 2")
    ]);
  });
  await page.waitForFunction(() => canvas.ready && canvas.scene?.name === "Mass Roller Test"
    && canvas.tokens.placeables.length === 4, null, { timeout: 30000 });
  await page.waitForTimeout(500);

  phase = "A";
  // A. Right-click flow: select three tokens, right-click one, click the HUD button, roll a DC 13 Dex save.
  const rogueScreen = await page.evaluate(() => {
    const t = canvas.tokens.placeables.find(t => t.name === "Rogue");
    const p = canvas.stage.worldTransform.apply(t.center);
    const r = canvas.app.view.getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
  });
  const hudButton = () => page.evaluate(() => {
    const b = document.querySelector("#token-hud .mass-roller-hud");
    return { open: !!canvas.hud.token?.rendered, present: !!b, visible: !!b && b.offsetParent !== null,
      count: b?.querySelector(".count")?.textContent ?? null };
  });
  // A0. One token selected: the HUD has no mass roll button.
  await page.evaluate(() => {
    canvas.tokens.releaseAll();
    canvas.tokens.placeables.find(t => t.name === "Rogue").control();
  });
  await page.mouse.click(rogueScreen.x, rogueScreen.y, { button: "right" });
  await page.waitForSelector("#token-hud", { state: "visible", timeout: 5000 }).catch(() => {});
  const single = await hudButton();
  check("one token: HUD opens without the mass roll button", single.open && !single.visible, JSON.stringify(single));
  await page.screenshot({ path: join(SHOTS, "0-token-hud-single.png") });
  // A1. Selecting more tokens while the HUD is open shows the button with the new count.
  await page.evaluate(() => {
    for ( const t of canvas.tokens.placeables.filter(t => !["Rogue", "Goblin 2"].includes(t.name)) ) {
      t.control({ releaseOthers: false });
    }
  });
  await page.waitForTimeout(300);
  const grown = await hudButton();
  check("selecting more tokens with the HUD open shows the button",
    !grown.open || (grown.visible && grown.count === "3"), JSON.stringify(grown));
  // A2. Right-clicking an unselected token selects only it, so no button; Shift+right-click adds it, so 2.
  await page.evaluate(() => {
    canvas.hud.token.close();
    canvas.tokens.releaseAll();
    canvas.tokens.placeables.find(t => t.name === "Goblin 2").control();
  });
  await page.mouse.click(rogueScreen.x, rogueScreen.y, { button: "right" });
  await page.waitForTimeout(300);
  const plain = await hudButton();
  check("right-click an unselected token: no button", plain.open && !plain.visible, JSON.stringify(plain));
  await page.evaluate(() => {
    canvas.hud.token.close();
    canvas.tokens.releaseAll();
    canvas.tokens.placeables.find(t => t.name === "Goblin 2").control();
  });
  await page.keyboard.down("Shift");
  await page.mouse.click(rogueScreen.x, rogueScreen.y, { button: "right" });
  await page.keyboard.up("Shift");
  await page.waitForTimeout(300);
  const plusOne = await hudButton();
  check("shift+right-click a second token: button counts 2", plusOne.visible && plusOne.count === "2",
    JSON.stringify(plusOne));
  await page.evaluate(() => {
    canvas.hud.token.close();
    canvas.tokens.releaseAll();
    for ( const t of canvas.tokens.placeables.filter(t => t.name !== "Goblin 2") ) t.control({ releaseOthers: false });
  });
  await page.mouse.click(rogueScreen.x, rogueScreen.y, { button: "right" });
  let hudOk = true;
  try { await page.waitForSelector("#token-hud .mass-roller-hud", { state: "visible", timeout: 5000 }); }
  catch { hudOk = false; }
  check("right-click shows the HUD button", hudOk);
  if ( !hudOk ) await page.evaluate(() => canvas.hud.token.bind(canvas.tokens.placeables.find(t => t.name === "Rogue")));
  await page.waitForSelector("#token-hud .mass-roller-hud", { state: "visible", timeout: 5000 });
  await page.screenshot({ path: join(SHOTS, "1-token-hud.png") });
  await page.click("#token-hud .mass-roller-hud");
  await page.waitForSelector("#mass-roller-dialog", { state: "visible", timeout: 5000 });
  const dialogTargets = await page.$$eval("#mass-roller-dialog .target .name", els => els.map(e => e.textContent));
  check("dialog lists the three selected tokens", dialogTargets.length === 3, JSON.stringify(dialogTargets));
  await page.selectOption("#mass-roller-dialog [name=type]", "save");
  await page.selectOption("#mass-roller-dialog [name=ability]", "dex");
  await page.fill("#mass-roller-dialog [name=dc]", "13");
  await page.selectOption("#mass-roller-dialog [name=advantage]", "normal");
  await page.selectOption("#mass-roller-dialog [name=rollMode]", "public");
  const skillHidden = await page.$eval("#mass-roller-dialog [name=skill]", el => el.closest(".form-group").hidden);
  check("skill field hidden for saves", skillHidden);
  await page.screenshot({ path: join(SHOTS, "2-dialog.png") });
  const before = await page.evaluate(() => game.messages.size);
  await page.click("#mass-roller-dialog button[type=submit]");
  await page.waitForFunction(n => game.messages.contents.slice(n).some(m => m.getFlag("mass-roller", "summary")),
    before, { timeout: 20000 });
  const save = await page.evaluate(n => {
    const msgs = game.messages.contents.slice(n);
    const m = msgs.find(m => m.getFlag("mass-roller", "summary"));
    const res = m.getFlag("mass-roller", "results");
    return {
      newMessages: msgs.length,
      rolls: m.rolls.map(r => ({ total: r.total, target: r.options.target, formula: r.formula })),
      res,
      html: m.content
    };
  }, before);
  check("one summary message, no per-actor cards", save.newMessages === 1, `got ${save.newMessages}`);
  check("three results", save.res.length === 3);
  check("DC 13 on every roll", save.rolls.every(r => r.target === 13), JSON.stringify(save.rolls));
  check("pass/fail matches totals", save.res.every(r => r.success === (r.total >= 13)), JSON.stringify(save.res));
  const passed = save.res.filter(r => r.success).length;
  check("summary shows counts", save.html.includes(`${passed} passed`) && save.html.includes(`${3 - passed} failed`));
  // Rogue dex 20: +5; Fighter dex 10: +0; the totals must reflect each actor's own modifier.
  check("save formulas use each actor's modifier", save.rolls.some(r => /\+ 5/.test(r.formula)), JSON.stringify(save.rolls.map(r => r.formula)));
  // Show the chat log and scroll it to the bottom so the summary card is on screen.
  const summaryId = await page.evaluate(n => game.messages.contents.slice(n).find(m => m.getFlag("mass-roller", "summary")).id, before);
  const cardSel = `#chat .chat-message[data-message-id="${summaryId}"]`;
  await page.evaluate(async () => { ui.sidebar.expand?.(); ui.chat.activate?.(); await ui.chat.scrollBottom?.(); });
  await page.waitForTimeout(800);
  check("the chat log shows the card itself, not the bare dice", await page.locator(`${cardSel} .mass-roller-summary .result`).count() === 3
    && await page.locator(`${cardSel} .dice-roll`).count() === 0);
  await page.locator(cardSel).screenshot({ path: join(SHOTS, "3-summary-card.png") }).catch(e => console.log("card screenshot:", e.message));
  await page.screenshot({ path: join(SHOTS, "3b-screen.png") });

  // H. Damage box on the summary. DC 30 makes every save fail and DC 1 every save pass, so both sides are
  // tested whatever the dice do. The Fighter resists fire.
  phase = "H";
  await page.evaluate(async () => {
    for ( const t of canvas.tokens.placeables ) {
      await t.actor.update({ "system.attributes.hp.max": 40, "system.attributes.hp.value": 40, "system.attributes.hp.temp": 0 });
    }
    await canvas.tokens.placeables.find(t => t.name === "Fighter").actor.update({ "system.traits.dr.value": ["fire"] });
    // The Rogue has +10 max HP (tempmax): Undo must restore them to 50, above their base max.
    await canvas.tokens.placeables.find(t => t.name === "Rogue").actor.update({
      "system.attributes.hp.tempmax": 10, "system.attributes.hp.value": 50 });
  });
  const hpNow = () => page.evaluate(() => Object.fromEntries(canvas.tokens.placeables.map(t => [t.document.uuid, t.actor.system.attributes.hp.value])));
  const rollFor = dc => page.evaluate(async ({ dc, names }) => {
    const tokens = canvas.tokens.placeables.filter(t => names.includes(t.name));
    const { message, results } = await game.modules.get("mass-roller").api.roll({ type: "save", ability: "dex", dc, rollMode: "public" }, tokens);
    return { id: message.id, res: results.map(r => ({ tokenUuid: r.target.token.uuid, success: r.success })) };
  }, { dc, names: ["Fighter", "Rogue", "Goblin 1"] });
  const fighterUuid = await page.evaluate(() => canvas.tokens.placeables.find(t => t.name === "Fighter").document.uuid);
  const expectLoss = (r, amount, share) => {
    let v = Math.trunc(amount * (r.success ? share : 1));
    if ( r.tokenUuid === fighterUuid ) v = Math.trunc(v / 2);
    return v;
  };

  // Through the card UI: all fail, 10 fire.
  const fail = await rollFor(30);
  check("DC 30: every save fails", fail.res.every(r => r.success === false), JSON.stringify(fail.res));
  const failSel = `#chat .chat-message[data-message-id="${fail.id}"]`;
  await page.evaluate(async () => { await ui.chat.scrollBottom?.(); });
  await page.waitForTimeout(500);
  const box = `${failSel} .mass-roller-damage`;
  check("GM sees the damage box on the summary", await page.locator(box).isVisible().catch(() => false));
  const hp0 = await hpNow();
  await page.locator(`${box} [name=formula]`).fill("10");
  await page.locator(`${box} [name=type]`).selectOption("fire");
  await page.locator(`${box} [name=onSave]`).selectOption("half");
  const nBefore = await page.evaluate(() => game.messages.size);
  await page.locator(`${box} [data-mass-roller-damage=apply]`).click();
  await page.waitForFunction(id => (game.messages.get(id).getFlag("mass-roller", "damage") ?? []).length === 1, fail.id, { timeout: 15000 });
  const hp1 = await hpNow();
  const dmgTotal = await page.evaluate(({ id, n }) => game.messages.contents.slice(n)
    .find(m => m.getFlag("mass-roller", "damageFor") === id)?.rolls[0]?.total, { id: fail.id, n: nBefore });
  check("damage roll posted", dmgTotal === 10, JSON.stringify(dmgTotal));
  const lossesFail = fail.res.map(r => ({ lost: hp0[r.tokenUuid] - hp1[r.tokenUuid], want: expectLoss(r, 10, 0.5) }));
  check("failed saves take full damage (resistance halves the Fighter's)", lossesFail.every(l => l.lost === l.want), JSON.stringify(lossesFail));
  check("Goblin 2 (not in the roll) untouched", await page.evaluate(({ b, a }) => {
    const t = canvas.tokens.placeables.find(t => t.name === "Goblin 2");
    return a[t.document.uuid] === b[t.document.uuid];
  }, { b: hp0, a: hp1 }));
  await page.waitForTimeout(500);
  await page.locator(failSel).screenshot({ path: join(SHOTS, "4-damage-applied.png") }).catch(() => {});
  await page.locator(`${failSel} [data-mass-roller-undo]`).click();
  await page.waitForFunction(id => game.messages.get(id).getFlag("mass-roller", "damage")[0].undone === true, fail.id, { timeout: 10000 });
  const hp2 = await hpNow();
  check("Undo restores HP", Object.keys(hp0).every(k => hp0[k] === hp2[k]), JSON.stringify({ hp0, hp2 }));

  // Through the API: all pass, half and none.
  const pass = await rollFor(1);
  check("DC 1: every save passes", pass.res.every(r => r.success === true), JSON.stringify(pass.res));
  const half = await page.evaluate(async id => (await game.modules.get("mass-roller").api.applyDamage(
    game.messages.get(id), { formula: "10", type: "fire", onSave: "half" })).applied, pass.id);
  const lossesHalf = half.map(a => ({ lost: a.lostValue + a.lostTemp, want: expectLoss(a, 10, 0.5) }));
  check("passed saves take half (resistance on top for the Fighter)", lossesHalf.every(l => l.lost === l.want), JSON.stringify(lossesHalf));
  const none = await page.evaluate(async id => (await game.modules.get("mass-roller").api.applyDamage(
    game.messages.get(id), { formula: "6", type: "cold", onSave: "none" })).applied, pass.id);
  check("none on save: passes take 0", none.every(a => a.lostValue + a.lostTemp === 0), JSON.stringify(none));
  const failNone = await page.evaluate(async id => (await game.modules.get("mass-roller").api.applyDamage(
    game.messages.get(id), { formula: "6", type: "cold", onSave: "none" })).applied, fail.id);
  check("none on save: fails still take full", failNone.every(a => a.lostValue + a.lostTemp === 6), JSON.stringify(failNone));
  check("players never get the damage box in content", !save.html.includes("mass-roller-damage"));

  phase = "B";
  // B. "Select failed" selects exactly the failures: DC 30 so every save fails.
  const hardId = await page.evaluate(async () => {
    canvas.tokens.releaseAll();
    const tokens = canvas.tokens.placeables.filter(t => t.name !== "Goblin 2");
    const { message } = await game.modules.get("mass-roller").api.roll(
      { type: "save", ability: "str", dc: 30, rollMode: "public" }, tokens);
    return message.id;
  });
  const hardSel = `#chat .chat-message[data-message-id="${hardId}"]`;
  await page.evaluate(async () => { await ui.chat.scrollBottom?.(); });
  await page.waitForTimeout(500);
  const hard = await page.evaluate(id => game.messages.get(id).getFlag("mass-roller", "results"), hardId);
  await page.locator(`${hardSel} [data-mass-roller-select=fail]`).click({ timeout: 5000 });
  await page.waitForTimeout(300);
  const selected = await page.evaluate(() => canvas.tokens.controlled.map(t => t.document.uuid).sort());
  const failedUuids = hard.filter(r => r.success === false).map(r => r.tokenUuid).sort();
  check("Select failed selects the failures", (failedUuids.length === 3)
    && (JSON.stringify(selected) === JSON.stringify(failedUuids)), `${selected.length} of ${failedUuids.length} selected`);
  await page.locator(`${hardSel} [data-mass-roller-select=pass]`).click({ timeout: 5000 });
  await page.waitForTimeout(300);
  check("Select passed with no passes clears the selection",
    await page.evaluate(() => canvas.tokens.controlled.length === 0));
  await page.locator(`${hardSel} .result[data-token-uuid]`).first().click({ timeout: 5000 });
  await page.waitForTimeout(500);
  const rowPick = await page.evaluate(() => canvas.tokens.controlled.map(t => t.document.uuid));
  check("clicking a row selects that token", rowPick.length === 1 && rowPick[0] === hard[0].tokenUuid, JSON.stringify(rowPick));

  phase = "C";
  // C. Skill with advantage and no DC, via the API, with individual cards.
  const skill = await page.evaluate(async () => {
    const tokens = canvas.tokens.placeables;
    const n = game.messages.size;
    const { results, summary } = await game.modules.get("mass-roller").api.roll(
      { type: "skill", skill: "ste", advantage: "advantage", individualCards: true, rollMode: "gm" }, tokens);
    const msgs = game.messages.contents.slice(n);
    return {
      count: results.length, summary,
      advModes: results.map(r => r.roll?.options.advantageMode),
      dice: results.map(r => r.roll?.dice[0]?.number),
      cards: msgs.length, summaryWhisper: msgs.at(-1).whisper.length > 0
    };
  });
  check("API roll: four tokens (unlinked goblins separate)", skill.count === 4, JSON.stringify(skill));
  check("advantage applied (2d20)", skill.advModes.every(m => m === 1) && skill.dice.every(d => d === 2),
    JSON.stringify(skill.dice));
  check("no DC: no pass/fail", skill.summary.passed === 0 && skill.summary.failed === 0);
  check("individual cards + summary", skill.cards === 5, `got ${skill.cards}`);
  check("GM roll mode whispers the summary", skill.summaryWhisper);

  phase = "D";
  // D. Concentration defaults to DC 10; a situational bonus is added.
  const conc = await page.evaluate(async () => {
    const { results } = await game.modules.get("mass-roller").api.roll(
      { type: "concentration", bonus: "2", rollMode: "public" }, canvas.tokens.placeables.slice(0, 2));
    return results.map(r => ({ target: r.roll?.options.target, formula: r.roll?.formula, success: r.success,
      total: r.roll?.total, error: r.error }));
  });
  check("concentration: DC 10 and bonus", conc.every(r => r.target === 10 && /\+ 2\b/.test(r.formula)
    && r.success === (r.total >= 10)), JSON.stringify(conc));

  phase = "E";
  // E. Tool check and ability check, through the dialog with the remembered options.
  // Tool names come from dnd5e's compendium indexes, which load in the background after login.
  await page.waitForFunction(() => dnd5e.documents.Trait.keyLabel("thief", { trait: "tool" }) !== "thief",
    null, { timeout: 60000 }).catch(() => console.log("tool names did not load within 60 s"));
  await page.evaluate(() => { canvas.tokens.releaseAll(); canvas.tokens.placeables[0].control(); });
  await page.keyboard.press("Shift+R");
  await page.waitForSelector("#mass-roller-dialog", { state: "visible", timeout: 5000 });
  const remembered = await page.$eval("#mass-roller-dialog [name=dc]", el => el.value);
  check("dialog remembers the last DC", remembered === "13", remembered);
  await page.selectOption("#mass-roller-dialog [name=type]", "tool");
  const toolVisible = await page.$eval("#mass-roller-dialog [name=tool]", el => !el.closest(".form-group").hidden);
  check("tool field shown for tool checks", toolVisible);
  await page.selectOption("#mass-roller-dialog [name=tool]", "thief");
  const n2 = await page.evaluate(() => game.messages.size);
  await page.click("#mass-roller-dialog button[type=submit]");
  await page.waitForFunction(n => game.messages.contents.slice(n).some(m => m.getFlag("mass-roller", "summary")),
    n2, { timeout: 20000 });
  const tool = await page.evaluate(n => game.messages.contents.slice(n).find(m => m.getFlag("mass-roller", "summary")).content, n2);
  check("tool check summary titled with the tool", /Thieves/.test(tool), /<h3>([^<]*)/.exec(tool)?.[1]);

  phase = "F";
  // F. Bad bonus keeps the dialog open.
  await page.keyboard.press("Shift+R");
  await page.waitForSelector("#mass-roller-dialog", { state: "visible", timeout: 5000 });
  await page.fill("#mass-roller-dialog [name=bonus]", "1d4+(");
  await page.click("#mass-roller-dialog button[type=submit]");
  await page.waitForTimeout(500);
  check("invalid bonus keeps the dialog open", await page.isVisible("#mass-roller-dialog"));
  await page.fill("#mass-roller-dialog [name=bonus]", "");
  await page.evaluate(() => foundry.applications.instances.get("mass-roller-dialog")?.close());

  // G. A roll mode changed in dnd5e's per-actor dialog makes the summary at least as private.
  phase = "G";
  const gPromise = page.evaluate(async () => {
    const { message } = await game.modules.get("mass-roller").api.roll(
      { type: "skill", skill: "prc", prompt: true, rollMode: "public" }, canvas.tokens.placeables.slice(0, 1));
    return { blind: message.blind, whisper: message.whisper.length };
  });
  await page.waitForSelector(".roll-configuration [name=rollMode]", { state: "visible", timeout: 10000 });
  await page.selectOption(".roll-configuration [name=rollMode]", blindName);
  await page.locator(".roll-configuration button", { hasText: /normal/i }).first().click();
  const g = await gPromise;
  check("blind roll chosen in the actor's dialog makes the summary blind", g.blind === true, JSON.stringify(g));

  // I. The d20 button in the token controls, with a selection remembered under Foundry v13's roll mode names.
  phase = "I";
  await page.evaluate(async () => {
    await game.settings.set("mass-roller", "lastOptions", { type: "save", ability: "wis", rollMode: "gmroll" });
    canvas.tokens.activate();
    canvas.tokens.releaseAll();
    canvas.tokens.placeables[0].control();
  });
  await page.waitForTimeout(500);
  await page.click('#scene-controls [data-tool="massRoller"]', { timeout: 5000 }).catch(e => console.log("controls:", e.message));
  const viaControls = await page.waitForSelector("#mass-roller-dialog", { state: "visible", timeout: 5000 }).catch(() => null);
  check("the token controls button opens the dialog", !!viaControls);
  if ( viaControls ) {
    const modes = await page.$eval("#mass-roller-dialog [name=rollMode]", el => ({
      value: el.value, options: [...el.options].map(o => [o.value, o.textContent.trim()]) }));
    check("a roll mode saved on v13 is still picked", modes.value === "gm", JSON.stringify(modes));
    check("four roll modes, each with a readable label", modes.options.length === 4
      && modes.options.every(([v, l]) => l && (l !== v) && !/^[A-Z]+\./.test(l)), JSON.stringify(modes.options));
  }
  await page.evaluate(() => foundry.applications.instances.get("mass-roller-dialog")?.close());

  // J. What a player can see of each summary, on a second client.
  phase = "J";
  await page.evaluate(async () => {
    const user = await User.create({ name: "MR Player", role: CONST.USER_ROLES.PLAYER });
    await game.actors.getName("MR Rogue").update({ [`ownership.${user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
  });
  const playerCtx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const player = await playerCtx.newPage();
  player.on("pageerror", e => pageError("player", e));
  await login(player, "MR Player");
  const seenBy = async (p, id) => {
    await p.waitForFunction(id => !!game.messages.get(id), id, { timeout: 10000 });
    await p.waitForTimeout(500);
    return p.evaluate(id => {
      const m = game.messages.get(id);
      const el = document.querySelector(`#chat [data-message-id="${id}"]`);
      return { visible: m.visible, content: m.isContentVisible,
        rows: el?.querySelectorAll(".mass-roller-summary .result").length ?? 0,
        damage: !!el?.querySelector(".mass-roller-damage") };
    }, id);
  };
  const rollAs = (p, rollMode, name) => p.evaluate(async ({ rollMode, name }) => {
    const tokens = canvas.scene.tokens.filter(t => !name || (t.name === name));
    const { message } = await game.modules.get("mass-roller").api.roll({ type: "save", ability: "dex", dc: 12, rollMode }, tokens);
    return message.id;
  }, { rollMode, name });
  const pub = await seenBy(player, await rollAs(page, "public"));
  check("player sees a public summary, without the damage box", pub.visible && (pub.rows === 4) && !pub.damage, JSON.stringify(pub));
  for ( const mode of ["gm", "blind", "self", "gmroll", "blindroll", "selfroll"] ) {
    const got = await seenBy(player, await rollAs(page, mode));
    // Foundry may still list a private roll for everyone as "rolled privately", with ??? for the result, so
    // the test is whether the player can read it.
    check(`player can't read a GM's "${mode}" summary`, !got.content && (got.rows === 0) && !got.damage, JSON.stringify(got));
  }
  // The chat sidebar's mode is used when the roll doesn't name one.
  const key = v13 ? "rollMode" : "messageMode";
  const was = await page.evaluate(async ({ key, blindName }) => {
    const was = game.settings.get("core", key);
    await game.settings.set("core", key, blindName);
    return was;
  }, { key, blindName });
  const byDefault = await rollAs(page, undefined);
  await page.evaluate(({ key, was }) => game.settings.set("core", key, was), { key, was });
  check("no roll mode given: the chat sidebar's mode is used",
    await page.evaluate(id => game.messages.get(id).blind, byDefault));
  // A player's own rolls.
  const ownGm = await rollAs(player, "gm", "Rogue");
  const ownGmSeen = { player: await seenBy(player, ownGm), gm: await seenBy(page, ownGm) };
  check("a player's private roll is readable by them and the GM", ownGmSeen.player.rows === 1 && ownGmSeen.gm.rows === 1,
    JSON.stringify(ownGmSeen));
  const ownBlind = await rollAs(player, "blind", "Rogue");
  const ownBlindSeen = { player: await seenBy(player, ownBlind), gm: await seenBy(page, ownBlind) };
  check("a player's blind roll hides the result from them, not from the GM", !ownBlindSeen.player.content
    && (ownBlindSeen.player.rows === 0) && (ownBlindSeen.gm.rows === 1), JSON.stringify(ownBlindSeen));
  await player.screenshot({ path: join(SHOTS, "5-player-view.png") });
  await player.evaluate(() => game.logOut()).catch(() => {});
  await playerCtx.close();

  if ( dnd5eNoise ) console.log(`ignored ${dnd5eNoise} dnd5e spell list errors (compendiums not loaded)`);
  check("no page errors", errors.length === 0, errors.join("\n"));
  check("no deprecation warnings from the module", deprecated.length === 0, deprecated.join("\n"));

  // Clean up the fixture.
  await page.evaluate(async () => {
    for ( const s of game.scenes.filter(s => s.name === "Mass Roller Test") ) await s.delete();
    for ( const a of game.actors.filter(a => a.name.startsWith("MR ")) ) await a.delete();
    for ( const u of game.users.filter(u => u.name === "MR Player") ) await u.delete();
    await game.settings.set("mass-roller", "lastOptions", {});
  });
  await page.evaluate(() => game.logOut()).catch(() => {});
} catch (e) {
  console.error(e);
  check("run completed", false, e.message);
} finally {
  await browser?.close();
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${SHOTS}`);
process.exitCode = failed.length ? 1 : 0;
cleanUp();
