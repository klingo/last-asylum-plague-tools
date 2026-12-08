/** UTC days: the tool's dates are `YYYY-MM-DD` strings, compared and counted as whole days. */
const DAY_MS = 86_400_000;

/** The number of the UTC day a `YYYY-MM-DD` date is (whole days since 1970-01-01). */
export const dayNumber = (date) => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
