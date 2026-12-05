// Protocol of the general ("agent") mode, shared by the page module, the background worker and the
// AI provider. The Android helper speaks the same protocol (see android/.../Agent.java).

import type { Confidence } from './types';

/** What is on screen: an outline in reading order whose `[n]` lines are elements that can be acted on. */
export interface Observation {
  url: string;
  title: string;
  /** Size of the screenshot / coordinate space, in pixels. */
  width: number;
  height: number;
  outline: string;
  /** Number of actionable elements in the outline. */
  count: number;
}

export type Verb = 'click' | 'type' | 'select' | 'drag' | 'key' | 'scroll' | 'wait';

/** One step. Unused numbers are 0 and unused text is "" (keeps the JSON schema flat and strict). */
export interface Action {
  do: Verb;
  ref: number;
  to: number;
  text: string;
  x: number;
  y: number;
  x2: number;
  y2: number;
}

export interface Plan {
  status: 'act' | 'done' | 'blocked';
  note: string;
  confidence: Confidence;
  /** True when the actions complete the task and need no further look, provided they all take effect. */
  final: boolean;
  actions: Action[];
}

/** A request for real (browser-generated) input, in viewport CSS pixels of the top frame. */
export interface Trusted {
  kind: 'click' | 'type' | 'drag' | 'key';
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  text?: string;
}

export interface ActResult {
  /** The action was carried out (false: refused or impossible). */
  ok: boolean;
  /** The page visibly reacted. */
  changed: boolean;
  /** Which input method ended up being used. */
  method: string;
  detail: string;
  /** Set when every synthetic method left the page unchanged: what to retry with real input. */
  trusted?: Trusted;
  /** The effect cannot be seen in the page structure (canvas): judge from the next screenshot. */
  unverifiable?: boolean;
  /** Elements that appeared because of this action; the rest of a planned batch is then stale. */
  appeared?: string[];
  /** The action pressed a submit-like control or Enter (Auto Fill & Submit only). */
  submitted?: boolean;
}

export const NO_ACTION: Action = { do: 'wait', ref: 0, to: 0, text: '', x: 0, y: 0, x2: 0, y2: 0 };
