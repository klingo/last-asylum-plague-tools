/**
 * Looks things up in `openapi.json` (pure, no I/O): the schema of an operation's answer and whether an answer fits it.
 */

import { deref, validate } from './validate.js';

/** Every operation of the spec: `{ operationId, method, path, operation }`. */
export function operationsOf(spec) {
    const found = [];
    for (const [path, item] of Object.entries(spec.paths ?? {})) {
        for (const [method, operation] of Object.entries(item)) {
            if (operation && typeof operation === 'object' && operation.operationId) found.push({ operationId: operation.operationId, method, path, operation });
        }
    }
    return found;
}

/** The schema of an operation's JSON answer (default: status 200). Throws for an unknown operation or one without. */
export function answerSchema(spec, operationId, status = '200') {
    const found = operationsOf(spec).find((item) => item.operationId === operationId);
    if (!found) throw new Error(`No operation ${operationId} in the spec`);
    const answer = found.operation.responses?.[status];
    if (!answer) throw new Error(`${operationId} has no ${status} answer`);
    const response = answer.$ref ? deref(spec, answer.$ref) : answer;
    const schema = response.content?.['application/json']?.schema;
    if (!schema) throw new Error(`${operationId} ${status} has no JSON schema`);
    return schema;
}

/** The problems of a real answer against its operation's schema (see `validate`). */
export function checkAnswer(spec, operationId, body) {
    return validate(spec, answerSchema(spec, operationId), body);
}
