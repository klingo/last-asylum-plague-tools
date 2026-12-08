// When a daily job runs next (pure, no DOM). The times are UTC, `HH:MM`, as the Worker gives them.

/** The first of the `times` after `now`, as a Date. */
export function nextRun(times, now) {
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const moments = [0, 1].flatMap((day) =>
        times.map((time) => {
            const [hours, minutes] = time.split(':').map(Number);
            return midnight + day * 86_400_000 + hours * 3_600_000 + minutes * 60_000;
        }),
    );
    return new Date(Math.min(...moments.filter((moment) => moment > now.getTime())));
}
