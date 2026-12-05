// The Grain / Timber / Herb share of a target (pure, no DOM: test/page.test.js imports it in Node): three whole
// percentages that always add up to 100, as the three sliders of a card move them.

export const RESOURCES = ['grain', 'timber', 'herb'];

/** What the sliders show for a target without a saved share: an even split. */
export const DEFAULT_RATIO = { grain: 34, timber: 33, herb: 33 };

/**
 * `key` set to `value` (a whole number, 0 to 100); the other two share what is left in proportion to what they had
 * (evenly when both had nothing), whole numbers adding up to 100.
 */
export function rebalance(ratio, key, value) {
    const set = Math.min(100, Math.max(0, Math.round(Number(value))));
    const [first, second] = RESOURCES.filter((name) => name !== key);
    const left = 100 - set;
    const before = ratio[first] + ratio[second];
    const firstShare = before === 0 ? Math.floor(left / 2) : Math.round((ratio[first] * left) / before);
    const next = { [key]: set, [first]: firstShare, [second]: left - firstShare };
    return { grain: next.grain, timber: next.timber, herb: next.herb };
}
