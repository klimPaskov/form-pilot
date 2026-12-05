# Testing

## Before you start

- **Your Anthropic account needs credit.** During this development cycle every API call was rejected
  with "Your credit balance is too low". Form Pilot now says so in plain words ("Your Anthropic
  account is out of credit"), but nothing will work until credit is added at
  [console.anthropic.com](https://console.anthropic.com/) (Plans & Billing).
- Desktop: replace the extension folder with the new `form-pilot.zip` and reload it in
  `chrome://extensions`. The popup should list all four shortcuts (Alt+Q, Alt+W, Alt+Shift+F,
  Alt+Shift+Q) with none in red. The whole-form shortcut moved from Alt+Shift+W to Alt+Shift+F,
  because Chrome refuses Alt+Shift+W as a default. If you had set a key for it yourself, check
  which one the popup shows.
- Android: install the new `form-pilot-helper.apk` over the old one. Settings and key are kept. If the
  accessibility switch turned itself off, turn it on again from the app's button.

## Checklist (about 20 minutes)

Desktop (Chrome):

1. [ ] Google Form, ordinary questions: Alt+Q on one question, Alt+W on a whole page, Alt+Shift+F on a
   multi-page form. Same as before; nothing is submitted.
2. [ ] krillion.io daily dive, "Play by itself" (popup > Site settings) off: Alt+Q types an uncommon guess
   and the dot lists alternatives; nothing is sent. Then switch the setting on and press DESCEND:
   guesses go out by themselves, a rejected one is followed at once by the next, and the dot ends
   with the tier and points (e.g. "Deep Cut, +85 points"). Then switch on "Play the whole dive" too
   (Unlimited is good for this): press BEGIN only; every prompt is played and moved on from by
   itself, to the end. You should never need to press DIVE, and no guess should go out twice.
3. [ ] A drag-and-drop or matching exercise (Wordwall, LearningApps, Quizlet Match, an H5P "drag the
   words" or "drag and drop" on h5p.org): Alt+Shift+Q. Expect 10-40 seconds; the dot turns green, or
   amber with "Could not confirm everything".
4. [ ] An ordering exercise (put items in order): Alt+Shift+Q.
5. [ ] If a page ignores it, watch for the "Form Pilot started debugging this browser" bar: that is the
   real-input fallback. It should disappear when the run ends.
6. [ ] Press Alt+Shift+Q again during a run: it stops.
7. [ ] A Google Form with a "number" response validation on a short-answer question, where the
   true answer is a word: the dot turns amber with the form's message.

Android (Chrome):

8. [ ] Google Form and Socrative as before (tap / hold / auto mode).
9. [ ] A Google Form with a **date** question: tap the dot. The date picker opens, moves to the
   right year and month, and closes by itself with the date set.
10. [ ] A matching or drag exercise: tap the dot (general mode takes over when there is no ordinary
   question). On pages built with the browser's own drag and drop, each drag takes about 3 seconds
   (long press, then a slow move) — that is expected.
11. [ ] A custom quiz where answers are coloured buttons (Quizizz/Wayground-style): tap the dot.
12. [ ] Tap the dot during a run: it stops.

If something fails, note the site, what the exercise looked like, the dot's colour and the message.

## What was verified during development, and how

There was no access to a physical device or to working API credit. Instead:

| Check | Desktop | Android |
| --- | --- | --- |
| Unit tests (detection, executor ladders, loop recovery, protocol, validation messages, krillion loop and send cycle) | 81 pass | — |
| 25 lab cases, scripted planner, real extension in Chrome for Testing | 25 / 25 | — |
| Same lab exercises on an emulator (Pixel 6, Android 15 / Chrome 124), scripted planner | — | 15 / 15, plus 1 Chrome limitation |
| A separate model (Claude Sonnet) as the planner, seeing only the outline, screenshot and history (bridge mode), two rounds (0.8.0; the cases added in 0.8.1 were run with the scripted planner only) | 21 / 21 | 12 / 12, plus 2 known limitations |
| krillion.io autoplay: lab page under the krillion.io host name that copies the game's send cycle ("…" while sending, typing ignored meanwhile) and clock (`node tests/e2e/krillion.mjs`): rejection → next guess at once, spelling fix confirmed, more guesses fetched mid-prompt, a prompt that times out, whole dive from one BEGIN, no repeats, setting off sends nothing | 9 / 9 | — |
| krillion.io live page, whole dive, the game's /api/submit answered locally after 700 ms (nothing reached the game): all 7 prompts from one BEGIN to the end, spelling fixes confirmed, no guess sent twice | yes (81 s) | — |
| Real Claude end to end | not possible (no credit) | not possible (no credit) |

## Known limitations

- Not run against real Claude in this cycle; Claude's own planning quality on unusual exercises is
  untested. The planner instructions were validated with a stand-in model only.
- Not run on a physical phone in this cycle. Gesture timings were measured on the emulator; real
  phones and newer Chrome versions may differ (Chrome's long-press drag in particular).
- Android: on Chrome 113 (Android 14 emulator) a second native drag-and-drop on the same page does
  not start, even with Android's own `input draganddrop` — a Chrome bug, not fixable from the helper.
- Android: pages that only listen to the mouse cannot be dragged by touch (neither by a person).
- Android emulator (Chrome 124): one screenshot of a page with a canvas came out blank; the same page
  captured normally on Android 14. Probably an emulator graphics quirk, not verified on a phone.
- Android: Chrome 124 does not support touch drag-and-drop for web pages on a phone-sized screen at all
  (Android's own `input draganddrop` fails too). When dragging has no effect, the helper says so and
  the planner switches to tapping pairs where the page allows it.
- Exercises drawn entirely on a canvas, and coordinate-only targets, depend on reading the screenshot;
  they are slower and less certain.
- Android: Google Forms time questions (separate hour and minute boxes) and date-and-time, month and
  week fields are left to you. Plain date and time fields work (tested on the emulator with Android's
  standard pickers; phone makers that replace the picker may differ).
- Android: Chrome on the emulators (113, 124) is older than on a current phone. Whether a current
  Chrome supports touch drag-and-drop for web pages has not been checked.
- krillion.io autoplay is desktop only; on Android the dot answers a prompt like any text question.
  Guess quality (how rare the accepted answers are) has not been measured with real Claude.
- The real-input fallback (desktop) shows Chrome's debugging bar and does not work while DevTools is
  open on that tab.
