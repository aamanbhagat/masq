# Masq flow reference

Everything needed to write a Masq flow as JSON: the flow format, all 113 actions with every field, and checked examples. Made from Masq 0.4.38's own action list on 2026-12-18.

## Contents

1. [What to hand back](#1-what-to-hand-back)
2. [Flow format, targets, conditions, expressions](#2-flow-format-targets-conditions-expressions)
3. [Field kinds](#3-field-kinds)
4. [All actions](#4-all-actions)
5. [Condition operators](#5-condition-operators)
6. [Examples](#6-examples)

Actions by group:

- **Browser**: `goto`, `back`, `forward`, `reload`, `new_tab`, `switch_tab`, `close_tab`, `close_browser`, `dialog`, `download_dir`
- **Profile and proxy**: `new_seed`, `set_proxy`, `mobilerun_proxy`
- **Mouse**: `click`, `dblclick`, `rclick`, `hold`, `dblhold`, `image`, `hover`, `drag`, `scroll`
- **Like a person**: `browse`, `social`, `mouse_move`, `consent`, `captcha`, `bot_checks`
- **Keyboard**: `type`, `press`, `clear`, `select`, `check`, `upload`
- **Wait**: `wait`, `wait_element`, `wait_picture`, `wait_text`, `wait_url`, `wait_load`, `wait_cond`, `wait_download`, `wait_tab`, `wait_response`
- **Read from page**: `read_text`, `read_attr`, `read_value`, `read_list`, `read_table`, `count`, `page_info`, `screenshot`, `scrape`
- **AI**: `ai`
- **Accounts**: `signup`, `signup_sites`, `login`, `email_code`, `totp_code`, `account_check`, `tutorials`
- **Phone**: `phone_tap`, `phone_swipe`, `phone_type`, `phone_button`, `phone_app`, `phone_link`, `phone_wait`, `phone_read`, `phone_clipboard`, `phone_screenshot`, `phone_ai`
- **Variables and data**: `set`, `change`, `random_number`, `random_text`, `list_create`, `list_add`, `list_remove`, `store`, `recall`
- **Files**: `file_read`, `file_write`, `file_exists`
- **Web requests**: `http`
- **Site data**: `cookies_get`, `cookie_set`, `cookies_delete`, `storage_get`, `storage_set`
- **Conditions and loops**: `if`, `if_picture`, `if_phone`, `switch`, `loop`, `break`, `continue`, `sometimes`, `one_of`, `group`, `define`, `run_block`, `stop`
- **Errors and retries**: `retry`, `try`, `fail`
- **Custom and debug**: `call`, `return`, `js`, `pause`, `log`, `comment`, `breakpoint`

## 1. What to hand back

**A whole flow (or several) as a file**, imported in Masq with Flows → **Import…**. Save it as `name.masqflow.json`:

```json
{
  "masq": "flows",
  "version": 1,
  "flows": [
    {
      "name": "My flow",
      "description": "What it does, in a sentence.",
      "vars": [{ "name": "search", "type": "text", "default": "shoes" }],
      "inputs": [],
      "outputs": [],
      "settings": { "pace": "normal", "on_error": "stop" },
      "steps": [
        { "type": "goto", "p": { "url": "https://example.com" } }
      ]
    }
  ]
}
```

**Only some steps**, pasted into a flow that is open in Masq: select the step they go after and press ⌘V (Ctrl+V on Windows and Linux). This is a plain list of steps, without the file around it:

```json
[
  {
    "type": "consent",
    "p": {
      "wait": "3"
    }
  },
  {
    "type": "scroll",
    "p": {
      "mode": "bottom"
    }
  },
  {
    "type": "wait",
    "p": {
      "seconds": "2-4"
    }
  },
  {
    "type": "page_info",
    "p": {
      "what": "title",
      "into": "page_title"
    }
  },
  {
    "type": "log",
    "p": {
      "message": "Title: {{ page_title }}"
    }
  }
]
```

Rules for both:

- Strict JSON: double quotes, no comments, no trailing commas. Numbers may be written as numbers or as text; switches are `true`/`false`.
- Leave out every `id` (flow and step): Masq gives new ones on import. A Run flow (`call`) step that runs another flow in the same file uses that flow's `id`, so give those flows an `id` such as `"login"` and use it in `p.flow`.
- Use only the action types and field keys listed below. A field key Masq doesn't know is dropped without a word, so a typo silently loses a setting.
- Put each step's settings inside `p`. Blocks (if, loop, try…) hold their steps in `branches`.
- Passwords go in a variable of type `secret` (or the profile's saved logins: `{{ logins["site.com"].password }}`), never written into a step. An exported file leaves secret values out.
- Pictures (the `image` kind) can't be written by hand: they are taken inside Masq.

## 2. Flow format, targets, conditions, expressions

This is the same description Masq's built-in AI flow maker works from.

### Flow format

A flow: {"id", "name", "description"?, "vars": [{"name", "type": "text"|"number"|"bool"|"list"|"object"|"secret", "default"?, "per_profile"?}], "inputs": [var names a caller passes in], "outputs": [var names it hands back], "settings": {"pace": "careful"|"normal"|"quick"|"distracted", "step_timeout"?: seconds, "on_error": "stop"|"continue", "keep_open"?: bool, "look_first"?: bool (false: no pause to look at a page that has just loaded), "bot_checks"?: "pause"|"solve"|"solve_go"|"ignore", "ai"?: "local"|"online" (which AI its Ask AI and Accounts steps use; leave it out for Settings → AI's)}, "steps": [...]}.

A step: {"id", "type", "p": {its values}, "branches"?: [...], "note"?, "disabled"?, "timeout"?: seconds, "on_error"?: {"mode": "stop"|"continue"|"retry", "attempts"?, "delay"?, "backoff"?: "fixed"|"grow"|"random"}}. Ids are short and stay the same across edits; leave "id" out on new steps and Masq gives one.

Blocks hold steps in branches: {"k": branch name, "steps": [...]} plus "cond" for if/elif and "match" for switch cases. if: then (cond), elif (cond, any number), else. switch: case (match, any number), default. loop (mode times/each/elements/while/until/time): body. try: try, catch, finally. retry, group, sometimes, define: body. one_of: option (any number).

A target (how a step finds an element): {"by": [ways, tried in order], "name": "Sign in button", "frame"?}. A way is one of {"label": "Email", "exact": true}, {"role": "button", "name": "Sign in", "exact"?}, {"placeholder": "Search"}, {"testid": "submit"}, {"text": "Accept all", "exact"?}, {"css": "form button.primary"}, {"xpath": "..."}. Plain text is read as CSS.

A condition: {"rows": [...], "any"?: true (any row instead of all)}. A row compares values {"left": "{{ count }}", "op": "gt", "right": "3"}, asks about an element {"op": "visible", "target": {...}}, about the page {"op": "url_contains", "right": "/checkout"}, or is an expression {"op": "expr", "left": "count > 3 and not done"}. A row can itself be {"rows": [...], "any"?} to group.

### Expressions

Anything inside {{ }} is worked out when the step runs, in almost every field. {{ price }} a variable, {{ item.sku }} a key, {{ rows[0] }} / {{ rows[-1] }} list items, {{ text[0:10] }} a slice. + - * / // %, == != < <= > >=, and, or, not, in, "a" if ok else "b". Lists [1, 2] and objects {"a": 1}. A field that is exactly one {{ }} keeps the value's type. Variable fields (where a step puts a value, "into", "name", "as") take a bare name, not {{ }}.

Built-in values: profile.name, profile.id, profile.tags, profile.notes; run.id, run.started, run.index, run.of; loop.index, loop.round, loop.first, loop.last; attempt (inside retry); error.message, error.type, error.step (inside a try's catch, under the name chosen in its "as"); globals.<name>; logins["site.com"].username, .password, .code (shown as ••• in logs).

Functions: len lower upper title trim replace split lines join contains starts_with ends_with slice pad_left pad_right format("{} of {}", a, b); regex_test(p, x) regex_extract(p, x) regex_extract_all regex_replace(p, x, r); number int float round(x, n) abs floor ceil min max sum; first last sort(list, key, reverse) reverse unique range index_of count keys values get(o, key, default) has; is_empty default(x, d) type_of text bool json_parse json_text; now() now("%H:%M") today timestamp format_date(d, fmt) parse_date(x, fmt) add_time(d, days, hours, minutes, seconds) days_between; random_int random_float random_choice shuffle uuid; url_encode url_decode url_part(url, "host").

## 3. Field kinds

The **Kind** column in the action tables means:

| Kind | Write it as |
|---|---|
| `text` | Text. May use `{{ }}`: `"Hello {{ name }}"`. |
| `number` | A number, or text holding one, or `{{ an expression }}`. |
| `seconds` | Seconds: `"2"`, or a random range `"2-5"`. |
| `choice` | One of the values in the Choices column, as text. |
| `choices` | A list of values from the Choices column: `["scroll", "mouse"]`. |
| `bool` | `true` or `false`. |
| `var` | A variable's bare name, without `{{ }}`: `"price"`. The step saves its result there; it needn't be in `vars` first. |
| `vars` | Outputs to variables: `{"output name": "variable name"}`. |
| `map` | Names to values: `{"name": "value"}`; values may use `{{ }}`. |
| `target` | How the step finds an element: `{"by": [ways, tried in order], "name": "Sign in button"}`. See Targets in section 2. |
| `cond` | A condition: `{"rows": [...], "any"?: true}`. See section 2 and section 5. |
| `flow` | Another flow's `id` (one in the same file, or picked in Masq after importing). |
| `block` | The `name` of a `define` step (Block) in the same flow. |
| `file` | A path on the computer that runs the flow, such as `~/Downloads/report.csv`. |
| `files` | A list of paths: `["~/Pictures/a.jpg"]`. |
| `keys` | Keys to press: `"Enter"`, `"Tab"`, `"Meta+A"` (Meta is ⌘; Masq presses Ctrl for it on Windows and Linux). |
| `code` | JavaScript, for the `js` step only. |
| `columns` | For `read_table`: `[{"name": "price", "selector": ".price"}, {"name": "link", "selector": "a", "what": "attr", "attr": "href"}]`. Each selector is CSS inside each matched row; an empty selector reads the row itself. |
| `proxy` | A proxy from the person's own Proxies list. Can't be known outside Masq: leave it out and say to pick it after importing. |
| `country` | Two letters: `"US"`, `"IN"`, `"GB"`. |
| `ai` | Which AI the step uses. Leave it out (the flow's choice); `"local"` or `"online"` only when asked. |
| `image` | A picture taken inside Masq. Can't be written by hand: leave it out and say to take the picture after importing. |

## 4. All actions

113 actions in 17 groups, as Masq's step list shows them. A step is `{"type": "<type>", "p": {<field>: <value>, …}}`; fields not given take their default.

### Browser

#### `goto`: Go to

Opens an address in the current tab.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text | yes |  |  |  | Address |
| `wait` | choice |  | `load` (The page has loaded), `dom` (The page is ready to use), `none` (Don't wait) | `"load"` |  | Wait until |

#### `back`: Go back

No fields: `{"type": "back"}`.

#### `forward`: Go forward

No fields: `{"type": "forward"}`.

#### `reload`: Reload

No fields: `{"type": "reload"}`.

#### `new_tab`: New tab

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text |  |  |  |  | Address |

#### `switch_tab`: Switch tab

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `by` | choice |  | `newest` (The newest tab), `index` (Position (1 is the first)), `title` (Title contains), `url` (Address contains) | `"newest"` |  | Find the tab by |
| `value` | text | yes |  |  | `by` is `index` or `title` or `url` | Value |

#### `close_tab`: Close tab

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `which` | choice |  | `this` (This tab), `others` (All other tabs) | `"this"` |  | Close |

#### `close_browser`: Close the browser

Ends the flow here for this profile and closes its browser, even one that was open before the run or that the run was told to keep open. Steps after this one don't run.

No fields: `{"type": "close_browser"}`.

#### `dialog`: Handle dialog

Applies to dialogs from now on. Without this step dialogs are dismissed, except a page's "Leave site?", which is always accepted so the flow can go on.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `action` | choice |  | `accept` (Accept it (OK)), `dismiss` (Dismiss it (Cancel)) | `"accept"` |  | When the page shows an alert or question |
| `text` | text |  |  |  |  | Answer to type, if it asks for one |

#### `download_dir`: Set download folder

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `path` | file | yes |  |  |  | Folder |

### Profile and proxy

#### `new_seed`: New fingerprint

Gives this profile a new fingerprint seed, never the one it had, as New Seed does in the profile's settings. The browser opens again as a different device: new screen, fonts, graphics card and the rest, with a new way of moving the mouse. Its cookies and saved data stay.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `reopen` | bool |  |  | `true` |  | Open the browser again with it now. The browser closes and opens again, and the flow carries on at the next step with all its values. Turned off, the change waits for the browser's next launch. |
| `into` | var |  |  |  |  | Save the new seed into |

#### `set_proxy`: Change proxy

Puts another proxy on this profile, from Proxies or as written here, and opens the browser again through it. A random pick never takes the proxy the profile has now. A new IP on the same proxy uses its change-IP link, or the Android phone it runs on, set up under Proxies.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `use` | choice |  | `random` (A random proxy from my list), `pool` (A proxy from my list), `address` (This proxy address), `ip` (A new IP on the same proxy), `none` (No proxy) | `"random"` |  | Change to |
| `proxy` | proxy | yes |  |  | `use` is `pool` | Proxy |
| `unused` | bool |  |  | `true` | `use` is `random` | Only ones no other profile uses |
| `working` | bool |  |  | `false` | `use` is `random` | Only ones that passed their last check. Check proxies under Proxies first: an unchecked proxy doesn't count as passed. |
| `country` | text |  |  |  | `use` is `random` | Only ones in this country. Two letters, as the proxy's last check found its exit IP. |
| `address` | text | yes |  |  | `use` is `address` | Proxy address. Use {{ }} for one from a variable, a list or a file. |
| `reopen` | bool |  |  | `true` |  | Open the browser again with it now. The browser closes and opens again, and the flow carries on at the next step with all its values. Turned off, the change waits for the browser's next launch. |
| `into` | var |  |  |  |  | Save which proxy into. Its name, or its host and port: never its login. |

#### `mobilerun_proxy`: New Mobilerun proxy

Makes a new residential proxy in the country on your Mobilerun account (Settings → Licenses), adds it to Proxies, and puts it on this profile. Each one is a new IP. Mobilerun bills its traffic: 1 GB free, then by the GB.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `country` | country | yes |  |  |  | Country |
| `use` | bool |  |  | `true` |  | Use it for this profile |
| `reopen` | bool |  |  | `true` | `use` is `true` | Open the browser again with it now. The browser closes and opens again through the new proxy, and the flow carries on at the next step with all its values. |
| `wait` | seconds |  |  |  |  | Wait for Mobilerun up to. Seconds, up to 300, for Mobilerun to set the proxy up. Longer fails the step. |
| `into` | var |  |  |  |  | Save which proxy into |

### Mouse

#### `click`: Click

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `on` | choice |  | `element` (An element), `point` (A place in the window) | `"element"` |  | Click |
| `target` | target | yes |  |  | `on` is `element` | Element |
| `x` | number | yes |  |  | `on` is `point` | From the left (pixels) |
| `y` | number | yes |  |  | `on` is `point` | From the top (pixels). Counted from the top-left corner of the page area, below the address bar. |
| `modifiers` | choices |  | `Shift`, `Alt` (Option), `Meta` (Command), `Control` |  |  | Hold while clicking |
| `expects_nav` | bool |  |  |  |  | This opens a new page. Waits for the new page before the next step. |

#### `dblclick`: Double click

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `on` | choice |  | `element` (An element), `point` (A place in the window) | `"element"` |  | Double click |
| `target` | target | yes |  |  | `on` is `element` | Element |
| `x` | number | yes |  |  | `on` is `point` | From the left (pixels) |
| `y` | number | yes |  |  | `on` is `point` | From the top (pixels). Counted from the top-left corner of the page area, below the address bar. |

#### `rclick`: Right click

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `on` | choice |  | `element` (An element), `point` (A place in the window) | `"element"` |  | Right click |
| `target` | target | yes |  |  | `on` is `element` | Element |
| `x` | number | yes |  |  | `on` is `point` | From the left (pixels) |
| `y` | number | yes |  |  | `on` is `point` | From the top (pixels). Counted from the top-left corner of the page area, below the address bar. |

#### `hold`: Click and hold

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `on` | choice |  | `element` (An element), `point` (A place in the window) | `"element"` |  | Hold |
| `target` | target | yes |  |  | `on` is `element` | Element |
| `x` | number | yes |  |  | `on` is `point` | From the left (pixels) |
| `y` | number | yes |  |  | `on` is `point` | From the top (pixels). Counted from the top-left corner of the page area, below the address bar. |
| `button` | choice |  | `left` (Left), `right` (Right) | `"left"` |  | Button. A right press may open the page's menu, as it would for a person. |
| `until` | choice |  | `time` (After a set time), `change` (When the element changes) | `"time"` |  | Let go |
| `seconds` | seconds |  |  |  | `until` is `time` | Hold for. Seconds, or a range such as 2-4. |
| `watch` | target |  |  |  | `until` is `change` | Watch. Leave empty to watch the element being held. It counts as changed when its text, its look or state, its size or its place changes, or it goes away. The step's time limit ends the wait. |

#### `dblhold`: Double click and hold

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `on` | choice |  | `element` (An element), `point` (A place in the window) | `"element"` |  | Hold |
| `target` | target | yes |  |  | `on` is `element` | Element |
| `x` | number | yes |  |  | `on` is `point` | From the left (pixels) |
| `y` | number | yes |  |  | `on` is `point` | From the top (pixels). Counted from the top-left corner of the page area, below the address bar. |
| `until` | choice |  | `time` (After a set time), `change` (When the element changes) | `"time"` |  | Let go |
| `seconds` | seconds |  |  |  | `until` is `time` | Hold for. Seconds, or a range such as 2-4. |
| `watch` | target |  |  |  | `until` is `change` | Watch. Leave empty to watch the element being held. It counts as changed when its text, its look or state, its size or its place changes, or it goes away. The step's time limit ends the wait. |

#### `image`: Mouse on a picture

Any element can also keep a picture as a backup way of finding it: Add a picture under its other ways.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `image` | image | yes |  |  |  | Picture. Found by how it looks in the window, wherever the page puts it. Click the picture to choose where to press. |
| `do` | choice |  | `click` (Click), `dblclick` (Double click), `rclick` (Right click), `hover` (Hover), `move` (Move the mouse there), `hold` (Click and hold), `dblhold` (Double click and hold), `drag` (Drag) | `"click"` |  | Do |
| `dwell` | seconds |  |  |  | `do` is `hover` | Stay for. Seconds, or a range such as 1-3. |
| `button` | choice |  | `left` (Left), `right` (Right) | `"left"` | `do` is `hold` | Button. A right press may open the page's menu, as it would for a person. |
| `until` | choice |  | `time` (After a set time), `change` (When the element changes) | `"time"` | `do` is `hold` or `dblhold` | Let go |
| `seconds` | seconds |  |  |  | `until` is `time` | Hold for. Seconds, or a range such as 2-4. |
| `watch` | target |  |  |  | `until` is `change` | Watch. Leave empty to watch the element under the picture's press point. It counts as changed when its text, its look or state, its size or its place changes, or it goes away. |
| `to` | choice |  | `image` (On another picture), `offset` (A distance away) | `"image"` | `do` is `drag` | Drop it |
| `dest` | image | yes |  |  | `to` is `image` | Onto |
| `dx` | number |  |  |  | `to` is `offset` | Right by (pixels) |
| `dy` | number |  |  |  | `to` is `offset` | Down by (pixels) |
| `seek` | choice |  | `scroll` (Scroll to look for it), `view` (Only look at what's showing) | `"scroll"` |  | If it's not in view. Scrolling looks a screen at a time, down to the bottom and then up from where it started to the top, until the step's time limit. |
| `within` | target |  |  |  | `seek` is `scroll` | Scroll over. Leave empty to scroll the page. To look through a panel that has its own scroll bar, choose the panel: the mouse goes over it first. |

#### `hover`: Hover

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Element |
| `dwell` | seconds |  |  |  |  | Stay for. Seconds, or a range such as 1-3. |

#### `drag`: Drag

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Drag this |
| `to` | choice |  | `element` (On another element), `offset` (A distance away) | `"element"` |  | Drop it |
| `dest` | target | yes |  |  | `to` is `element` | Onto |
| `dx` | number |  |  |  | `to` is `offset` | Right by (pixels) |
| `dy` | number |  |  |  | `to` is `offset` | Down by (pixels) |

#### `scroll`: Scroll

To the bottom stops as soon as the bottom is reached. For a feed that loads more as you go, use the next choice.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `mode` | choice |  | `to` (Until an element is in view), `by` (By a distance), `bottom` (To the bottom), `end` (To the bottom, and on while more loads), `time` (For a set time), `top` (To the top), `until` (Until an element appears) | `"to"` |  | Scroll |
| `target` | target | yes |  |  | `mode` is `to` or `until` | Element |
| `amount` | number | yes |  |  | `mode` is `by` | Pixels (negative scrolls up) |
| `seconds` | seconds | yes |  |  | `mode` is `time` | Scroll for. Seconds. Stops sooner if the page ends first. |
| `limit` | seconds |  |  |  | `mode` is `end` | Stop after. Seconds. A feed may never end, so scrolling stops after this long even if more keeps loading. |
| `within` | target |  |  |  | `mode` is `by` or `bottom` or `end` or `time` or `top` | Over. Leave empty to scroll the page. To scroll a panel that has its own scroll bar, choose the panel: the mouse goes over it first. |

### Like a person

#### `browse`: Browse like a person

Acts as a visitor does on the page that is open: reads and scrolls, moves the pointer, hovers, selects text, clicks and right-clicks, for as long as you say.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `site` | choice |  | `any` (Any page), `article` (An article or blog), `shop` (A shop or product page), `tool` (A calculator or tool), `video` (A video page), `feed` (A feed, forum or listing) | `"any"` |  | Kind of page. Sets what it does and how: an article is read slowly, a shop's products are looked at and opened, a calculator's fields are used, a video is watched. |
| `seconds` | seconds |  |  |  |  | For. Seconds, or a range such as 45-90. |
| `do` | choices |  | `scroll` (Scroll and read), `mouse` (Move the mouse), `hover` (Hover), `select` (Select text), `click` (Click), `rclick` (Right-click), `links` (Open links), `inputs` (Use number fields), `watch` (Watch) |  |  | Only do. Leave all off to do what suits the kind of page. Whatever is chosen, it never clicks an ad, submits a form, signs in, buys or posts, and it stays on this site. |
| `press` | text |  |  |  |  | Also press. Buttons or links on this page to press once each, by what they say: one per line, or separated by commas. It scrolls to each and presses it at a natural moment, even when Click is off. Only what you name here; never an ad. |

#### `social`: Warm up a social account

Opens the site's home feed and uses it as a new member does: scrolls and reads, watches videos, opens a post now and then and comes back. It stops at a sign-in page or an identity check, and leaves bot checks to you.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `site` | choice |  | `facebook` (Facebook), `instagram` (Instagram), `x` (X (Twitter)), `tiktok` (TikTok), `youtube` (YouTube), `linkedin` (LinkedIn), `reddit` (Reddit), `pinterest` (Pinterest), `threads` (Threads), `gmail` (Gmail (reads the inbox)) | `"instagram"` |  | Site. Sign in to the account in this profile once yourself first. Masq never signs in. |
| `seconds` | seconds |  |  |  |  | For. Seconds, or a range such as 180-300. |
| `do` | choices |  | `scroll` (Scroll the feed), `watch` (Watch videos), `posts` (Open posts), `hover` (Hover), `mouse` (Move the mouse), `search` (Search) |  |  | Only do. Leave all off to do what suits the site. Whatever is chosen, it never likes, follows, comments, shares, saves, posts or sends a message. |
| `query` | text |  |  |  |  | Search for. Optional. Looked up with the site's own search, part way through. |

#### `mouse_move`: Move the mouse

The pointer wanders over the page, tied to no element: short drifts, now and then a longer move, and rests between.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `seconds` | seconds |  |  |  |  | For. Seconds, or a range such as 3-6. |

#### `consent`: Accept the cookie banner

Presses Accept on a cookie or consent banner if the page shows one. A page without one is fine: the flow carries on.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `wait` | seconds |  |  |  |  | Wait for it up to. Seconds. A banner often shows a moment after the page does. |

#### `captcha`: Solve captcha

Solves a reCAPTCHA v2 or Cloudflare Turnstile on the page, in this profile's own browser. Put it where the captcha is, usually just before the form's send button. Fails the step if it can't be solved, so a Retry or Try block can take over.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `kind` | choice |  | `auto` (Whichever shows), `recaptcha` (reCAPTCHA), `turnstile` (Cloudflare Turnstile) | `"auto"` |  | Captcha |
| `method` | choice |  | `auto` (In the browser first, then my captcha service), `local` (Only in the browser (free)), `service` (Only with my captcha service) | `"auto"` |  | Solve it. In the browser: Masq presses the box like a person and, for reCAPTCHA, answers the audio challenge with speech-to-text on this computer. The service is the one in Settings → Captcha, paid per solve. |
| `wait` | seconds |  |  |  |  | Wait for it up to. Seconds. No captcha by then is fine: the flow carries on. |
| `into` | var |  |  |  |  | Save how it went into. local, service, or none when no captcha showed. |

#### `bot_checks`: Bot checks from here

Changes the flow's setting When a bot check shows (How it runs) for the steps after this one. Use it when a flow solves captchas its own way and shouldn't stop for you.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `mode` | choice |  | `ignore` (Ignore it), `solve_go` (Try to solve it, never pause), `solve` (Try to solve it, then pause), `pause` (Pause for me) | `"ignore"` |  | When a bot check shows. Ignore it: the run never solves or pauses for a bot check by itself, so your own steps (an If on the address, a Solve captcha step with Retries) deal with it. Try to solve it, never pause: a reCAPTCHA or Turnstile is solved (in the browser, then your captcha service), and a check left showing doesn't stop the run. |

### Keyboard

#### `type`: Type text

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Field |
| `text` | text | yes |  |  |  | Text |
| `clear` | bool |  |  |  |  | Clear the field first |
| `exact` | bool |  |  |  |  | No typing mistakes. On by default for secret values. |

#### `press`: Press keys

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `keys` | keys | yes |  |  |  | Keys |
| `count` | number |  |  |  |  | Times |
| `target` | target |  |  |  |  | In this field (optional) |

#### `clear`: Clear field

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Field |

#### `select`: Select option

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Dropdown |
| `by` | choice |  | `label` (Its text), `value` (Its value), `index` (Its position (1 is the first)) | `"label"` |  | Choose by |
| `option` | text | yes |  |  |  | Option |

#### `check`: Check or uncheck

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Checkbox or radio |
| `state` | choice |  | `on` (Checked), `off` (Unchecked), `toggle` (The opposite) | `"on"` |  | Make it |

#### `upload`: Upload file

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Upload button or field |
| `files` | files | yes |  |  |  | Files |

### Wait

#### `wait`: Wait

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `seconds` | seconds | yes |  |  |  | Seconds. A range such as 2-5 waits a random time in it. |

#### `wait_element`: Wait for element

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Element |
| `state` | choice |  | `visible` (Is visible), `appear` (Exists on the page), `hidden` (Is hidden or gone), `enabled` (Can be used), `stable` (Stops moving) | `"visible"` |  | Until it |

#### `wait_picture`: Wait for picture

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `image` | image | yes |  |  |  | Picture. Looked for in what the window shows, or anywhere on the page when it scrolls to look. The step's time limit ends the wait. |
| `state` | choice |  | `visible` (Shows), `hidden` (Is gone) | `"visible"` |  | Until it |
| `seek` | choice |  | `scroll` (Scroll to look for it), `view` (Only look at what's showing) | `"view"` | `state` is `visible` | If it's not in view. Scrolling moves the page, so the next steps start where the picture was found. Waiting for a picture to go away only looks at what is showing. |
| `within` | target |  |  |  | `seek` is `scroll` | Scroll over. Leave empty to scroll the page. To look through a panel that has its own scroll bar, choose the panel: the mouse goes over it first. |

#### `wait_text`: Wait for text

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `text` | text | yes |  |  |  | Text |
| `state` | choice |  | `has` (Shows the text), `lacks` (No longer shows the text) | `"has"` |  | Until the page |

#### `wait_url`: Wait for address

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `op` | choice |  | `contains` (Contains), `is` (Is exactly), `matches` (Matches a pattern) | `"contains"` |  | Until the address |
| `value` | text | yes |  |  |  | Value |

#### `wait_load`: Wait for page

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `state` | choice |  | `load` (Has loaded), `dom` (Is ready to use), `quiet` (Is quiet on the network) | `"load"` |  | Until |

#### `wait_cond`: Wait for condition

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `cond` | cond | yes |  |  |  | Condition |
| `poll` | seconds |  |  |  |  | Check every |

#### `wait_download`: Wait for download

Put this after the step that starts the download.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `into` | var |  |  |  |  | Save the file's path into |

#### `wait_tab`: Wait for new tab

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `switch` | bool |  |  | `true` |  | Switch to it |

#### `wait_response`: Wait for network response

Put this right after the step that makes the request (a click, opening a page). It takes the first matching response since that step began, or waits for one.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text | yes |  |  |  | Address contains |
| `status` | var |  |  |  |  | Save the status into |
| `body` | var |  |  |  |  | Save the body into |

### Read from page

#### `read_text`: Read text

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Element |
| `into` | var | yes |  |  |  | Save into variable |

#### `read_attr`: Read attribute

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Element |
| `name` | text | yes |  |  |  | Attribute |
| `into` | var | yes |  |  |  | Save into variable |

#### `read_value`: Read field value

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Field |
| `into` | var | yes |  |  |  | Save into variable |

#### `read_list`: Read list

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Elements (all that match) |
| `what` | choice |  | `text` (Its text), `attr` (An attribute), `html` (Its HTML) | `"text"` |  | From each, take |
| `name` | text | yes |  |  | `what` is `attr` | Attribute |
| `into` | var | yes |  |  |  | Save into variable |

#### `read_table`: Read table

Each row becomes an object with your column names.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Rows (all that match) |
| `columns` | columns | yes |  |  |  | Columns |
| `into` | var | yes |  |  |  | Save into variable |

#### `count`: Count elements

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target | yes |  |  |  | Elements |
| `into` | var | yes |  |  |  | Save into variable |

#### `page_info`: Get address or title

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `what` | choice |  | `url` (Address), `title` (Title), `text` (Visible text) | `"url"` |  | Read |
| `into` | var | yes |  |  |  | Save into variable |

#### `screenshot`: Screenshot

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `target` | target |  |  |  |  | Element (empty for the page) |
| `path` | file |  |  |  |  | Save as (optional) |
| `into` | var |  |  |  |  | Save the file's path into |

#### `scrape`: Scraper

Every scraper setting in a flow: items and fields, next pages, each item's page, links across a site, files in eight formats. Or pull one value out of a page, such as the code in an email.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `mode` | choice |  | `rows` (Scrape rows (every scraper setting)), `value` (Pull out one value into a variable) | `"rows"` |  | What to do |
| `source` | choice |  | `here` (The page open now), `urls` (These addresses) | `"urls"` | `mode` is `rows` | Start from |
| `urls` | text |  |  |  | `source` is `urls` | Addresses. One per line; {1-20} stands for every number from 1 to 20. |
| `rows_into` | var |  |  | `"scraped"` | `mode` is `rows` | Save the rows into variable. A list with a row (an object) for each item. A summary (rows, pages, files) goes in scrape. |
| `from` | choice |  | `page` (All the text on the page), `element` (One element), `var` (Some text or a variable), `url` (The page address) | `"page"` | `mode` is `value` | Look in. The page's text includes the frames in it, where many webmail sites show the message. |
| `target` | target | yes |  |  | `from` is `element` | Element |
| `take` | choice |  | `text` (Its text), `value` (Its value (a field)), `attr` (An attribute), `html` (Its HTML) | `"text"` | `from` is `element` | From it, read |
| `attr` | text | yes |  |  | `take` is `attr` | Attribute |
| `text` | text | yes |  |  | `from` is `var` | Text |
| `find` | choice |  | `all` (All of it), `code` (A code (a one-time password)), `number` (A number), `email` (An email address), `link` (A web address), `phone` (A phone number), `between` (The text between two pieces of text), `pattern` (A pattern (regular expression)) | `"all"` | `mode` is `value` | Find |
| `digits` | text |  |  |  | `find` is `code` | Code length. One number, like 6, or a range, like 4-8. Digits that are part of a date, a price or a phone number are left out. |
| `letters` | bool |  |  |  | `find` is `code` | The code can have capital letters too (like A7K2Q9) |
| `near` | text |  |  |  | `find` is `code` | Written near the words. Comma separated. A code next to one of these comes first. Empty: the usual words, in several languages. |
| `after` | text | yes |  |  | `find` is `between` | After |
| `before` | text |  |  |  | `find` is `between` | Up to |
| `pattern` | text | yes |  |  | `find` is `pattern` | Pattern. A regular expression. With a group in brackets, only the group is kept. |
| `which` | choice |  | `first` (Take the first), `last` (Take the last), `all` (Take them all, as a list) | `"first"` | `mode` is `value` | If there are several. In reading order: in a mailbox, the first is usually the newest message. |
| `look` | seconds |  |  |  | `mode` is `value` | Keep looking for up to (seconds). For something that comes a little later, like an email with a code: the page is read again every second until it shows. |
| `reload` | seconds |  |  |  | `from` is `page` or `element` | While looking, reload the page every (seconds). For a mailbox that doesn't show new mail by itself. |
| `into` | var | yes |  |  | `mode` is `value` | Save into variable |
| `missing` | choice |  | `fail` (The step fails), `empty` (Leave the variable empty and go on) | `"fail"` | `mode` is `value` | If it isn't found |

### AI

#### `ai`: Ask AI

Asks an AI: Claude with your own API key, another online AI, or one on this computer (Which AI, below; set them up in Settings → AI). Good for reading a messy page, choosing, sorting, writing a reply. Nothing on the page is touched.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `prompt` | text | yes |  |  |  | Question or job. Use {{ }} for values from the flow. The AI only reads; it never presses or types in the page. |
| `look` | choice |  | `text` (The page's text), `picture` (A picture of the window), `both` (The text and a picture), `none` (Nothing, only the question) | `"text"` |  | Show it the page |
| `answer` | choice |  | `text` (Text), `fields` (Named values), `yesno` (Yes or no (true/false)), `number` (A number), `pick` (One of a list), `list` (A list of text) | `"text"` |  | Answer as |
| `fields` | text | yes |  |  | `answer` is `fields` | Values to give back. Comma separated. The answer is an object with them, read with dots: {{ answer.price }}. |
| `options` | text | yes |  |  | `answer` is `pick` | Choices. Comma separated. The answer is exactly one of them. |
| `into` | var | yes |  |  |  | Save the answer into |
| `ai` | ai |  |  | `""` |  | Which AI. The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| `model` | choice |  | `""` (The one in Settings), `claude-opus-5-5` (Claude Opus 5.5), `claude-sonnet-5-5` (Claude Sonnet 5.5), `claude-haiku-5-5` (Claude Haiku 5.5 (fastest)), `claude-fable-5-2` (Claude Fable 5.2) | `""` |  | Model. Used when Claude answers. |
| `think` | choice |  | `low` (Quick), `medium` (Normal), `high` (Careful) | `"medium"` |  | Thinking |

### Accounts

#### `signup`: Sign up

Makes an account on the site with this profile's email, whatever order its screens come in: email, password, details, code or link from the mail, terms, onboarding. Country comes from the proxy, the name and birthday from the profile's Sign-up details. Stops for you on a phone number, card or ID check.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text | yes |  |  |  | Site. The site's home page or its sign-up page. |
| `mail` | choice |  | `profile` (The profile's own (Sign-up details)), `imap` (The profile's IMAP mailbox) | `"profile"` |  | Email. Set the address, name and birthday in the profile's Sign-up details. Gmail is read in this profile's own browser. |
| `exists` | choice |  | `resume` (Finish it, or log in), `fail` (Stop with an error), `skip` (Do nothing) | `"resume"` |  | If this profile already has an account there |
| `google` | bool |  |  | `true` |  | Use Continue with Google when offered |
| `browse` | bool |  |  | `true` |  | Look round the site first |
| `tutorials` | bool |  |  | `true` |  | Close tutorials afterwards |
| `wait` | seconds |  |  |  |  | Wait for each mail up to |
| `ai` | ai |  |  | `""` |  | Which AI. The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| `into` | var |  |  |  |  | Save the account into. {{ account.email }}, {{ account.username }}, {{ account.password }}, {{ account.status }}. |

#### `signup_sites`: Sign up on several sites

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `sites` | text | yes |  |  |  | Sites. Commas, spaces or new lines between them, or a list from {{ }}. Up to 20, each once. |
| `mail` | choice |  | `profile` (The profile's own (Sign-up details)), `imap` (The profile's IMAP mailbox) | `"profile"` |  | Email. Set the address, name and birthday in the profile's Sign-up details. Gmail is read in this profile's own browser. |
| `exists` | choice |  | `skip` (Go on to the next site), `resume` (Finish it, or log in) | `"skip"` |  | If this profile already has an account on one |
| `google` | bool |  |  | `true` |  | Use Continue with Google when offered |
| `browse` | bool |  |  | `true` |  | Look round the site first |
| `tutorials` | bool |  |  | `true` |  | Close tutorials afterwards |
| `wait` | seconds |  |  |  |  | Wait for each mail up to |
| `pause` | seconds |  |  |  |  | Pause between sites. Empty: a random 30 to 90 seconds. |
| `ai` | ai |  |  | `""` |  | Which AI. The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| `into` | var |  |  |  |  | Save the results into. A list, one per site: {{ accounts[0].site }}, .status, .email, .username, .error. Passwords stay in the saved logins. |

#### `login`: Log in

Logs in with the profile's saved login for the site (made by Sign up, or added in the Logins tab): email or username, password, an email code or a 2FA code when asked.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text | yes |  |  |  | Site |
| `recover` | choice |  | `reset` (Reset it by email and save the new one), `fail` (Stop with an error) | `"reset"` |  | If the password is refused |
| `tutorials` | bool |  |  | `true` |  | Close tutorials afterwards |
| `ai` | ai |  |  | `""` |  | Which AI. The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| `into` | var |  |  |  |  | Save how it went into |

#### `email_code`: Get email code

Finds the newest mail the site sent this profile's address after the time set, checks it is the right one (sender, address, time, not used before) and reads the code or the link in it.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `site` | text |  |  |  |  | From site. Only mails from this site count. Empty: the site of the page in front. |
| `shape` | choice |  | `auto` (Whatever the site sends), `digits` (Numbers), `letters` (Letters and numbers), `words` (Words), `link` (A link) | `"auto"` |  | The site sends |
| `since` | choice |  | `step` (This step started), `minutes` (A number of minutes ago) | `"step"` |  | Mails sent since |
| `minutes` | number |  |  |  | `since` is `minutes` | Minutes |
| `wait` | seconds |  |  |  |  | Wait for it up to |
| `fill` | bool |  |  | `true` |  | Put it in the page. Types the code into the page's code box, or opens the link in this tab. |
| `mail` | choice |  | `profile` (The profile's own), `imap` (The profile's IMAP mailbox) | `"profile"` |  | Email |
| `ai` | ai |  |  | `""` |  | Which AI. The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| `into` | var |  |  |  |  | Save the code into |

#### `totp_code`: Get 2FA code

The authenticator-app code for the site, from the 2FA secret in the profile's saved login.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `site` | text |  |  |  |  | Site |
| `fill` | bool |  |  | `true` |  | Type it into the page's code box |
| `into` | var |  |  |  |  | Save the code into |

#### `account_check`: Check account

Opens the site and tells whether this profile is still logged in, and the account still usable. Updates the Accounts page.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text | yes |  |  |  | Site |
| `ai` | ai |  |  | `""` |  | Which AI. The flow's choice (Flow settings), an AI on this computer, an online one, or one by name. A local choice never falls back to the internet. |
| `into` | var |  |  |  |  | Save the result into. logged_in, logged_out, needs_verification or locked. |

#### `tutorials`: Close tutorials

Skips product tours and closes welcome, 'what's new', invite, install-the-app and notification pop-ups with Skip, Not now, Close or Esc. Never presses Upgrade, Buy, Invite, Allow or Delete.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `seconds` | seconds |  |  |  |  | Keep looking for up to |
| `into` | var |  |  |  |  | Save how many it closed into |

### Phone

#### `phone_tap`: Tap

A finger tap, as a person makes it. A recorded tap looks for its text for a few seconds, then taps the place it was. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `on` | choice |  | `text` (Something showing a text), `point` (A place on the screen), `either` (A text, or else a place (recorded taps)) | `"text"` |  | Tap on |
| `text` | text | yes |  |  | `on` is `text` or `either` | Text. A button's or a link's words, its description, or its id. Whole matches come first, case aside. The step waits for it to show, up to its time limit. |
| `nth` | number |  |  |  | `on` is `text` or `either` | Which one, if several |
| `x` | number | yes |  |  | `on` is `point` or `either` | Across. In the phone's own screen units: pixels on Android, points on an iPhone. |
| `y` | number | yes |  |  | `on` is `point` or `either` | Down |
| `long` | bool |  |  |  |  | Long press |
| `hold` | number |  |  |  | `long` is `true` | Hold for (seconds) |

#### `phone_swipe`: Swipe

Scrolls a feed or a page, or drags. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `dir` | choice |  | `up` (Up (shows what is further down)), `down` (Down (shows what is above)), `left` (Left), `right` (Right), `points` (Between two places) | `"up"` |  | Finger moves |
| `distance` | number |  |  |  | `dir` is `up` or `down` or `left` or `right` | How far (% of the screen) |
| `x1` | number | yes |  |  | `dir` is `points` | From across |
| `y1` | number | yes |  |  | `dir` is `points` | From down |
| `x2` | number | yes |  |  | `dir` is `points` | To across |
| `y2` | number | yes |  |  | `dir` is `points` | To down |
| `seconds` | number |  |  |  |  | Taking (seconds) |

#### `phone_type`: Type on the phone

Types with the phone's keyboard, at a person's pace. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `text` | text | yes |  |  |  | Text |
| `field` | text |  |  |  |  | Tap this first (optional). The field's text or hint. Empty: types into the field that has the cursor. |
| `clear` | bool |  |  |  |  | Clear the field first |
| `enter` | bool |  |  |  |  | Press Enter after |

#### `phone_button`: Phone button

Android's own buttons. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `button` | choice |  | `back` (Back), `home` (Home), `recents` (Recent apps), `notifications` (Open notifications), `quick` (Open quick settings), `enter` (Enter), `delete` (Delete (backspace)), `tab` (Tab) | `"back"` |  | Button |
| `count` | number |  |  |  |  | Times |

#### `phone_app`: Phone app

Install, open and close apps. An iPhone can only install and uninstall: tap its icon to open it. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `do` | choice |  | `open` (Open it), `close` (Close it), `clear` (Close it and clear its data), `install` (Install it), `remove` (Uninstall it) | `"open"` |  | Do |
| `app` | text | yes |  |  |  | App. The package name on Android. To install on an iPhone: its bundle ID or App Store number. Clearing data signs you out of the app. |

#### `phone_link`: Open a link on the phone

A web address opens in the browser, an app link in its app. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `url` | text | yes |  |  |  | Link |
| `app` | text |  |  |  |  | In this app (optional, Android) |

#### `phone_wait`: Wait for text on the phone

The screen is read about once a second; the step's time limit ends the wait. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `text` | text | yes |  |  |  | Text |
| `state` | choice |  | `shows` (Shows), `gone` (Is gone) | `"shows"` |  | Until it |

#### `phone_read`: Read the phone

Text comes one piece per line, in reading order. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `what` | choice |  | `text` (All the text on the screen), `app` (Which app is in front), `clipboard` (The clipboard) | `"text"` |  | Read |
| `into` | var | yes |  |  |  | Save into variable |

#### `phone_clipboard`: Copy to the phone's clipboard

Then paste it with a long press, as a person would. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `text` | text | yes |  |  |  | Text |

#### `phone_screenshot`: Phone screenshot

A PNG of the whole screen. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `path` | file |  |  |  |  | Save as (optional) |
| `into` | var |  |  |  |  | Save the file's path into |

#### `phone_ai`: Ask the phone's AI

Mobilerun's AI agent does the job on the phone, looking at the screen as a person would. It is billed by Mobilerun in AI credits, and is slower and less exact than steps. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `task` | text | yes |  |  |  | What to do |
| `fields` | text |  |  |  |  | Answer with these fields (optional). Comma separated. Then the answer is an object with them, read with dots: {{ answer.price }}. Empty: the AI's own words. |
| `into` | var |  |  |  |  | Save the answer into |
| `limit` | number |  |  |  |  | Give it up to (seconds) |
| `steps` | number |  |  |  |  | At most this many steps |
| `model` | text |  |  |  |  | AI model (optional) |

### Variables and data

#### `set`: Set variable

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | var | yes |  |  |  | Variable |
| `value` | text |  |  |  |  | Value. Text, a number, or an expression such as {{ count + 1 }}. |

#### `change`: Increase or decrease

Adds to a number or takes from it. A variable that is still empty counts from 0.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | var | yes |  |  |  | Variable |
| `dir` | choice |  | `up` (Up), `down` (Down) | `"up"` |  | Direction |
| `by` | number |  |  |  |  | By |

#### `random_number`: Random number

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `into` | var | yes |  |  |  | Save into variable |
| `pick` | choice |  | `range` (A number in a range), `list` (One of my numbers) | `"range"` |  | Pick |
| `min` | number |  |  |  | `pick` is `range` | From |
| `max` | number |  |  |  | `pick` is `range` | To |
| `decimals` | number |  |  |  | `pick` is `range` | Decimal places. 0 gives a whole number. From and To can both come up. |
| `numbers` | text | yes |  |  | `pick` is `list` | Numbers. Separated by commas or spaces; one is picked with equal chances. |

#### `random_text`: Random text

Makes a random string with a secure generator: a password, a username, a code.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `into` | var | yes |  |  |  | Save into variable |
| `length` | number |  |  |  |  | Length |
| `use` | choices |  | `lower` (Small letters a-z), `upper` (Capital letters A-Z), `digits` (Numbers 0-9), `special` (Special characters !@#$%) |  |  | Use. Leave all off for letters and numbers. Each kind ticked appears at least once, so it fits password rules. |
| `chars` | text |  |  |  |  | Only these characters. Optional. When filled in, Use is ignored. |

#### `list_create`: Create list

Makes a list of your own items. The first item is {{ colors[0] }}, the second {{ colors[1] }}, the last {{ colors[-1] }}; {{ len(colors) }} is how many there are. Use your list's name in place of colors.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | var | yes |  |  |  | Variable |
| `items` | text |  |  |  |  | Items, one per line. Each line is one item; empty lines are skipped. A line may use {{ }}. |

#### `list_add`: Add to list

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `list` | var | yes |  |  |  | List |
| `value` | text |  |  |  |  | Item |

#### `list_remove`: Remove from list

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `list` | var | yes |  |  |  | List |
| `by` | choice |  | `value` (Items equal to), `index` (The item at position) | `"value"` |  | Remove |
| `value` | text | yes |  |  |  | Value |

#### `store`: Store value

Kept for this profile between runs: a counter, the last item handled.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `key` | text | yes |  |  |  | Name |
| `value` | text |  |  |  |  | Value |

#### `recall`: Recall value

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `key` | text | yes |  |  |  | Name |
| `into` | var | yes |  |  |  | Save into variable |
| `default` | text |  |  |  |  | If nothing is stored yet |

### Files

#### `file_read`: Read file

Reads a text, CSV or JSON file from this computer into a variable.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `path` | file | yes |  |  |  | File |
| `format` | choice |  | `text` (The whole text), `lines` (Each line as a list item), `csv` (CSV (rows with the header's names)), `json` (JSON) | `"text"` |  | As. With each line as an item, empty lines are skipped. The first item is {{ lines[0] }}, the second {{ lines[1] }}, the last {{ lines[-1] }}; {{ len(lines) }} is how many there are. Use your variable's name in place of lines. |
| `into` | var | yes |  |  |  | Save into variable |

#### `file_write`: Write file

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `path` | file | yes |  |  |  | File |
| `format` | choice |  | `text` (Text), `csv` (A CSV row), `json` (JSON) | `"text"` |  | As |
| `value` | text |  |  |  |  | Content |
| `mode` | choice |  | `append` (Add to the end), `overwrite` (Replace it) | `"append"` |  | If the file exists |

#### `file_exists`: File exists

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `path` | file | yes |  |  |  | File |
| `into` | var | yes |  |  |  | Save into variable |

### Web requests

#### `http`: HTTP request

A JSON response becomes an object you can read with dots.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `method` | choice |  | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `"GET"` |  | Method |
| `url` | text | yes |  |  |  | Address |
| `headers` | map |  |  |  |  | Headers |
| `body` | text |  |  |  |  | Body |
| `via` | choice |  | `proxy` (This profile's proxy), `direct` (Your own connection) | `"proxy"` |  | Send through |
| `status` | var |  |  |  |  | Save the status into |
| `body_into` | var |  |  |  |  | Save the response into |

### Site data

#### `cookies_get`: Get cookies

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | text |  |  |  |  | Only the cookie named |
| `into` | var | yes |  |  |  | Save into variable |

#### `cookie_set`: Set cookie

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | text | yes |  |  |  | Name |
| `value` | text |  |  |  |  | Value |
| `domain` | text |  |  |  |  | Domain (empty for this site) |

#### `cookies_delete`: Delete cookies

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | text |  |  |  |  | Only the cookie named (empty for all of this site) |

#### `storage_get`: Get local storage

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `key` | text | yes |  |  |  | Key |
| `into` | var | yes |  |  |  | Save into variable |

#### `storage_set`: Set local storage

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `key` | text | yes |  |  |  | Key |
| `value` | text |  |  |  |  | Value |

### Conditions and loops

#### `if`: If

No fields: `{"type": "if"}`.

Branches, in this order: `then` (Then; has a `cond`), `elif` (Else if; has a `cond`, any number, optional), `else` (Else; optional).

#### `if_picture`: If picture shows

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `image` | image | yes |  |  |  | Picture. Looked for once, in what the window shows when the step is reached; it doesn't scroll. If it may be further down the page, put a Wait for picture that scrolls to look before it. |
| `state` | choice |  | `visible` (Shows), `hidden` (Isn't showing) | `"visible"` |  | Run Then when it |

Branches, in this order: `then` (Then), `else` (Else; optional).

#### `if_phone`: If the phone shows

The screen is read once, when the step is reached. Works when the flow runs on a phone.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `text` | text | yes |  |  |  | Text |
| `state` | choice |  | `shows` (Shows), `gone` (Isn't showing) | `"shows"` |  | Run Then when it |

Branches, in this order: `then` (Then), `else` (Else; optional).

#### `switch`: Switch

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `value` | text | yes |  |  |  | Value |

Branches, in this order: `case` (Case; has a `match`, any number), `default` (Otherwise; optional).

#### `loop`: Loop

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `mode` | choice |  | `times` (A number of times), `each` (For each item in a list), `elements` (For each element on the page), `while` (While a condition is true), `until` (Until a condition is true), `time` (For a set time) | `"times"` |  | Repeat |
| `seconds` | seconds | yes |  |  | `mode` is `time` | Repeat for. Seconds. The round under way when the time is up is finished first. |
| `count` | number | yes |  |  | `mode` is `times` | Times |
| `list` | text | yes |  |  | `mode` is `each` | List |
| `target` | target | yes |  |  | `mode` is `elements` | Element |
| `cond` | cond | yes |  |  | `mode` is `while` or `until` | Condition |
| `as` | var |  |  |  | `mode` is `each` or `elements` | Put each item in |
| `index` | var |  |  |  |  | Put the position in (optional) |
| `pause` | seconds |  |  |  |  | Pause between rounds |
| `max` | number |  |  |  |  | Stop after this many rounds |

Branches, in this order: `body` (Do).

#### `break`: Break

No fields: `{"type": "break"}`.

#### `continue`: Continue

No fields: `{"type": "continue"}`.

#### `sometimes`: Sometimes

Runs the steps inside only some of the time.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `percent` | number |  |  |  |  | How often (%). 30 runs the steps inside about 3 times in 10. |

Branches, in this order: `body` (Do).

#### `one_of`: Do one of

Runs one of its options, picked at random with equal chances, so runs don't all do the same thing. An option left empty means nothing this time.

No fields: `{"type": "one_of"}`.

Branches, in this order: `option` (Option; any number).

#### `group`: Group

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | text |  |  |  |  | Name |

Branches, in this order: `body` (Steps).

#### `define`: Block

Steps with a name, like a function: they run only when a Run block step calls them, from anywhere in this flow and as often as needed. The block sees and changes the flow's variables; its inputs are set only while it runs. A Return step ends it and hands values back.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `name` | text | yes |  |  |  | Name |
| `inputs` | text |  |  |  |  | Inputs. Names of the values it takes, separated by commas. Inside the block each is a variable. |

Branches, in this order: `body` (Steps).

#### `run_block`: Run block

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `block` | block | yes |  |  |  | Block |
| `args` | map |  |  |  |  | Inputs |
| `into` | vars |  |  |  |  | Outputs. Values the block's Return step hands back, saved into variables. |

#### `stop`: Stop flow

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `status` | choice |  | `success` (Success), `failure` (Failure) | `"success"` |  | End the run as |
| `message` | text |  |  |  |  | Message |

### Errors and retries

#### `retry`: Retry

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `attempts` | number |  |  |  |  | Attempts |
| `delay` | seconds |  |  |  |  | Wait between attempts |
| `backoff` | choice |  | `fixed` (The same), `grow` (Twice the last), `random` (Random around it) | `"fixed"` |  | Each wait is |
| `until` | cond |  |  |  |  | Also retry until (optional) |

Branches, in this order: `body` (Try these steps).

#### `try`: Try

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `as` | var |  |  |  |  | Put the error in |

Branches, in this order: `try` (Try), `catch` (If it fails; optional), `finally` (Always, at the end; optional).

#### `fail`: Fail

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `message` | text | yes |  |  |  | Message |

### Custom and debug

#### `call`: Run flow

Your own actions: any saved flow, with its inputs and outputs.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `flow` | flow | yes |  |  |  | Flow |
| `args` | map |  |  |  |  | Inputs |
| `into` | vars |  |  |  |  | Outputs |

#### `return`: Return

Ends this flow, or the block it is in, and hands values back to what ran it.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `values` | map |  |  |  |  | Outputs |

#### `js`: Run JavaScript

Runs apart from the page's own scripts, so the page can't see it. Read values you passed as args.name.

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `code` | code | yes |  |  |  | Code |
| `args` | map |  |  |  |  | Values to pass in (as args) |
| `into` | var |  |  |  |  | Save the result into |

#### `pause`: Pause for me

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `message` | text |  |  |  |  | Note to yourself |

#### `log`: Log message

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `message` | text | yes |  |  |  | Message |
| `level` | choice |  | `info` (Information), `warn` (Warning), `error` (Error) | `"info"` |  | As |

#### `comment`: Comment

| Field | Kind | Required | Choices | Default | Only when | What it is |
|---|---|---|---|---|---|---|
| `text` | text |  |  |  |  | Note |

#### `breakpoint`: Breakpoint

No fields: `{"type": "breakpoint"}`.

## 5. Condition operators

Used in the rows of a `cond` (If, Loop while/until, Retry until).

| Kind of row | Row | Operators |
|---|---|---|
| Compare two values | `{"left": "{{ count }}", "op": "gt", "right": "3"}` | `eq` (equals), `ne` (doesn't equal), `gt` (is greater than), `ge` (is at least), `lt` (is less than), `le` (is at most), `contains` (contains), `not_contains` (doesn't contain), `starts` (starts with), `ends` (ends with), `matches` (matches pattern), `in` (is one of), `empty` (is empty), `not_empty` (isn't empty), `true` (is true), `false` (is false) |
| Ask about an element | `{"op": "visible", "target": {…}}` | `exists` (exists), `missing` (doesn't exist), `visible` (is visible), `hidden` (is hidden), `enabled` (can be used), `checked` (is checked), `has_text` (has text); `has_text` also takes `right` |
| Ask about the page | `{"op": "url_contains", "right": "/checkout"}` | `url_contains` (address contains), `url_matches` (address matches pattern), `page_has` (page shows text), `page_lacks` (page doesn't show text) |
| An expression | `{"op": "expr", "left": "count > 3 and not done"}` (no braces) | `expr` |

These take no `right`: `empty`, `not_empty`, `true`, `false`, `exists`, `missing`, `visible`, `hidden`, `enabled`, `checked`. Several rows must all be true; add `"any": true` for any one of them. A row can itself be `{"rows": [...], "any"?: true}` to group.

### Tips that are easy to miss

- **Each element in a loop.** A `loop` with `"mode": "elements"` puts each matched element in its `as` variable, and a step inside can use that as its target: `{"type": "hover", "p": {"target": "{{ fig }}"}}`. To reach something *inside* the element, use `{{ loop.round }}` (1, 2, 3…) in a CSS target, such as `"div.card:nth-of-type({{ loop.round }}) .price"`.
- **Hidden text reads as empty.** Text that only shows on hover (a tooltip, a caption) must be hovered first, then read.
- **A list that grows.** Read one page into a list (`page_items`), then `{"type": "set", "p": {"name": "items", "value": "{{ items + page_items }}"}}`: a field that is exactly one `{{ }}` keeps the value a list.
- **Many pages.** A `loop` with `"mode": "times"` and a safe `count`, and inside it: read, then `if` the next link is `missing` → `break`, else click it with `"expects_nav": true`.
- **Labels can lie.** A page's `<label for>` sometimes points at the wrong field. When you can see the HTML, give a second way to every target (`#id` or a `name` attribute as CSS) after the label.
- **Check success.** After a sign-in or a form, wait for something only success shows (`wait_text`, `wait_element`, `wait_url`), with a step `timeout`, so a failure stops the run with a clear error.

## 6. Examples

Each one passes Masq's checks and imports as it is. They run on public practice sites built for automation.

### Collect what a page lists

Open a page, wait for the items, read each item's parts into a list, fail clearly when nothing was found, and hand the list back as an output.

```json
{
  "masq": "flows",
  "version": 1,
  "flows": [
    {
      "name": "Collect quotes",
      "description": "Reads the quotes and authors on the first page of quotes.toscrape.com.",
      "vars": [
        {
          "name": "start_url",
          "type": "text",
          "default": "https://quotes.toscrape.com/"
        },
        {
          "name": "quotes",
          "type": "list",
          "default": []
        }
      ],
      "inputs": [],
      "outputs": [
        "quotes"
      ],
      "settings": {
        "pace": "normal",
        "on_error": "stop"
      },
      "steps": [
        {
          "type": "goto",
          "p": {
            "url": "{{ start_url }}"
          }
        },
        {
          "type": "consent",
          "p": {
            "wait": "3"
          }
        },
        {
          "type": "wait_element",
          "p": {
            "target": {
              "by": [
                {
                  "css": "div.quote"
                }
              ],
              "name": "First quote"
            }
          }
        },
        {
          "type": "read_table",
          "p": {
            "target": {
              "by": [
                {
                  "css": "div.quote"
                }
              ],
              "name": "Quotes"
            },
            "columns": [
              {
                "name": "text",
                "selector": "span.text"
              },
              {
                "name": "author",
                "selector": "small.author"
              }
            ],
            "into": "quotes"
          }
        },
        {
          "type": "if",
          "branches": [
            {
              "k": "then",
              "cond": {
                "rows": [
                  {
                    "left": "{{ len(quotes) }}",
                    "op": "eq",
                    "right": "0"
                  }
                ]
              },
              "steps": [
                {
                  "type": "fail",
                  "p": {
                    "message": "No quotes were found on the page."
                  }
                }
              ]
            }
          ]
        },
        {
          "type": "log",
          "p": {
            "message": "Collected {{ len(quotes) }} quotes."
          }
        }
      ]
    }
  ]
}
```

### Sign in and check it worked

Values the person may change are variables; the password is a secret variable (never written into a step); the click waits for the new page; success is checked with something only success shows, so a failed sign-in stops with a clear error.

```json
{
  "masq": "flows",
  "version": 1,
  "flows": [
    {
      "name": "Sign in to the test site",
      "description": "Signs in on the-internet.herokuapp.com with its public test account and reads the message it shows.",
      "vars": [
        {
          "name": "username",
          "type": "text",
          "default": "tomsmith"
        },
        {
          "name": "password",
          "type": "secret",
          "default": "SuperSecretPassword!"
        },
        {
          "name": "message",
          "type": "text"
        }
      ],
      "inputs": [],
      "outputs": [
        "message"
      ],
      "settings": {
        "pace": "normal",
        "on_error": "stop"
      },
      "steps": [
        {
          "type": "goto",
          "p": {
            "url": "https://the-internet.herokuapp.com/login"
          }
        },
        {
          "type": "type",
          "p": {
            "target": {
              "by": [
                {
                  "label": "Username"
                },
                {
                  "css": "#username"
                }
              ],
              "name": "Username field"
            },
            "text": "{{ username }}",
            "clear": true
          }
        },
        {
          "type": "type",
          "p": {
            "target": {
              "by": [
                {
                  "label": "Password"
                },
                {
                  "css": "#password"
                }
              ],
              "name": "Password field"
            },
            "text": "{{ password }}",
            "clear": true
          }
        },
        {
          "type": "wait",
          "p": {
            "seconds": "0.5-1.5"
          }
        },
        {
          "type": "click",
          "p": {
            "target": {
              "by": [
                {
                  "role": "button",
                  "name": "Login"
                },
                {
                  "css": "button[type=submit]"
                }
              ],
              "name": "Login button"
            },
            "expects_nav": true
          }
        },
        {
          "type": "wait_text",
          "p": {
            "text": "You logged into a secure area!"
          },
          "timeout": "15",
          "note": "Only a good sign-in shows this, so a wrong password stops the run here."
        },
        {
          "type": "read_text",
          "p": {
            "target": {
              "by": [
                {
                  "css": "#flash"
                }
              ],
              "name": "Message"
            },
            "into": "message"
          }
        },
        {
          "type": "set",
          "p": {
            "name": "message",
            "value": "{{ trim(replace(message, \"×\", \"\")) }}"
          },
          "note": "The message box ends with its close button's ×."
        },
        {
          "type": "log",
          "p": {
            "message": "Signed in: {{ message }}"
          }
        }
      ]
    }
  ]
}
```

### Go through every page of a list

A loop with a safe maximum, a list that grows page by page, a break when there is no next page, a click that opens a new page, a retry around a step that can flake, and outputs.

```json
{
  "masq": "flows",
  "version": 1,
  "flows": [
    {
      "name": "Books in a category",
      "description": "Reads every book's title and price in one category of books.toscrape.com, page after page.",
      "vars": [
        {
          "name": "category_url",
          "type": "text",
          "default": "https://books.toscrape.com/catalogue/category/books/mystery_3/index.html"
        },
        {
          "name": "books",
          "type": "list",
          "default": []
        },
        {
          "name": "page_books",
          "type": "list",
          "default": []
        },
        {
          "name": "pages",
          "type": "number",
          "default": 0
        }
      ],
      "inputs": [
        "category_url"
      ],
      "outputs": [
        "books",
        "pages"
      ],
      "settings": {
        "pace": "quick",
        "on_error": "stop"
      },
      "steps": [
        {
          "type": "goto",
          "p": {
            "url": "{{ category_url }}"
          }
        },
        {
          "type": "loop",
          "p": {
            "mode": "times",
            "count": 50,
            "pause": "1-2"
          },
          "branches": [
            {
              "k": "body",
              "steps": [
                {
                  "type": "wait_element",
                  "p": {
                    "target": {
                      "by": [
                        {
                          "css": "article.product_pod"
                        }
                      ],
                      "name": "First book"
                    }
                  }
                },
                {
                  "type": "read_table",
                  "p": {
                    "target": {
                      "by": [
                        {
                          "css": "article.product_pod"
                        }
                      ],
                      "name": "Books"
                    },
                    "columns": [
                      {
                        "name": "title",
                        "selector": "h3 a",
                        "what": "attr",
                        "attr": "title"
                      },
                      {
                        "name": "price",
                        "selector": "p.price_color"
                      }
                    ],
                    "into": "page_books"
                  }
                },
                {
                  "type": "set",
                  "p": {
                    "name": "books",
                    "value": "{{ books + page_books }}"
                  }
                },
                {
                  "type": "change",
                  "p": {
                    "name": "pages",
                    "dir": "up",
                    "by": 1
                  }
                },
                {
                  "type": "if",
                  "branches": [
                    {
                      "k": "then",
                      "cond": {
                        "rows": [
                          {
                            "op": "missing",
                            "target": {
                              "by": [
                                {
                                  "css": "li.next a"
                                }
                              ],
                              "name": "Next page link"
                            }
                          }
                        ]
                      },
                      "steps": [
                        {
                          "type": "break"
                        }
                      ]
                    }
                  ]
                },
                {
                  "type": "retry",
                  "p": {
                    "attempts": 3,
                    "delay": "2"
                  },
                  "branches": [
                    {
                      "k": "body",
                      "steps": [
                        {
                          "type": "click",
                          "p": {
                            "target": {
                              "by": [
                                {
                                  "role": "link",
                                  "name": "next"
                                },
                                {
                                  "css": "li.next a"
                                }
                              ],
                              "name": "Next page link"
                            },
                            "expects_nav": true
                          }
                        }
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        },
        {
          "type": "if",
          "branches": [
            {
              "k": "then",
              "cond": {
                "rows": [
                  {
                    "left": "{{ len(books) }}",
                    "op": "eq",
                    "right": "0"
                  }
                ]
              },
              "steps": [
                {
                  "type": "fail",
                  "p": {
                    "message": "No books were found. Is the category address right?"
                  }
                }
              ]
            }
          ]
        },
        {
          "type": "log",
          "p": {
            "message": "Read {{ len(books) }} books from {{ pages }} pages."
          }
        }
      ]
    }
  ]
}
```
