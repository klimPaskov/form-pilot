// The general mode's control loop: observe -> plan -> act -> verify, repeated until the planner says
// the task is done or the step budget runs out. Kept free of chrome.* so it can be unit-tested.

import type { PlanInput } from '../ai/agent-prompt';
import type { ImageInput } from '../ai/provider';
import type { ActResult, Action, Observation, Plan, Trusted } from '../shared/agent';
import type { Confidence } from '../shared/types';

/** Everything the loop needs from the page and the browser. */
export interface AgentIO {
  /** Reads the screen and draws the numbered marks. */
  observe(): Promise<Observation>;
  /** Screenshot of what observe() described (marks included), or null when unavailable. */
  shot(obs: Observation): Promise<ImageInput | null>;
  unmark(): Promise<void>;
  perform(action: Action): Promise<ActResult>;
  /** Sends real, browser-generated input. Throws when that is not possible. */
  trusted(t: Trusted): Promise<void>;
  /** Whether the page changed since the last perform(). */
  changed(): Promise<boolean>;
  /** Called once at the end (releases the debugger, removes marks). */
  finish(): Promise<void>;
}

export interface AgentOptions {
  plan(input: PlanInput, image: ImageInput | null): Promise<Plan>;
  cancelled(): boolean;
  progress(text: string): void;
  /** May real input be used when the page ignores synthetic events? */
  allowTrusted: boolean;
  useScreenshots: boolean;
  hint?: string;
  surface?: PlanInput['surface'];
  /** Auto Fill & Submit: submit-like controls may be pressed; the episode ends right after one is. */
  submit?: boolean;
  /** Awaited before every look and action: holds the loop while the run is paused. */
  gate?: () => Promise<void>;
  /** Called for every action that took effect, with the method that worked (to learn from). */
  learn?: (action: Action, result: ActResult) => void;
}

export interface AgentReport {
  /** The planner considers the task complete and every action took effect. */
  done: boolean;
  blocked: boolean;
  /** Nothing on the screen to work with. */
  empty: boolean;
  acted: number;
  failed: number;
  steps: number;
  note: string;
  confidence: Confidence;
  /** A submit-like control was pressed (Auto Fill & Submit); its effect is for the caller to check. */
  submitted: boolean;
  /** What was pressed to submit, e.g. 'click [12]'. */
  submitAction: string;
  /** Every action and its outcome, for the next episode's history. */
  history: string[];
}

export const MAX_STEPS = 6;
export const MAX_ACTIONS = 16;
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function describe(a: Action): string {
  const at = a.ref ? `[${a.ref}]` : `(${a.x},${a.y})`;
  switch (a.do) {
    case 'drag':
      return `drag ${at} to ${a.to ? `[${a.to}]` : `(${a.x2},${a.y2})`}`;
    case 'type':
    case 'select':
      return `${a.do} "${a.text.slice(0, 40)}" in ${at}`;
    case 'key':
      return `key ${a.text}${a.ref ? ` on ${at}` : ''}`;
    case 'scroll':
      return `scroll ${a.y}`;
    case 'wait':
      return 'wait';
    default:
      return `click ${at}`;
  }
}

function outcome(r: ActResult): string {
  if (!r.ok) return `not done - ${r.detail}`;
  if (r.changed) return `ok (${r.method})`;
  if (r.unverifiable) return 'sent; its effect is not visible in the page structure - judge from the screenshot';
  return `no change - ${r.detail || 'the page did not react'}`;
}

export async function runAgent(io: AgentIO, opts: AgentOptions): Promise<AgentReport> {
  const history: string[] = [];
  const report: AgentReport = { done: false, blocked: false, empty: false, acted: 0, failed: 0, steps: 0, note: '', confidence: 'medium', submitted: false, submitAction: '', history };
  try {
    for (let step = 1; step <= MAX_STEPS && !opts.cancelled(); step++) {
      await opts.gate?.();
      if (opts.cancelled()) break;
      const obs = await io.observe();
      const image = opts.useScreenshots ? await io.shot(obs).catch(() => null) : null;
      await io.unmark();
      if (!obs.count && !image) {
        report.empty = true;
        break;
      }
      report.steps = step;
      opts.progress(step === 1 ? 'Reading the screen' : `Checking, step ${step}`);
      const plan = await opts.plan(
        {
          surface: opts.surface ?? 'web page',
          title: obs.title,
          url: obs.url,
          width: obs.width,
          height: obs.height,
          outline: obs.outline,
          history,
          hint: opts.hint,
          hasImage: !!image,
          submit: !!opts.submit,
        },
        image,
      );
      report.note = plan.note || report.note;
      report.confidence = plan.confidence;
      if (plan.status === 'blocked') {
        report.blocked = true;
        break;
      }
      if (plan.status === 'done' || !plan.actions.length) {
        // "Nothing to do" on the first look is not an accomplishment; after acting, it is the confirmation.
        report.done = report.acted > 0 || plan.status === 'done';
        report.empty = report.acted === 0 && !obs.count;
        break;
      }

      let allTookEffect = true;
      const actions = plan.actions.slice(0, MAX_ACTIONS);
      for (let i = 0; i < actions.length && !opts.cancelled(); i++) {
        await opts.gate?.();
        if (opts.cancelled()) break;
        opts.progress(`Step ${step}: action ${i + 1} of ${actions.length}`);
        let result = await io.perform(actions[i]);
        if (result.ok && !result.changed && result.trusted && opts.allowTrusted) {
          try {
            await io.trusted(result.trusted);
            result = { ...result, changed: await io.changed(), method: 'real input', detail: 'the page did not react to real input either' };
          } catch (e) {
            result = { ...result, detail: `${result.detail}; real input unavailable (${e instanceof Error ? e.message : e})`.slice(0, 160) };
          }
        }
        history.push(`${describe(actions[i])}: ${outcome(result)}`);
        if (result.changed) opts.learn?.(actions[i], result);
        if (result.submitted) {
          // Whatever was planned after a submission was decided before its result: stop here and
          // let the caller read what the page says (next question, feedback, an error).
          if (result.changed) report.acted++;
          report.submitted = true;
          report.submitAction = describe(actions[i]);
          return report;
        }
        if (result.appeared?.length && i < actions.length - 1) {
          // Something new is on screen (an open dropdown, a revealed question): the remaining planned
          // actions were decided without it and may now land on the wrong thing.
          history.push(`the screen changed (new: ${result.appeared.join(', ')}); the remaining ${actions.length - 1 - i} planned action(s) were not carried out - decide them again`);
          if (result.changed) report.acted++;
          allTookEffect = false;
          break;
        }
        if (result.changed) report.acted++;
        else {
          if (!result.unverifiable) report.failed++;
          allTookEffect = false;
        }
        await pause(120); // let the page settle between actions
      }
      if (plan.final && allTookEffect) {
        report.done = true;
        break;
      }
      await pause(350);
    }
  } finally {
    await io.finish().catch(() => {});
  }
  return report;
}

export function agentSummary(r: AgentReport, cancelled: boolean): string {
  if (r.empty) return 'Nothing to answer was found on this screen';
  if (r.blocked) return r.note || 'This could not be done here';
  const tail = cancelled ? ' Stopped by you.' : r.done ? '' : ' Could not confirm everything - please check.';
  return `${r.note || `Carried out ${r.acted} action${r.acted === 1 ? '' : 's'}`}${tail}`.trim();
}
