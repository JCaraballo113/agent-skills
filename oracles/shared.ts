/**
 * Helpers the plugin's generated tests share: recording what the plugin
 * returned or that it threw, and the sources the rules are taken from.
 */
import { violation } from '@tanstack/oracles'
import type { Observation, Verdict } from '@tanstack/oracles'

export type Observe = (checkpoint: string, value: unknown) => void

export const CRASH = 'crash'

/** Records what the plugin returned, or that it threw. */
export async function observing(observe: Observe, checkpoint: string, work: () => Promise<unknown>): Promise<void> {
  try {
    observe(checkpoint, await work())
  } catch (error) {
    observe(CRASH, String(error))
  }
}

export function crashed(observations: readonly Observation[], law: string): Verdict | undefined {
  const thrown = observations.find(observation => observation.checkpoint === CRASH)

  return thrown === undefined ? undefined : violation(CRASH, `the plugin threw: ${String(thrown.value)}`, law)
}

export function seen<T>(observations: readonly Observation[], checkpoint: string): T[] {
  return (observations.find(observation => observation.checkpoint === checkpoint)?.value ?? []) as T[]
}

export const SKILL = 'skills/receipts/SKILL.md'
export const GOAL_DECISION =
  'Decision by John Caraballo (GitHub JCaraballo113), 2026-12-07: the plugin must make sure Claude cannot make confidently wrong statements about code, and that goal is to be a law'
