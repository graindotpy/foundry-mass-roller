# Mass Roller

A Foundry VTT module for the **dnd5e** system: select several tokens, right-click, and roll the same saving
throw, ability check, skill or tool check for all of them at once. Set a DC and you get one chat card with
every result and a pass/fail count.

- Foundry VTT v13, dnd5e 5.x (tested on 13.351 with dnd5e 5.3.3)

## Use

1. Select the tokens (drag a box, or shift-click).
2. Right-click one of them and click the **d20** button on the token HUD (it shows how many are selected).
   You can also press **Shift+R** (rebindable under Configure Controls) or use the d20 button in the token
   controls on the left.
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
`api.roll` returns `{ results, summary, message }`.

## Install

Copy (or link) this folder into your Foundry data folder as `Data/modules/mass-roller`, restart Foundry, and
enable **Mass Roller** in the world's module settings.

## Develop

- `npm test`: unit tests (Node 20+).
- `npm run live`: live test on a private Foundry instance using FoundryKeeper's `fk-live` tool
  (`~/Documents/FoundryKeeper/live-test`). See the header of `tests/live/run-live.mjs`.
