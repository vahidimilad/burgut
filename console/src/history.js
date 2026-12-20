/** Averages at four sizes of step. Each reading is added to all four, and each size is kept only as long as a page shows it. */
const HOUR = 3600, DAY = 24 * HOUR;
export const STEPS = [{ step: 60, keep: 3 * HOUR }, { step: 600, keep: 2 * DAY }, { step: HOUR, keep: 8 * DAY }, { step: 6 * HOUR, keep: 31 * DAY }];
const RANGES = { hour: [60, HOUR], day: [600, DAY], week: [HOUR, 7 * DAY], month: [6 * HOUR, 30 * DAY] };

/** The step and the start of a range a page asks for, or null. */
export function rangeOf(name, now) {
  if (!Object.hasOwn(RANGES, name)) return null;
  const [step, length] = RANGES[name], last = Math.floor(now / 1000 / step) * step;
  return { step, from: last - length + step, to: last };
}
export const slots = (now) => STEPS.map(({ step }) => ({ step, at: Math.floor(now / 1000 / step) * step }));
export function tidyHistory(store, table, now) {
  for (const { step, keep } of STEPS) store.run(`DELETE FROM ${table} WHERE step = ? AND at < ?`, step, Math.floor(now / 1000) - keep);
}
