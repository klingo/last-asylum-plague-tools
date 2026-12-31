import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STALE_MINUTES, alertLine, allianceLine, chunkLines, formatAge, formatLeft, gatherLine, listChangeLines, moveLine, privateBotLine, renameLine, serverTime, toTelegramHtml, welcomeLines } from '../../src/tools/playerwatch/messages.js';

const NOW = new Date('2026-12-26T12:15:00Z');
const entry = (extra = {}) => ({ nick: 'QueenSirox', tag: 'STBF', x: 537, y: 422, kid: 127, power: 189_599_950, shielded: false, scanAt: NOW.getTime() - 20 * 60_000, ...extra });

test('the alert line is the old one: who, where, power, how old the scan, the server time', () => {
    assert.equal(alertLine(entry(), NOW), '⚔️ **QueenSirox** [STBF] unshielded at **X 537 : Y 422** (K127) · power 189.6M · scan 20 min old · 10:15 ST');
    assert.equal(alertLine(entry({ tag: '', kid: null, scanAt: null, power: null }), NOW), '⚔️ **QueenSirox** unshielded at **X 537 : Y 422** · power ? · scan age unknown · 10:15 ST');
    assert.match(alertLine(entry({ scanAt: NOW.getTime() - STALE_MINUTES * 60_000 }), NOW), /scan 60 min old ⚠️ stale · /);
    assert.doesNotMatch(alertLine(entry({ scanAt: NOW.getTime() - (STALE_MINUTES - 1) * 60_000 }), NOW), /stale/);
});

test('the move line is the old one; the kingdom shows only where it changed', () => {
    assert.equal(moveLine(entry({ nick: 'Vishneria', x: 670, y: 300, shielded: true, scanAt: NOW.getTime() - 12 * 60_000 }), { x: 666, y: 296, kid: 127 }, NOW), '📍🛡️ **Vishneria** [STBF] moved to **X 670 : Y 300** (was **X 666 : Y 296**) · scan 12 min old · 10:15 ST');
    assert.match(moveLine(entry(), { x: 1, y: 2, kid: 127 }, NOW), /^📍⚔️ /);
    assert.match(moveLine(entry({ kid: 128 }), { x: 1, y: 2, kid: 127 }, NOW), /moved to \*\*X 537 : Y 422\*\* \(K128\) \(was \*\*X 1 : Y 2\*\* \(K127\)\)/);
});

test('the rename and alliance lines', () => {
    assert.equal(renameLine(entry({ nick: 'Queen' }), { from: 'QueenSirox' }, NOW), '✏️ **QueenSirox** renamed to **Queen** [STBF] · at **X 537 : Y 422** (K127) · scan 20 min old · 10:15 ST');
    assert.equal(allianceLine(entry({ tag: 'NML' }), { from: 'STBF' }, NOW), '🚪 **QueenSirox** left [STBF] → [NML] · at **X 537 : Y 422** (K127) · scan 20 min old · 10:15 ST');
    assert.match(allianceLine(entry({ tag: '' }), { from: 'STBF' }, NOW), /^🚪 \*\*QueenSirox\*\* left \[STBF\] → no alliance · at /);
    assert.match(allianceLine(entry({ tag: 'NML' }), { from: '' }, NOW), /^🤝 \*\*QueenSirox\*\* joined \[NML\] \(had no alliance\) · at /);
});

test('the gathering line has the emoji of the resource, the field, the place and the time left by the estimate', () => {
    const gather = (extra = {}) => ({ uid: '1', kind: 'herb', type: 'iron', resourceId: 308, level: 8, x: 512, y: 390, amount: 675_000, perHour: 180_000, startedAt: NOW.getTime() - 3_600_000, endsAt: NOW.getTime() + 165 * 60_000, ...extra });
    const view = { kid: 127, scanAt: NOW.getTime() - 3 * 60_000 };
    assert.equal(gatherLine(entry(), gather(), view, NOW), '🌿 **QueenSirox** [STBF] is gathering Herbs (Lv.8) at **X 512 : Y 390** (K127) · ~2 h 45 min left · scan 3 min old · 10:15 ST');
    const named = (kind) => gatherLine(entry(), gather({ kind }), view, NOW).split(' ').slice(0, 1).concat(gatherLine(entry(), gather({ kind }), view, NOW).match(/gathering (\w+)/)[1]);
    assert.deepEqual(['herb', 'grain', 'timber', 'diamond'].map(named), [['🌿', 'Herbs'], ['🌾', 'Grain'], ['🪵', 'Timber'], ['💎', 'Diamonds']]);
    // a kind nobody knows: the pickaxe and the tracker's own word; no estimate, no level, no kingdom
    assert.equal(gatherLine(entry({ tag: '' }), gather({ kind: null, type: 'ore_1', level: null, endsAt: null }), { kid: null, scanAt: null }, NOW), '⛏️ **QueenSirox** is gathering ore\\_1 at **X 512 : Y 390** · time left unknown · scan age unknown · 10:15 ST');
    assert.match(toTelegramHtml(gatherLine(entry(), gather(), view, NOW)), /^🌿 <b>QueenSirox<\/b> \[STBF\] is gathering Herbs/);
});

test('the time left: hours and minutes, minutes, under a minute, days; past the estimate it says so', () => {
    const minutes = (n) => n * 60_000;
    assert.deepEqual([minutes(165), minutes(125), minutes(47), minutes(59.6), 20_000, 0, -5000, minutes(27 * 60)].map(formatLeft), ['~2 h 45 min left', '~2 h 05 min left', '~47 min left', '~1 h 00 min left', 'under 1 min left', 'estimated to be over', 'estimated to be over', '~1 d 3 h left']);
});

test('names are escaped for Discord and turned into bold Telegram HTML without the backslashes', () => {
    const line = alertLine(entry({ nick: 'a_b*c<d>&', tag: 'X_Y' }), NOW);
    assert.match(line, /^⚔️ \*\*a\\_b\\\*c<d\\>&\*\* \[X\\_Y\] unshielded/);
    assert.match(toTelegramHtml(line), /^⚔️ <b>a_b\*c&lt;d&gt;&amp;<\/b> \[X_Y\] unshielded/);
    assert.equal(toTelegramHtml('plain <b> & text'), 'plain &lt;b&gt; &amp; text');
});

test('what changed in the list: players added or removed, the notifications switched off or on; nothing for no change', () => {
    const list = (active, players) => ({ active, players });
    assert.deepEqual(listChangeLines(list(true, { 1: 'Anna' }), list(true, { 1: 'Anna', 2: 'Bob_x' })), ['📋 **Watch list changed**', '+ **Bob\\_x**']);
    assert.deepEqual(listChangeLines(list(true, { 1: 'Anna', 2: 'Bob' }), list(false, { 1: 'Anna' })), ['📋 **Watch list changed**', '⏸ notifications off', '− **Bob**']);
    assert.deepEqual(listChangeLines(list(false, {}), list(true, {})), ['📋 **Watch list changed**', '▶️ notifications on']);
    assert.equal(listChangeLines(list(true, { 1: 'Anna' }), list(true, { 1: 'Renamed label' })), null);
});

test('the greeting, the private bot line, the server time and the ages', () => {
    assert.deepEqual(welcomeLines({ kid: 127, active: true, players: [{ nick: 'Anna', tag: 'STBF' }, { nick: 'Bob', tag: '' }] }).slice(4), ['Watching on K127:', '• **Anna** [STBF]', '• **Bob**']);
    assert.deepEqual(welcomeLines({ kid: 127, active: false, players: [] }).slice(4), ['Watching on K127 (notifications off):', '• nobody yet']);
    assert.match(welcomeLines({ kid: 127, active: true, players: [] })[0], /or starts gathering resources\.$/);
    assert.equal(welcomeLines({ kid: 127, active: true, players: [] })[2], '🌿 herbs · 🌾 grain · 🪵 timber · 💎 diamonds');
    assert.equal(privateBotLine(5), 'Private bot. Your chat id is 5: ask the owner to add it to TELEGRAM_CHAT_ID.');
    assert.equal(serverTime(new Date('2026-12-26T01:30:00Z')), '23:30 ST');
    assert.deepEqual([formatAge(NOW.getTime() - 138 * 60_000, NOW), formatAge(NOW.getTime() - 27 * 3_600_000, NOW), formatAge(null, NOW)], ['138 min', '1 d 3 h', null]);
});

test('lines are cut into messages under Discord\'s limit, never in the middle of a line', () => {
    const line = 'x'.repeat(700);
    assert.deepEqual(chunkLines([line, line, line]).map((m) => m.split('\n').length), [2, 1]);
    assert.deepEqual(chunkLines([]), []);
});
