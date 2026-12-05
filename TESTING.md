# Testing

## Before you start

- **Your Anthropic account needs credit.** During this development cycle every API call was rejected
  with "Your credit balance is too low". Form Pilot now says so in plain words ("Your Anthropic
  account is out of credit"), but nothing will work until credit is added at
  [console.anthropic.com](https://console.anthropic.com/) (Plans & Billing).
- Desktop: replace the extension folder with the new `form-pilot.zip` and reload it in
  `chrome://extensions`. The popup now starts with **Run mode** (Manual / Auto Fill / Auto Fill &
  Submit) and Start, Pause, Stop. Alt+Shift+Q starts the chosen mode (in Manual it is the general
  mode, as before).
- The krillion.io switches "Play by itself" and "Play the whole dive" are gone: choose **Auto Fill &
  Submit** in the popup instead.
- Android: unchanged in this release.

## Checklist (about 20 minutes)

Desktop (Chrome):

1. [ ] Google Form, ordinary questions: Alt+Q on one question, Alt+W on a whole page, Alt+Shift+F on a
   multi-page form. Same as before; nothing is submitted.
2. [ ] krillion.io daily dive: Alt+Q types an uncommon guess and the dot lists alternatives; nothing is
   sent. Then choose **Auto Fill & Submit** and press Start (or Alt+Shift+Q), then BEGIN: every
   prompt is played and moved on from by itself, to the end; a rejected guess is followed at once
   by the next. Press ❚❚ on the dot mid-dive: nothing more is sent until ▶. No guess goes out twice.
2b. [ ] Puffer Party: choose Auto Fill & Submit, open the table and press Start. Your turns are
   played; the others' are left alone. With Auto Fill the dot only suggests answers.
2c. [ ] A practice quiz that shows "Correct/Incorrect" and a Next button (e.g. a practice set on a
   learning site, an H5P "question set" on h5p.org): Auto Fill & Submit. It should answer, check,
   read the feedback, change a wrong answer if a retry is offered, press Next, and stop at the
   results screen with a summary ("4 screens, 9 submitted - 4 right, 1 wrong").
2d. [ ] A word game that is not krillion (a prompt like "Name a…", one box, a button): Auto Fill &
   Submit should keep answering prompt after prompt.
2e. [ ] A multi-page form with Auto Fill: every page filled, Submit not pressed. The same with Auto
   Fill & Submit on a form you are happy to send (your own test Google Form): it submits once and
   stops at "Your response has been recorded".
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
| 0.9.0 run modes, scripted planner, real extension in Chrome for Testing: practice quiz (feedback, a wrong first answer that must be changed, a lost click, a slow check with a spinner, a network error, a "Delete my progress" trap), a two-page form with a rejected field (fixed after the form's message, then submitted once), Auto Fill on the same form (nothing submitted), a generic word game (rejection, next answer, three prompts, game over), Manual | 5 / 5 (30 / 30 with the earlier cases) | — |
| 0.9.0 krillion.io lab copy under the krillion.io host name: Auto Fill & Submit paused before BEGIN (nothing sent), resumed (whole dive), stopped mid-dive, Auto Fill and Alt+Q type only; Puffer Party lab table: all turns played, nothing already said is sent | 11 / 11 | — |
| 0.9.0 run modes with a separate model as the planner (bridge mode): practice quiz, two-page form with Auto Fill & Submit, the same form with Auto Fill. After that run, notes about a screen were changed to carry only the latest result, and the pre-filled hint now says to go straight to submitting | 3 / 3 | — |
| 0.9.0, real Claude as the planner (`run.mjs --live`), real extension in Chrome for Testing: every lab case, including the practice quiz (4 / 4 right, no duplicate submission, the trap left alone), the two-page form with Auto Fill & Submit and with Auto Fill, and the word game. The rejected-field case is left out of live runs: it needs a planted wrong answer, and Claude answers it correctly | 29 / 29 | — |
| Unit tests incl. the autopilot's outcome handling (moved on, right/wrong, rejected field, network error, still loading, nothing happened, retry limit, leaving the site, stop), page-state reading, submit policy, Puffer Party gate, word-game driver | 107 pass | — |
| Puffer Party markup read on the live site (seats, your seat, turn, SEND, verdict) | yes | — |
| Real Claude end to end | not possible (no credit) | not possible (no credit) |

## Known limitations

- Auto Fill & Submit, the word-game driver and Puffer Party have not been run with real Claude or on
  live third-party quizzes (no API credit); they were tested on lab pages that reproduce those
  sites' behaviour, with a scripted planner (and a separate model as planner, see above).
- Auto Fill & Submit recognises right/wrong feedback, errors and the end of an activity from common
  wording and markup ("Correct", "Incorrect", role=alert, "You scored", "Quiz complete"…). A site
  that shows these only as colours or icons is still handled, but less precisely: the next screen
  shot shows it to the planner.
- Puffer Party: whether the game accepts Form Pilot's typing at speed on a busy table, and how it
  reacts to automated play, has not been tested live (only the page structure was read).
- The run modes are desktop only.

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
