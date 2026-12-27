/**
 * The update box of a page that `follow`s the cron's scans (the Territory Plan: public/shell/map-update.js and map-countdown.js): the countdown, the spinning wheel
 * when it is over, how often the Worker is asked, the reload of the map, and what ends the wheel. The box runs on a stand-in DOM just big enough for it, with mocked
 * timers and a `fetch` that answers what the test says.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { OVERDUE, countdownOf } from '../../public/shell/map-countdown.js';

/** An element: what `h`, `s` and the box use of one. */
function element(tag) {
    const classes = new Set();
    const node = { tag, children: [], parentNode: null, attached: 0, attrs: {}, hidden: false, className: '', textContent: '', disabled: false };
    node.classList = { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) };
    node.remove = () => {
        if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((kid) => kid !== node);
        node.parentNode = null;
    };
    node.append = (...kids) => {
        for (const kid of kids) {
            if (typeof kid === 'string') {
                node.children.push(kid);
                continue;
            }
            kid.remove();
            kid.parentNode = node;
            kid.attached++; // how often it was put into a page: a node taken out and put back again restarts its CSS animation
            node.children.push(kid);
        }
    };
    node.replaceChildren = (...kids) => {
        for (const kid of node.children) if (typeof kid !== 'string') kid.parentNode = null;
        node.children = [];
        node.append(...kids);
    };
    node.setAttribute = (name, value) => {
        node.attrs[name] = value;
    };
    node.addEventListener = () => {};
    return node;
}

globalThis.document = { hidden: false, createElement: element, createElementNS: (namespace, tag) => element(tag) };
const { createMapUpdate } = await import('../../public/shell/map-update.js');

/** The Worker's answer to `GET /api/map/update` for a visitor without the action password and a cron that scans (`nextAutoSec` in seconds). */
const answer = (patch = {}) => ({ kid: 127, job: null, cooldownSec: 0, problem: null, budgetUsed: false, doneAt: 1000, nextAutoSec: 0, behindHome: false, manual: false, auto: false, ...patch });

let reply; // what the next polls answer: a function of the call number
let calls;
let reloads;
let freshLeft;
let waiting;
let box;
let update;

/** Lets the pending promises run (a poll's `await`s) and moves the clock on in seconds, one at a time as the page's own timer does. */
async function advance(seconds) {
    for (let s = 0; s < seconds; s++) {
        mock.timers.tick(1000);
        for (let i = 0; i < 20; i++) await Promise.resolve();
    }
}
/** What the ring shows: its class (`ring state-<state>`). */
const ring = () => box.children[0]?.className;

beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
    calls = [];
    reloads = [];
    freshLeft = 0;
    waiting = false;
    reply = () => answer();
    globalThis.fetch = async (path) => {
        calls.push(path);
        return { status: 200, json: async () => reply(calls.length) };
    };
    box = element('section');
    update = createMapUpdate({ box, t: (key) => key, kid: () => 127, freshLeft: () => freshLeft, reload: async (kid) => (reloads.push(kid), true), waiting: () => waiting, follow: true });
});

afterEach(() => {
    update.stop();
    mock.timers.reset();
    delete globalThis.fetch;
});

test('a visitor without the action password follows the cron: auto=0, a countdown, then the wheel and a poll every ten seconds', async () => {
    reply = (n) => answer({ nextAutoSec: n === 1 ? 120 : 0 });
    await update.load();
    assert.match(calls[0], /^\/api\/map\/update\?kid=127&auto=0$/); // the map tool's route, not the caravans'
    assert.equal(ring(), 'ring state-counting'); // `auto: false` doesn't end the polling or the ring here
    await advance(100);
    assert.equal(calls.length, 1); // until the countdown's end nothing is asked
    await advance(21);
    assert.equal(calls.length, 2);
    assert.equal(ring(), 'ring state-updating');
    await advance(10);
    assert.equal(calls.length, 3);
    await advance(10);
    assert.equal(calls.length, 4);
});

test('the ring is put into the page once: a poll draws what is beside it anew, not the ring, or its spinning wheel would start over every ten seconds', async () => {
    reply = (n) => answer({ nextAutoSec: n === 1 ? 5 : 0 });
    await update.load();
    const wheel = box.children[0];
    await advance(30);
    assert.ok(calls.length >= 3);
    assert.equal(ring(), 'ring state-updating');
    assert.equal(box.children[0], wheel);
    assert.equal(wheel.attached, 1);
});

test('when a scan has ended since the map was loaded, the map is loaded again', async () => {
    let done = 1000;
    reply = () => answer({ doneAt: done });
    await update.load();
    assert.deepEqual(reloads, []); // the first reading says what the map was loaded for
    done = 2000;
    await advance(11);
    assert.deepEqual(reloads, [127]);
});

test('a map that lags behind a finished scan keeps the wheel turning while the countdown would already run', async () => {
    reply = () => answer({ nextAutoSec: 580 });
    waiting = true;
    await update.load();
    assert.equal(ring(), 'ring state-updating');
    await advance(10);
    assert.equal(calls.length, 2); // ten seconds, not the countdown's end
    waiting = false;
    await advance(1);
    assert.equal(ring(), 'ring state-counting');
});

test('a map that does not come for five minutes stops the wheel and the quick polls; a new map starts the countdown again', async () => {
    await update.load();
    await advance(295);
    assert.equal(ring(), 'ring state-updating');
    await advance(15);
    assert.equal(ring(), 'ring state-overdue');
    const before = calls.length;
    await advance(40);
    assert.equal(calls.length, before); // a minute between the polls now, not ten seconds
    reply = () => answer({ nextAutoSec: 590 });
    await advance(15); // the next poll (the minute's end) finds the cron has scanned again
    assert.equal(ring(), 'ring state-counting');
});

test('where the cron can\'t scan (`manual`) a visitor without the action password sees no box and is not polled again; the action password keeps it', async () => {
    reply = () => answer({ manual: true });
    await update.load();
    assert.equal(box.classList.contains('link-only'), true);
    await advance(120);
    await update.load();
    assert.equal(calls.length, 1);
    update.reset();
    reply = () => answer({ manual: true, auto: true, nextAutoSec: null });
    await update.load();
    assert.equal(box.classList.contains('link-only'), false);
    assert.equal(ring(), 'ring state-manual');
    await advance(30);
    assert.equal(calls.length, 3); // slowly: nothing is made by itself
});

test('countdownOf with the spinner: a scan that goes and a countdown that is over are one wheel; outage, budget and manual stay as they are', () => {
    const idle = { job: null, cooldownSec: 0, problem: null, budgetUsed: false, nextAutoSec: 150, behindHome: false, manual: false };
    const spinner = { spinner: true };
    assert.equal(countdownOf(idle, 0, 0, spinner).state, 'counting');
    const over = countdownOf({ ...idle, nextAutoSec: 0 }, 0, 0, spinner);
    assert.deepEqual([over.state, over.main, over.caption, over.due], ['updating', '', 'update.ring_updating', true]);
    const running = { ...idle, job: { status: 'scanning', progressPct: 40, queuePosition: null, etaSec: 10 } };
    const queued = { ...idle, job: { status: 'queued', progressPct: 0, queuePosition: 2, etaSec: 30 } };
    for (const going of [running, queued]) assert.deepEqual([countdownOf(going, 600, 0, spinner).state, countdownOf(going, 600, 0, spinner).due], ['updating', undefined]); // a scan that goes is not "due": it is being made
    assert.equal(countdownOf(idle, 0, 0, { spinner: true, waiting: true }).due, true);
    assert.equal(countdownOf({ ...idle, problem: 'game_outage' }, 0, 0, { spinner: true, waiting: true }).state, 'outage');
    assert.equal(countdownOf({ ...idle, budgetUsed: true }, 0, 0, spinner).state, 'budget');
    assert.equal(countdownOf({ ...idle, manual: true, nextAutoSec: null }, 0, 0, spinner).state, 'manual');
    assert.equal(countdownOf({ ...idle, nextAutoSec: 0 }, 0, 0).state, 'starting'); // without the spinner nothing changes
    assert.deepEqual([OVERDUE.state, OVERDUE.caption], ['overdue', 'update.ring_overdue']);
});
