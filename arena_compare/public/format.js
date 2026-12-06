// How the page writes numbers, signs, stars and picture links (pure, no DOM: test/page.test.js imports it in Node).
// One number style in every language: apostrophe thousands, point decimals (20'000, 189.6M, 12.5).

/** A whole number with apostrophe thousands: 94'150'367. */
export function fmt(value) {
    return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** A might short: 189.6M, 1.25B, 3.4K; an em dash for none. */
export function fmtPower(value) {
    if (value === null || value === undefined) return '—';
    const abs = Math.abs(value);
    if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
    return String(Math.round(value));
}

/** A change with its sign: +1'234, −5 (a real minus sign), 0. */
export function signed(value, short = false) {
    const text = short ? fmtPower(Math.abs(value)) : fmt(Math.abs(value));
    return value > 0 ? `+${text}` : value < 0 ? `−${text}` : '0';
}

/** A hero's stars as the game shows them: the tracker counts in fifths (50 = 10 stars). */
export function stars(value) {
    const n = value / 5;
    return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** The tier and level a `gearScore` (tier * 1000 + level) stands for. */
export function decodeGear(score) {
    return { tier: Math.floor(score / 1000), lv: score % 1000 };
}

/** The gear slots in the game's order (its EquipmentBase table: slot 1 Sword, 2 Armor, 3 Gauntlets, 4 Boots): picture and text names. */
export const GEAR_PIECES = ['sword', 'armor', 'gauntlets', 'boots'];

/** The rarity a gear id's second pair of digits stands for (the game's names: 2 R, 3 SR, 4 SSR, 5 UR), or null for another one. */
export const rarityName = (tier) => ({ 2: 'R', 3: 'SR', 4: 'SSR', 5: 'UR' })[tier] ?? null;

/** The picture of a gear piece of a rarity and slot (1 to 4), or null where there is none. */
export function gearPicture(tier, slot) {
    const name = rarityName(tier);
    return name && GEAR_PIECES[slot - 1] ? `assets/gear/${name.toLowerCase()}_${GEAR_PIECES[slot - 1]}.png` : null;
}

/** The neutral picture of a gear slot (1 to 4), the silhouette of an empty one. */
export const gearSlotPicture = (slot) => (GEAR_PIECES[slot - 1] ? `assets/gear/slots/${GEAR_PIECES[slot - 1]}.png` : null);

/** Whether a value is an https link: the only kind of picture address the page loads (it comes from the tracker's data). */
export function isHttpsUrl(value) {
    return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value);
}

export const TRACKER_SITE = 'https://lastasylumtracker.com';
/** The picture of a player without an avatar link. */
export const DEFAULT_AVATAR = `${TRACKER_SITE}/static/avatars/head_90001.png`;

/** The picture address of a player: their avatar link, else the tracker's default head. Always an https address. */
export function avatarSrc(avatarUrl) {
    if (isHttpsUrl(avatarUrl)) return avatarUrl;
    if (typeof avatarUrl === 'string' && /^\/static\/[\w./-]+$/.test(avatarUrl) && !avatarUrl.includes('..')) return `${TRACKER_SITE}${avatarUrl}`;
    return DEFAULT_AVATAR;
}

/** The player's page on the tracker (null without a valid id). */
export function playerUrl(uid) {
    return /^\d+$/.test(String(uid)) ? `${TRACKER_SITE}/player/${uid}` : null;
}

/** The open player's id from the address's `?player=`, null when it isn't one (only digits are accepted). */
export function openPlayerFrom(search) {
    const value = new URLSearchParams(search).get('player');
    return value && /^\d+$/.test(value) ? value : null;
}
