# Form Pilot

Answers form, quiz and exercise questions with AI. It reads what is on the screen, works out the
answer, and enters it — by ticking, typing, choosing, dragging, matching or ordering, whatever the
page needs. It works one question at a time, or through a whole activity by itself:

- **Manual** — a shortcut answers what is on screen; nothing is submitted.
- **Auto Fill** — everything is answered, page after page, and nothing is submitted.
- **Auto Fill & Submit** — for practice and test activities: it answers, submits, reads what the
  page says (right, wrong, a rejected field, an error, still loading), recovers, and goes on to the
  end. Start, pause, resume and stop from the popup or the dot on the page.

Only Auto Fill & Submit ever presses Submit, Check, Next or Continue. No mode ever deletes, pays,
signs out or leaves the activity.

- **Desktop:** a Chrome extension, driven by keyboard shortcuts.
- **Android:** a helper app that works on top of regular Chrome, driven by a floating dot.

It works with any AI service; you need your own API key for one of them: Claude (Anthropic),
DeepSeek, OpenAI, Gemini, OpenRouter, or any other service or local server that speaks the OpenAI or
Anthropic request format. Pictures and exercises worked from the screenshot need a model that reads
images (for DeepSeek: Flash). Web search works with Claude (on the
computer) and DeepSeek Flash; the AI looks something up only when it needs to. DeepSeek Flash is the default.
Nothing in the downloads contains a key.

## Two engines

| | Fast path | General mode |
| --- | --- | --- |
| For | Ordinary questions: options, checkboxes, text fields, dropdowns, grids | Anything else: drag and drop, matching, connecting, ordering, sorting into groups, custom buttons and dropdowns, rich text editors, pictures and canvases, exercises embedded from another site |
| How | Recognises the question structure, asks the AI for the answer, fills it in | Describes the screen (text plus numbered elements and a screenshot), the AI plans actions, each action is carried out and checked, and the screen is read again until the task is done |
| Speed | 2-5 seconds per question | 5-30 seconds per exercise |

The general mode takes over automatically when the fast path finds nothing it recognises, or when
filling an answer in the ordinary way did not take. It can also be started directly.

## Install on a computer (about a minute)

1. Download `form-pilot.zip` from the [latest release](https://github.com/klimPaskov/form-pilot/releases/latest)
   and unzip it to a folder you will keep (Chrome runs the extension from that folder).
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and pick the unzipped folder.
4. Click the Form Pilot icon, choose your **AI service** and paste its key into **API key**.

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
| **Alt+Shift+Q** | Starts (or stops) the run mode chosen in the popup — see below |

- Questions that already have an answer are left alone. Clear an answer to have it redone.
- Pressing any shortcut during a page, form or general run stops it.
- On **Socrative**, the answer is selected automatically as each question appears (switch it off in
  the settings page). "Submit Answer" is still yours to press.
- **Word games** (krillion.io and pages built like it: a prompt such as "Name a fruit", one answer
  box, a send button and a verdict) are recognised by their shape. Form Pilot asks for a ranked
  list of answers at once, so a rejected one ("already said", "not a word") is followed by the next
  without waiting, and an answer is never sent twice. On krillion.io's daily dive it aims for valid
  but uncommon answers (rarer scores more) and confirms the game's spelling fixes.
### Run modes

Pick the mode in the popup, then press **Start** there or **Alt+Shift+Q** on the page.

| Mode | What Start does |
| --- | --- |
| Manual | One pass of the general mode over what is on screen (drag, match, sort, custom widgets). Nothing submitted. |
| Auto Fill | Every question on the page and the pages after it (pressing Next between pages). Nothing submitted. On a word game: types the best answer. |
| Auto Fill & Submit | Each screen: answers it, presses its Submit/Check/Next, and checks the result before going on — to the final score. On krillion.io: the whole dive from BEGIN to the end. |

While an automatic run is going, the dot on the page shows what it is doing with **pause** (❚❚),
**resume** (▶) and **stop** (■) buttons; the popup has the same controls and the latest status.

How Auto Fill & Submit stays safe and keeps going:

- After every submission it reads the page again and tells apart: moved on, right, wrong, a rejected
  field (with the form's message), a network or server error, still loading, and nothing at all.
  The next attempt is told what happened, so it changes the answer, fixes the field, tries another
  way to submit, or waits — rather than repeating itself.
- A screen is submitted again only when the page asked for it (wrong answer with a retry, rejected
  field, error, or the press visibly did nothing). If a submission is still loading after 12
  seconds it stops rather than risk sending it twice.
- **Retries per screen** (popup, default 3) limits the attempts on one screen. It also stops after
  60 screens, if the page leaves the site it started on, or when the activity shows its result.
- Input methods that worked on a site (touch instead of mouse, a particular kind of drag, real
  input) are remembered for that site and tried first next time.
- Multiplayer word games: in krillion.io's Puffer Party, Auto Fill & Submit plays your turns; Auto
  Fill only suggests answers on the dot.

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

The popup (extension icon) has the settings: on/off, AI service, model, effort, indicator style, explanations,
web search, screenshot fallback, general mode, real input, floating button, API key, the run mode
with its controls, and a Run button for each shortcut. The **settings page** has all of these plus
the settings for particular websites (Socrative auto mode): "All settings" in the last row of the
popup, or Extension options in `chrome://extensions`.

## Install on Android

Chrome for Android cannot run extensions, so there is a separate helper app.

1. Download `form-pilot-helper.apk` from the [latest release](https://github.com/klimPaskov/form-pilot/releases/latest)
   and install it (allow installs from your browser or file manager when asked).
2. Open **Form Pilot**, choose your AI service and paste its API key.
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
- The extension's page script is injected only when you press a shortcut or Start (or, with the
  auto setting on, on Socrative). On word games only the prompt and the answers tried so far are
  sent. Auto Fill & Submit stores, per site, which input methods worked (no page content). The Android helper reads the screen only when you use the dot, or in an auto mode on
  Socrative or Google Forms.
- Your API key is stored only on your device.

## Limits

- The AI can be wrong. Amber means low confidence or unconfirmed: check those.
- The run modes (Auto Fill, Auto Fill & Submit) are on the computer only for now; the Android
  helper works as before (tap, hold, auto modes).
- Auto Fill & Submit is meant for practice and test activities you are allowed to automate. It
  cannot know whether an activity counts for something; that is yours to judge.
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
npm run package                # same, with the keys from config.local.json baked in (private use only)
```

Android helper (needs the Android SDK and Gradle 8.9 or later): `cd android && gradle assembleRelease`.
`node tests/e2e/android.mjs` runs the same lab pages on an Android emulator (debug build).

`config.local.json` (see `config.local.example.json`) is git-ignored; a key written as `env:NAME` is
read from that environment variable. A build with a baked-in key is
readable by anyone who has the file, so keep it private and set a spend limit on the key.

## How it is organised

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and the reasoning behind it.

| Part | Where | Job |
| --- | --- | --- |
| Shortcut controller | `src/background/index.ts` | Shortcuts, single-flight guard, routing between the engines, frames |
| General mode loop | `src/background/agent.ts` | Observe, plan, act, verify, re-plan |
| Auto Fill & Submit | `src/background/autopilot.ts`, `src/content/state.ts` | Screen by screen: answer, submit, classify the result, recover, finish |
| Word games | `src/background/quickbox.ts`, `src/content/quickbox.ts`, `krillion.ts`, `party.ts` | Answer-box games in general; krillion.io's dive and Puffer Party exactly |
| Real input | `src/background/cdp.ts` | Browser-generated input through `chrome.debugger`, on demand |
| Screen understanding | `src/content/snapshot.ts` | Outline of text and numbered elements; numbered marks for the screenshot |
| Action executor | `src/content/act.ts` | Ladders of input methods per action, each checked against the page |
| Question detection | `src/content/detect.ts` | Fast path: finds controls, groups them into questions |
| Site adapters | `src/content/adapters/` | Per-site refinements (Google Forms, Socrative) |
| AI reasoning | `src/ai/` | `Provider` interface, Anthropic and OpenAI-format implementations, prompts and JSON schemas |
| Android helper | `android/` | Accessibility service: reader, general mode (`Agent.java`), gestures |
| Tests | `tests/`, `test-pages/lab/` | Unit tests, exercise pages, browser and emulator end-to-end runners |
