/**
 * The switch of the cron's scans of the home server (the admin page's, `PUT /api/admin/scans`): the document 'map' / 'cron', `{ off: true }` while the scans are
 * switched off, which is the admin's decision alone (Player Watch's own switch only controls its notifications). On unless it says off; without a key nothing scans either way.
 */
import { getDoc, putDoc } from '../../db.js';

/** Whether the cron scans the home server (about every 10 minutes, whoever looks) or the pages of the home server have to do it themselves. */
export const scansOn = async (env) => (await getDoc(env.DB, 'map', 'cron'))?.off !== true;

/** Switches the cron's scans on or off. */
export const setScans = (env, on) => putDoc(env.DB, 'map', 'cron', { off: !on });
