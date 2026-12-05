# Form Pilot

Answers form, quiz and exercise questions with Claude. It reads what is on the screen, works out the
answer, and enters it — by ticking, typing, choosing, dragging, matching or ordering, whatever the
page needs. **It never presses Submit, Check, Finish or Next on its own** (except Next in the
explicit whole-form mode) — handing in is always left to you.

- **Desktop:** a Chrome extension, driven by keyboard shortcuts.
- **Android:** a helper app that works on top of regular Chrome, driven by a floating dot.

You need your own [Anthropic API key](https://console.anthropic.com/) with credit on the account.
Nothing in the downloads contains a key.

## Two engines

| | Fast path | General mode |
| --- | --- | --- |
| For | Ordinary questions: options, checkboxes, text fields, dropdowns, grids | Anything else: drag and drop, matching, connecting, ordering, sorting into groups, custom buttons and dropdowns, rich text editors, pictures and canvases, exercises embedded from another site |
| How | Recognises the question structure, asks Claude for the answer, fills it in | Describes the screen (text plus numbered elements and a screenshot), Claude plans actions, each action is carried out and checked, and the screen is read again until the task is done |
| Speed | 2-5 seconds per question | 5-30 seconds per exercise |

The general mode takes over automatically when the fast path finds nothing it recognises, or when
filling an answer in the ordinary way did not take. It can also be started directly.

## Install on a computer (about a minute)

1. Download `form-pilot.zip` from the [latest release](https://github.com/klimPaskov/form-pilot/releases/latest)
   and unzip it to a folder you will keep (Chrome runs the extension from that folder).
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder.
4. Click the Form Pilot icon and paste your API key into **API key**.

Nothing appears on pages and no settings page opens. On a managed computer where Developer mode is
blocked by an administrator, the extension cannot be installed, and Form Pilot does not try to get
around that.

To update: download the new zip, replace the folder's contents, and click the reload arrow on the
Form Pilot card in `chrome://extensions`.

## Use on a computer

| Shortcut | What it does |
| --- | --- |
| **Alt+Q** | Answers one question: the one your cursor is in, otherwise the first unanswered one on screen. Falls back to the general mode when there is no ordinary question. |
| **Alt+W** | Answers every unanswered question on the page |
| **Alt+Shift+F** | Answers every page of a multi-page form, pressing Next between pages; stops on the last page |
| **Alt+Shift+Q** | General mode directly: works on whatever exercise is on screen |

- Questions that already have an answer are left alone. Clear an answer to have it redone.
- Pressing any shortcut during a page, form or general run stops it.
- On **Socrative**, the answer is selected automatically as each question appears (switch it off in
  Site settings). "Submit Answer" is still yours to press.
- On **krillion.io** (the daily "rarest answer" dive), Form Pilot knows the scoring: the fewer players
  give an answer, the more it scores, so it aims for valid but uncommon answers, with safe ones last.
  Alt+Q types its best guess and lists alternatives. With **Play by itself** on (Site settings),
  it sends guesses on its own as each prompt opens: when a guess is rejected (already said, not
  valid, misspelt) the next one goes out at once, a spelling fix the game offers is confirmed, and
  every guess and verdict is remembered so nothing is repeated. It keeps going until a guess lands
  or the clock runs out, fetching more guesses before the list runs dry. Each guess waits until the
  game has finished with the previous one. With **Play the whole dive** on as well, it also presses
  DESCEND after each result (and SURFACE at the end): you press BEGIN and it plays every prompt.
- A small dot in the bottom-right corner shows progress: grey while working, green when done, amber
  for low confidence or "could not confirm everything", red with a short message on a problem.
- All four shortcuts are set when the extension is installed or updated. Chrome leaves one empty if
  another extension already uses its key; the popup then shows it in red as "not set", and **Set up**
  opens `chrome://extensions/shortcuts`, where any key can be changed.

**Real input.** Some pages ignore input that a script produces and only react to real mouse and
keyboard events. When an action has no effect, the general mode repeats it as real input through
Chrome's debugging interface; while that happens Chrome shows a bar saying Form Pilot is debugging
the browser. It is released right afterwards. Switch it off in the popup ("Real input when needed")
if you prefer.

The popup (extension icon) has the settings: on/off, model, effort, indicator style, explanations,
web search, screenshot fallback, general mode, real input, floating button, API key, and a Run
button for each mode. Settings for particular websites (Socrative auto mode, krillion.io autoplay
and the whole dive) are on a separate **Site settings** page: the last row of the popup, or Extension options in
`chrome://extensions`.

## Install on Android

Chrome for Android cannot run extensions, so there is a separate helper app.

1. Download `form-pilot-helper.apk` from the [latest release](https://github.com/klimPaskov/form-pilot/releases/latest)
   and install it (allow installs from your browser or file manager when asked).
2. Open **Form Pilot** and paste your API key.
3. Tap **Turn on in Accessibility settings**, find **Form Pilot** and switch it on. If the switch is
   greyed out, open the app's App info, tap the three dots and choose "Allow restricted settings".

A semi-transparent blue dot appears over other apps. To switch the helper off, turn Form Pilot off
under Accessibility; the dot disappears and nothing is read.

## Use on Android

- **Tap the dot:** answers the question on screen; when there is no ordinary question there (a
  matching or drag exercise, custom buttons), the general mode takes over.
- **Hold the dot until it turns teal:** answers every unanswered question on the page.
- **Keep holding until it turns purple (2 seconds):** does every page of the form, pressing Next
  between pages, and stops on the last page.
- **Tap during a run:** stops it.
- **Socrative:** the answer is selected automatically as each question appears (switch in the app).
- **Google Forms, optional:** switch on "Answer the page automatically" in the app.
- The dot can be hidden in the app; the automatic modes keep working.

On the phone the general mode works with real touch gestures: taps, quick drags for drag-and-drop
lists and sorting, and Chrome's own long-press drag (hold about a second, then move) for pages that
use the browser's built-in drag and drop. It checks each action against the screen, including by
comparing the pixels of the target before and after, because many buttons show their state only by
colour. Typing goes through the same path as a keyboard, so rich text editors receive it. Date and
time fields are filled by operating Android's own picker (year list, month arrows, day; or the
time picker's typing mode), then pressing its Set button, which only closes the picker.

## What gets sent, and what does not

- Fast path: the question text, its answer options and any picture in the question.
- General mode: the visible text of the page, a list of the elements that can be used, and a
  screenshot of the screen (the floating dot and the browser's address bar are visible in it on
  Android). Nothing is sent from other tabs or other apps.
- The extension's page script is injected only when you press a shortcut (or, with an auto setting
  on, on Socrative or krillion.io). On krillion.io only the prompt and the guesses tried so far are
  sent. The Android helper reads the screen only when you use the dot, or in an auto mode on
  Socrative or Google Forms.
- Your API key is stored only on your device.

## Limits

- Claude can be wrong. Amber means low confidence or unconfirmed: check those.
- When a form shows an error about an entered answer ("Must be a number"), the dot turns amber with
  the form's message; the answer is left in place for you to fix.
- File uploads are left to you everywhere. On Android, time questions made of separate hour and
  minute boxes (Google Forms) and combined date-and-time, month or week fields are left to you; plain
  date and time fields are filled through Android's own date and time pickers.
- Pages that only react to a mouse (not to touch) cannot be dragged on a phone — by Form Pilot or by
  a person.
- Exercises drawn entirely on a canvas are worked from the screenshot by position; this is slower and
  less certain than with real page elements.
- See [TESTING.md](TESTING.md) for what has been verified, how, and what has not.

## Build from source

```
npm install
npm test                       # unit tests (jsdom)
npm run e2e                    # the real extension in Chrome for Testing, against test-pages/lab
npm run package:public         # dist/ + form-pilot.zip and form-pilot.crx, without an API key
npm run package                # same, with the key from config.local.json baked in (private use only)
```

Android helper (needs the Android SDK and Gradle 8.9 or later): `cd android && gradle assembleRelease`.
`node tests/e2e/android.mjs` runs the same lab pages on an Android emulator (debug build).

`config.local.json` (`{"apiKey": "sk-ant-..."}`) is git-ignored. A build with a baked-in key is
readable by anyone who has the file, so keep it private and set a spend limit on the key.

## How it is organised

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and the reasoning behind it.

| Part | Where | Job |
| --- | --- | --- |
| Shortcut controller | `src/background/index.ts` | Shortcuts, single-flight guard, routing between the engines, frames |
| General mode loop | `src/background/agent.ts` | Observe, plan, act, verify, re-plan |
| Real input | `src/background/cdp.ts` | Browser-generated input through `chrome.debugger`, on demand |
| Screen understanding | `src/content/snapshot.ts` | Outline of text and numbered elements; numbered marks for the screenshot |
| Action executor | `src/content/act.ts` | Ladders of input methods per action, each checked against the page |
| Question detection | `src/content/detect.ts` | Fast path: finds controls, groups them into questions |
| Site adapters | `src/content/adapters/` | Per-site refinements (Google Forms, Socrative) |
| AI reasoning | `src/ai/` | `Provider` interface, Claude implementation, prompts and JSON schemas |
| Android helper | `android/` | Accessibility service: reader, general mode (`Agent.java`), gestures |
| Tests | `tests/`, `test-pages/lab/` | Unit tests, exercise pages, browser and emulator end-to-end runners |
