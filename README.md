# Mass Roller

A Foundry VTT module for the **dnd5e** system: select several tokens, right-click, and roll the same saving
throw, ability check, skill or tool check for all of them at once. Set a DC and you get one chat card with
every result and a pass/fail count.

- Foundry VTT v13 with dnd5e 5.x, or Foundry VTT v14 with dnd5e 6.x (one release covers both)

## Use

1. Select the tokens (drag a box, or shift-click).
2. Right-click one of them and click the **d20** button on the token HUD (it shows how many are selected and
   only appears when two or more are; it updates if you change the selection while the HUD is open).
   You can also press **Shift+R** (rebindable under Configure Controls) or use the d20 button in the token
   controls on the left; both also work for a single token.
3. Pick the roll:
   - **Saving throw** or **Ability check**: pick the ability.
   - **Skill check** or **Tool check**: pick the skill or tool, and optionally a different ability.
   - **Concentration save**: uses each actor's concentration bonuses; the DC defaults to 10.
4. Optionally set a **DC**, advantage or disadvantage for everyone, a situational bonus (e.g. `1d4`), and the
   roll mode (public, private GM, blind, self).
5. Click **Roll**.

The chat card lists each token with its total and **Pass** or **Fail**, the counts at the top, and two
buttons, **Select passed** and **Select failed**, which select those tokens on the canvas (handy for applying
damage to everyone who failed). Click a row to pan to that token.

### Damage

GMs also get a damage box on the summary card. Type a formula (`8d6`, or a number someone else rolled), pick
the damage type and what a successful save does (half, none or full), and click **Roll & apply**. The damage is
rolled once, posted to chat with the same visibility as the summary, and applied to every token on the card:
full on a failed save, the chosen share on a success. Resistances, immunities, vulnerabilities and temp HP all
count (it uses dnd5e's own damage application). Without a DC everyone takes full damage. Each application is
listed on the card with what everyone lost and an **Undo** button that gives that HP back.

Advantage set to *Normal* leaves each actor's own advantage or disadvantage (from effects or flags) alone.
Choosing *Advantage* combines with them the way dnd5e does, so advantage plus disadvantage is a normal roll.

**Show roll dialog for each** opens dnd5e's usual roll dialog for every actor in turn. **Also post each roll
card** posts each actor's normal dnd5e roll card as well as the summary. The dialog remembers your last
choices.

Tokens without an actor, actors you don't own, and group actors are skipped. Several tokens of one linked
actor roll once; unlinked tokens (e.g. three goblins) each roll.

## Macros

```js
const api = game.modules.get("mass-roller").api;
api.open();                                                   // the dialog, for the selected tokens
api.roll({ type: "save", ability: "wis", dc: 15 });           // no dialog, selected tokens
api.roll({ type: "skill", skill: "prc", advantage: "advantage" }, canvas.tokens.placeables);
```

Options: `type` (`save`, `check`, `skill`, `tool`, `concentration`), `ability`, `skill`, `tool`, `dc`,
`advantage` (`normal`, `advantage`, `disadvantage`), `bonus`, `rollMode`, `prompt`, `individualCards`.
`rollMode` is `public`, `gm`, `blind` or `self`; Foundry v13's names (`publicroll`, `gmroll`, …) work on both
versions too, so older macros keep working. Without it, the mode picked in the chat sidebar is used.
`api.roll` returns `{ results, summary, message }`.

```js
api.applyDamage(message, { formula: "8d6", type: "fire", onSave: "half" }); // onSave: half | none | full
```

## Install

In Foundry's Add-on Modules, click **Install Module** and paste this manifest URL:
`https://github.com/graindotpy/foundry-mass-roller/releases/latest/download/module.json`, then enable
**Mass Roller** in the world's module settings.

For development you can instead copy (or link) this folder into your Foundry data folder as
`Data/modules/mass-roller`.

## Develop

- `npm test`: unit tests (Node 20+).
- `npm run live`: live test on a private Foundry instance using FoundryKeeper's `fk-live` tool
  (`~/Documents/FoundryKeeper/live-test`, or the setup `FK_LIVE_HOME` points at). Run it on both Foundry versions
  before a release: `main` publishes one release for v13 and v14 alike. See the header of `tests/live/run-live.mjs`.

### Foundry v13 and v14

`scripts/modes.mjs` holds the only difference between the versions: v14 renamed the roll modes and moved their setting
and labels. The module uses the v14 names everywhere and converts when it calls Foundry or dnd5e.

## Releases

Every merge to `main` publishes a GitHub release automatically (`.github/workflows/release.yml`): it runs the tests, sets the version to `MAJOR.MINOR` from `module.json` plus the workflow's run number (`0.1.12`, `0.1.13`, …), zips the module and attaches `module.json` and the zip. Foundry's manifest URL always points at the latest release, so **Check for Updates** in Foundry's Add-on Modules picks up each merge. To start a new minor or major version, change `version` in `module.json` (only `MAJOR.MINOR` is used). You can also run the workflow by hand from the Actions tab.

Installing from the manifest URL needs the repository to be public: Foundry downloads it without signing in to GitHub.
