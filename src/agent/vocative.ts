/**
 * vocative.ts
 * ---------------------------------------------------------------------------
 * A request that addresses Krisha BY NAME must still be recognised as the
 * request it is.
 *
 * "krisha, please open calculator and do 27*64 on it" is a screen task, not
 * small talk. The greeting words are stripped when the GOAL is built
 * (`extractGoal`), but the intent detectors run on the RAW text, so a leading
 * vocative used to make every screen-task detector miss. The request then fell
 * through to the chat flow, where the model ANSWERED "I'm opening the
 * calculator right now" without ever touching the screen.
 *
 * This module is pure (no I/O, no model) so the planner can use it.
 * ---------------------------------------------------------------------------
 */

/**
 * A leading address to Krisha: "krisha,", "hey krisha,", "ok krisha".
 * The word boundary keeps "krishana" (and any other word that merely starts
 * with "krisha") intact.
 */
const VOCATIVE_RE = /^(?:(?:hey|hi|hello|ok|okay|yo)\s+)?\bkrisha\b\s*[,.:;!?-]?\s*/i;

/**
 * Remove a leading vocative so the request itself can be matched.
 * Returns the text unchanged when there is no vocative.
 */
export function stripVocativePrefix(text: string): string {
  if (typeof text !== 'string') return '';
  return text.replace(VOCATIVE_RE, '').trim();
}
