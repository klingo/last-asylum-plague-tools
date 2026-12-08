// What the Arena Compare page writes in its own way (pure, no DOM); the rest is shell/format.js.
import { TRACKER_SITE, fmt, fmtPower } from '../shell/format.js';

export { DEFAULT_AVATAR, TRACKER_SITE, avatarSrc, fmt, fmtPower, isHttpsUrl } from '../shell/format.js';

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

/** The player's page on the tracker (null without a valid id). */
export function playerUrl(uid) {
    return /^\d+$/.test(String(uid)) ? `${TRACKER_SITE}/player/${uid}` : null;
}

/** The open player's id from the address's `?player=`, null when it isn't one (only digits are accepted). */
export function openPlayerFrom(search) {
    const value = new URLSearchParams(search).get('player');
    return value && /^\d+$/.test(value) ? value : null;
}
