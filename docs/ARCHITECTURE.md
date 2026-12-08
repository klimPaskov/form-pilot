# Architecture

Form Pilot has two engines. The **fast path** recognises ordinary questions (radio buttons, check
boxes, text fields, dropdowns, grids), asks the AI for the answer as structured JSON, and fills it
in. It is cheap and quick, and it is what most forms need. The **general mode** handles everything
else, without site-specific code: it looks at the screen, lets the AI decide on actions, carries them
out, checks whether they worked, and repeats. Both run in the Chrome extension and in the Android
helper, which speak the same planner protocol.

## Why a second engine

The fast path depends on predictable structure. It cannot do a drag-and-drop exercise, a list to put
in order, a matching game made of plain `div`s, a canvas, or a rich text editor that keeps its own
model of the text. Writing an adapter per site does not scale. The general mode instead follows the
approach that current web agents converged on: an accessible-element outline plus a screenshot,
model-chosen actions, and verification after each step.

## The loop (observe, plan, act, verify)

`src/background/agent.ts`, `android/.../Agent.java`

1. **Observe.** The page is reduced to an outline: visible text in reading order, interleaved with
   numbered lines for every element that can be acted on — role, label, value, state and position:
   `[7] draggable "Paris" @213,127`. A screenshot is taken with the same numbers drawn next to the
   elements ("set of marks"), so the model can connect what it sees with what it can address.
2. **Plan.** Claude receives the outline, the screenshot and the record of what earlier actions did,
   and replies with a JSON plan (strict schema): a status, a short note, a confidence, whether the
   plan finishes the task, and a list of actions — `click`, `type`, `select`, `drag`, `key`,
   `scroll`, `wait` — addressed by element number or by screen coordinates.
3. **Act.** Each action goes through a ladder of input methods (below) until the page reacts.
4. **Verify.** After every action the page is compared with its state before; the outcome ("ok",
   "no change", "refused") goes back to the planner. If an action makes new elements appear (a
   dropdown opens, a follow-up question is revealed), the rest of the planned batch is dropped and
   re-planned, because it was decided without them.
5. Repeat until the planner reports the task done, the planner is blocked, or the step budget (6
   looks, 16 actions per look) is spent. A final plan whose actions all took effect ends the run
   without another look, so simple exercises cost one model call.

## Understanding the screen

`src/content/snapshot.ts`

Elements are found by what they are (native controls, ARIA roles), by how they behave (draggable,
`contenteditable`, click handlers, `tabindex`), and by common visual conventions (a pointer or grab
cursor where it starts, dashed drop zones, touch targets that disable touch scrolling). Open shadow
roots are walked. Links that navigate away are not offered. Elements are numbered for the lifetime of
the page; when a framework re-renders and replaces an element, its number is re-bound to the element
now in its place (same role, label and position among its namesakes).

Exercises embedded from another site (learning platforms, H5P) live in frames. The general mode reads
every visible frame and merges them into one outline, numbering each frame's elements apart
(`[10003]`), and works out where cross-origin frames sit from the frame around them (level by level, for a
player that embeds an exercise from a third site), so screen coordinates stay correct.

Controls that submit, grade, finish, continue, delete or pay are marked `(forbidden)` and are refused
by the executor regardless of what the planner asks; the key Enter is not available at all.

## Acting reliably

`src/content/act.ts`, `src/background/cdp.ts`

Pages differ in which events they listen to. Each action therefore has a ladder, and the first method
the page visibly reacts to wins:

- **Click:** the full pointer sequence at the element's centre (on whatever is actually there); a
  direct `click()` when the target is covered; touch events.
- **Type:** native value setter plus `input`/`change` (what React and Vue watch); the browser's
  editing command; per-key `keydown`/`beforeinput`/`input`; for rich editors `beforeinput` and paste.
  The field is read back after each method, and one render later, because frameworks that reject a
  change put the old value back.
- **Drag:** HTML5 drag-and-drop events with a real `DataTransfer`; a pointer/mouse drag in small
  steps with a short hold (what Sortable, jQuery UI, dnd-kit and hand-written drags follow); touch.
  The method the element advertises (`draggable`) is tried first.
- **Real input:** if nothing worked, the same action is sent as browser-generated input through the
  Chrome DevTools Protocol (`Input.dispatchMouseEvent`, `Input.insertText`, drag interception for
  native drag-and-drop). Pages that check `event.isTrusted` respond to this. The debugger is attached
  only for that and released at the end of the run.

On Android the equivalents are accessibility gestures: taps; a quick drag for pointer and touch
libraries; Chrome's own long-press drag (hold about one second, then an unhurried move — measured on
the emulator: shorter holds or faster moves are ignored); and typing through the accessibility input
method (Android 13+), which goes through the same path as a keyboard, with the accessibility
"set text" action as the fallback. Because the accessibility tree does not carry colours, a tap is
also verified by comparing coarse pixel samples of the target before and after; a second kind of
press is only tried when nothing changed visibly, since pressing a toggle twice would undo it.
Date and time fields, which Chrome on Android shows as buttons opening the platform's picker
dialog, are filled by operating that dialog through its standard view ids (`Pickers.java`).

## Recovery

- Ignored actions are reported to the planner as "no change", with the methods tried, so it chooses
  another way rather than repeating itself.
- New elements appearing mid-batch cause a re-plan (see above).
- Stale element numbers are re-bound after re-renders.
- After an answer is entered, the page's own reaction is read: the browser's constraint checks, an
  `aria-invalid` field with its message, or an alert next to the field. A complaint turns the result
  amber with the form's words, instead of reporting success.
- When the fast path's ordinary fill does not take (a custom widget), the general mode is started with
  the answer already worked out, so it only has to enter it.
- The AI service is chosen in the settings (`src/shared/apis.ts`). Everything that is not Anthropic's
  format goes through `src/ai/openai.ts`, which drops optional request fields a service rejects
  (effort, structured output, pictures) and remembers what worked.
- With DeepSeek Flash the AI can search the web (DeepSeek's own server-side tool). The request then
  carries today's date, or the model takes recent events for the future and does not look them up. JSON
  mode cannot be combined with search, so an unusable reply is asked again in JSON mode without it.
- A bad API key, an unknown model or an empty account balance stops a run at once with a clear
  message; other failures are counted and the run continues.

## Auto Fill & Submit

`src/background/autopilot.ts`, `src/content/state.ts`

The run modes sit above both engines. Manual is one general-mode pass; Auto Fill is the whole-form
fast path (general mode where it finds nothing); Auto Fill & Submit is a supervisor that treats
each screen as one **episode**:

1. Read the page's own signals (`pageState`): a fingerprint of the question text (feedback,
   errors and button labels left out, digits masked so clocks do not count), whether anything is
   busy (aria-busy, spinners, unvalued progress bars, a loading document), right/wrong feedback,
   rejected fields (aria-invalid with its message, `:user-invalid`, alerts next to fields), network
   or server error messages, and whether the activity says it is over. Frames are merged.
2. Fill ordinary questions the cheap way, then run a general-mode episode with **submitting
   allowed**. The executor marks submit-like controls `(submit)` instead of `(forbidden)`; the
   episode ends the moment one is pressed (or Enter in a field), because everything planned after
   it was decided before its result.
3. Wait until the page settles (not busy, same fingerprint twice), compare before and after and
   classify: advanced, correct, incorrect, invalid, network, loading, unchanged, completed.
4. Turn the outcome into a note for the next episode on the same screen ("after click [13], the
   page said the answer was wrong: 'Incorrect - try again'. Choose a different answer…"), so the
   planner does something different instead of repeating itself.

Safeguards: destructive controls (delete, pay, buy, sign out, leave, reset) are refused in every
mode, by the executor, whatever the planner asks. A screen is submitted again only after an outcome
that calls for it; a submission still loading when the wait ends stops the run ("ambiguous", never
resubmitted). Attempts per screen (Retries, default 3), screens per run (60) and rounds are
bounded; leaving the starting origin stops the run. Pause and stop are checked before every look,
every action and every turn; the policy is reset to "no submitting" when a run ends, however it
ends.

**Learning.** Per site, the executor remembers input methods that were not a ladder's first
choice but worked (touch instead of mouse, a pointer drag instead of native drag and drop) and tries
them first next time; actions that needed real input and submit controls that only worked after
retries are kept as short notes given to the planner. Nothing site-specific is coded.

**Word games.** Pages built like krillion.io - a prompt, one answer box, a send control, a verdict -
are recognised by shape (`content/quickbox.ts`): exactly one answer box (chat, search and personal
fields excluded), nothing else to answer, and game signs (a category prompt such as "Name a…" or a
running clock). One request returns a ranked list of answers; a rejected answer is followed by the
next at once, nothing is sent twice, and turn-based games (the box closes and reopens) are played
turn after turn. krillion.io's daily dive and Puffer Party keep their exact modules
(`krillion.ts`, `party.ts`), which read the games' own markup; Puffer Party is played on
the player's turns in Auto Fill & Submit and only suggested in Auto Fill.

## Research notes

Approaches reviewed and what was taken from them:

- **Accessibility-tree agents with numbered elements** (browser-use, Playwright MCP's ARIA snapshots,
  the Mind2Web/WebArena line of work): the outline format, stable element references, and
  re-planning when the page changes under a batch of actions.
- **Set-of-marks prompting** (Yang et al., 2023; used by WebVoyager): numbers drawn on the screenshot
  matching the outline, so vision and structure can be combined.
- **Vision-first computer-use agents** (Anthropic computer use, SeeAct, Skyvern): coordinates as a
  fallback when an exercise has no addressable elements (canvas, unlabeled drag handles), and
  judging unverifiable actions from the next screenshot.
- **Trusted input via CDP** (Puppeteer and Playwright's input model): browser-generated events and
  drag interception when synthetic events are ignored.
- **Accessibility services on Android** (Switch Access, TalkBack, test frameworks): gesture
  continuation for press-hold-move, the accessibility input method for typing.

- **Self-correcting agents** (Reflexion, the "verify then retry with feedback" loops of WebArena
  and OSWorld agents, Skyvern's validation step): outcomes are judged from the page, not assumed
  from the action; failures are turned into a short verbal note for the next attempt; attempts are
  bounded. Taken without a separate critic model call, since the page's own feedback is usually
  explicit.
- **Test automation's waiting model** (Playwright auto-waiting, Cypress retry-ability): settle on
  "not busy and stable" instead of fixed sleeps, and treat a still-busy page after a submission as
  unknown rather than failed.
- **Learning interaction strategies** (Agent Workflow Memory, Synapse trajectories as exemplars):
  kept deliberately small - per-site preferred input methods and a few notes - rather than storing
  trajectories, which are large and go stale.

Considered and not used: OCR of the screenshot (the accessibility tree plus a vision model is more
accurate), driving everything through CDP from the start (it shows a warning bar on every use and is
not needed for most pages), and per-site adapters for the general mode (they do not generalise).

## Testing

- `tests/*.test.ts` — unit tests (jsdom): detection, the executor's ladders, the loop's recovery
  logic, the planner protocol.
- `test-pages/lab/` — 21 exercise pages (plus a player page used by one of them) built to reproduce real failure modes: a question far from its
  field with a countdown (like krillion.io), web components, key-event-only fields, a rich editor with
  its own model, native and pointer-capture drag and drop, SortableJS and jQuery UI ordering,
  click-to-pair and connect-the-dots matching, a custom dropdown and chips, a canvas, options that
  only accept trusted events, a step that appears after the first answer, touch-only dragging, a
  submit guard, exercises embedded from another origin (also two levels deep), date and time
  fields, and a form that rejects an answer. Each page reports its own solved state.
- `tests/e2e/run.mjs` — loads the real extension into Chrome for Testing and runs each page through
  the same entry point as a shortcut. `tests/e2e/android.mjs` does the same with the helper on an
  Android emulator, driving Chrome there.
- Planners: a scripted planner (`tests/e2e/mock-claude.mjs`) that solves each page from its outline
  makes the runs deterministic and free. In bridge mode the requests are written to files and
  answered by a separate model instance that sees only what Claude would see (outline, screenshot,
  history), which tests that the outlines and prompts are sufficient for a real model.
