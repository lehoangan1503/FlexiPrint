/**
 * How far a wait looks (percent), shared by the photo dialog's bar (magic-loader.ts) and the running cards (tasks.ts).
 *
 * 2027-01-02 (asked: the bar stood at ~50 % and then jumped to 100 %): it was drawn for a 90 s wait while a picture now
 * takes ~20 s. The server says how long this one should take (CtPhotoTask.expect, learnt from the last pictures of the
 * route drawing it), and says it again when another route takes over; the bar goes on from where it is, never back.
 */

/** Shown when the expected time is up, and the most ever shown before the picture is there. */
export const AT_EXPECT = 90;
export const HOLD = 98;

const KEY = "flexi2:expect";
const FIRST_GUESS = 25;

/** `sec` seconds into a leg that began at `from` % and should reach 90 % after `span` seconds. */
export function progressAt(from: number, span: number, sec: number): number {
  const x = Math.max(0, sec) / Math.max(1, span);
  // Started near the top already: only creeping is left.
  if (from >= AT_EXPECT) return HOLD - (HOLD - from) * Math.exp(-x);
  // Nearly even, a little faster at the start; later than expected, slower and slower under HOLD.
  if (x <= 1) return from + (AT_EXPECT - from) * x * (1.25 - 0.25 * x);
  return HOLD - (HOLD - AT_EXPECT) * Math.exp(-3 * (x - 1));
}

/** The wait before the server said anything (the upload): what it was last time in this browser. */
export function lastExpect(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v >= 5 && v <= 180 ? v : FIRST_GUESS;
  } catch {
    return FIRST_GUESS;
  }
}

export function rememberExpect(seconds: number): void {
  try {
    localStorage.setItem(KEY, String(Math.round(seconds)));
  } catch {
    // Private mode: the first guess next time.
  }
}
