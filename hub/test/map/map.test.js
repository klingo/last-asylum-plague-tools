import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_KID, OVERDUE_REREAD_MS, REREAD_MIN_MS, parseKid, viewDueAt } from '../../src/tools/map/map.js';

test('parseKid takes a whole server number of 1 to 9999 and nothing else', () => {
    assert.deepEqual(['127', ' 5 ', 127, '9999'].map(parseKid), [127, 5, 127, 9999]);
    for (const bad of ['', '0', '10000', '-1', '1.5', '12a', 'abc', '1e2', null, undefined, '１２７']) {
        assert.equal(parseKid(bad), null, String(bad));
    }
    assert.equal(MAX_KID, 9999);
});

test('a view is due when a newer map can exist: the scan plus ten minutes by the map clock, never under the tracker reuse', () => {
    const view = (age, scanAt = 1_000_000) => ({ scanAt, serverMs: scanAt === null ? 0 : scanAt + age });
    const due = (age) => viewDueAt(view(age), 5_000);
    assert.equal(due(60_000) - 5_000, 540_000);
    assert.equal(due(0) - 5_000, 600_000);
    assert.equal(due(595_000) - 5_000, REREAD_MIN_MS); // 9:55 old: the tracker's 30 s, not 5 s
    assert.equal(due(599_000) - 5_000, REREAD_MIN_MS);
    assert.equal(due(600_000) - 5_000, OVERDUE_REREAD_MS); // already older: asked again every minute
    assert.equal(due(3_600_000) - 5_000, OVERDUE_REREAD_MS);
    assert.equal(viewDueAt(view(0, null), 5_000) - 5_000, 300_000); // no scan time: five minutes from the read
});
