# Making Masq flows in claude.ai

[Hinglish](README.hinglish.md)

Claude on claude.ai can write Masq flows as JSON, which you then bring into Masq. It costs nothing beyond your claude.ai plan, with no API key needed. The catch is that it can't see your profiles' browsers or test anything, so treat what it writes as a first draft. (Masq's own AI chat, Flows → **New Flow with AI**, can look at the page and test as it builds, but it uses your API key.)

## What is in this folder

| File | What it is for |
|---|---|
| [PROJECT_INSTRUCTIONS.md](PROJECT_INSTRUCTIONS.md) | How Claude should work. Paste it into the claude.ai project's instructions. |
| [MASQ_FLOW_REFERENCE.md](MASQ_FLOW_REFERENCE.md) | Every action (112), every field with its choices and default, the flow format, tips, and 3 example flows. Upload it to the project. It's also the reference for you. |
| [examples/](examples/) | The 3 example flows as files you can import into Masq as they are. All 3 were run in Masq and worked. |

## Set it up once (5 minutes)

1. Open claude.ai, then **Projects → Create project**. Call it *Masq flows*.
2. **Set project instructions**: paste the whole of `PROJECT_INSTRUCTIONS.md`.
3. **Add files** (project knowledge): upload `MASQ_FLOW_REFERENCE.md`.
4. Start every flow chat inside this project. Turn on **web search** in the chat's tools so Claude can open the site and read its real buttons and fields.

## Making a flow

1. In a chat in the project, say what you want, the same way you'd tell a person.
2. Claude answers with one JSON block.
3. Bring it into Masq:
   - **A whole flow** (starts with `{"masq": "flows"`): save it as `something.masqflow.json` (or download the file Claude made), then go to **Flows → Import…**.
   - **Only some steps** (starts with `[`): copy it, open your flow in Masq, click the step they should go after, and press **⌘V**.
4. Open the flow. Fill in the variables Claude said to fill in. For each step that finds an element, press **Test** with a profile open. Then press **Run**: Masq checks the flow first and lists any problem.
5. If a step is wrong, fix it by hand, or open the flow, press **AI** at the top and ask Masq's AI to fix it (this uses your API key).

### Check it before importing (optional)

This tells you whether Masq will read every step, including the mistakes Masq would drop without a word: a made-up action, a misspelled field, a choice that doesn't exist, an empty required field.

```sh
node --experimental-strip-types scripts/claude-ai/check.ts ~/Downloads/my-flow.masqflow.json
node --experimental-strip-types scripts/claude-ai/check.ts      # checks what you copied
```

`✗` lines are mistakes to fix. Paste them back to Claude and it will correct them. `!` lines are notes (a value to fill in, a picture to take).

## Demo prompts to test claude.ai

They all use public practice sites made for automation testing, so they're safe to run. Each one has a known right answer, and I made a flow for each in Masq and checked that it gets that answer. Paste a prompt into a new chat in the project, import what Claude gives you, run it on any profile, and compare the result.

**1. Start here: wait for something to load** (easy)

> Make a Masq flow: open https://the-internet.herokuapp.com/dynamic_loading/2, press the Start button, wait until the loading finishes and the text appears, and give me that text as an output.

Right answer: the output is `Hello World!`. Tests a click, waiting for an element (not a fixed time), reading text and outputs.

**2. Steps to paste** (easy)

> Give me steps to paste into a flow I already have: accept the cookie banner if there is one, scroll slowly to the bottom of the page, wait 2 to 4 seconds like a person, then take a screenshot of the page.

Right answer: a JSON list (starting with `[`) of `consent`, `scroll` (`"mode": "bottom"`), `wait` (`"seconds": "2-4"`) and `screenshot` steps that the checker passes. Paste it with ⌘V.

**3. Dropdowns and checkboxes** (medium)

> Make a Masq flow: on https://the-internet.herokuapp.com/dropdown choose "Option 2". Then go to https://the-internet.herokuapp.com/checkboxes and make sure both checkboxes are ticked. Don't untick one that is already ticked. Give me the dropdown's value and how many boxes are ticked as outputs.

Right answer: the dropdown value is `2` and `2` boxes are ticked. The second box starts ticked, so a flow that just clicks both boxes ends with 1 ticked. Tests `select`, an `if` with the `checked` operator, `read_value` and `count`.

**4. Text that shows on hover** (harder)

> Make a Masq flow: on https://the-internet.herokuapp.com/hovers there are three user pictures. Hover over each one and collect the name that appears under it. Give me the names as a list output.

Right answer: `["name: user1", "name: user2", "name: user3"]`. The names are hidden until hovered, so reading them without hovering gives empty text. Tests a loop over elements, hover, and a list that grows.

**5. Sign in, then go through every page** (hardest)

> Make a Masq flow: sign in at https://quotes.toscrape.com/login with username "demo" and password "demo123" (the site accepts any), check the sign-in worked, then open the quotes tagged "love" and collect every quote's text and author from every page. Give me the list as an output, and fail with a clear message if none are found.

Right answer: 14 quotes over 2 pages, the first by André Gide. It must put the password in a `secret` variable (not in a step), and check the sign-in by waiting for the **Logout** link. There's a trap: on this page the **Password** label actually points at the username field, so a target that only uses the label `Password` types the password into the wrong box. A good answer reads the HTML (or asks you for it) and targets `#password`.

### What a good answer looks like

- Only action types and fields from the reference: the checker shows no `✗`.
- It waits for elements or text, not long fixed waits.
- Targets with a fallback, such as `{"by": [{"label": "Username"}, {"css": "#username"}], "name": "Username field"}`.
- The result is in `outputs`, and it fails clearly when nothing is found.
- It tells you which targets were guesses and what to fill in.

## When Masq changes

The reference is made from Masq's own action list. After actions are added or changed, make it again and upload the new file to the project in place of the old one:

```sh
node --experimental-strip-types scripts/claude-ai/make-reference.ts
```

It checks the example flows first and stops if one no longer passes.
