// response-rules.js
// VERBATIM extraction from frozen Revision 2.3.5 test-all.js (Suites 4, 5, 7).
// DO NOT EDIT. test/frozen-integrity.test.ts asserts each function body is
// character-identical to the one in test-all.js, so the two cannot drift apart.
'use strict';

function classifyBflaResponse(actualResponse, expectedDenialStatuses = [403, 404]) {
  if (!actualResponse || actualResponse.transportError) {
    return { statusResult: 'TRANSPORT_ERROR', exitCode: 3 };
  }
  const actualStatus = actualResponse.status;
  if (expectedDenialStatuses.includes(actualStatus)) {
    return { statusResult: 'BFLA_DENIAL_CONFIRMED', exitCode: 0 };
  }
  if (actualStatus >= 200 && actualStatus < 300) {
    return { statusResult: 'BFLA_VIOLATION', exitCode: 1 };
  }
  if (actualStatus >= 500 && actualStatus < 600) {
    return { statusResult: 'HTTP_SERVER_ERROR', exitCode: 1 };
  }
  return { statusResult: 'STATUS_ASSERTION_FAILED', exitCode: 1 };
}

function isBoplaEligible(actualResponse) {
  if (!actualResponse || typeof actualResponse !== 'object') {
    return false;
  }
  const status = actualResponse.status;
  if (!Number.isInteger(status) || status < 200 || status >= 300) {
    return false;
  }
  const contentType = (actualResponse.headers && actualResponse.headers['content-type']) || '';
  const isJson = /^application\/(.*\+)?json(;.*)?$/i.test(contentType);
  if (!isJson) {
    return false;
  }
  const body = actualResponse.body;
  if (!body || typeof body !== 'object') {
    return false; // must be Object or Array
  }
  return true;
}

function evaluateArrayContainer(arrayKey, arrayValue, rolePolicy, shapeManifest) {
  const arrayPath = `${arrayKey}[]`;
  const manifestType = shapeManifest[arrayKey];

  if (manifestType && manifestType !== 'OBJECT_ARRAY_CONTAINER' && manifestType !== 'TERMINAL_PRIMITIVE_ARRAY') {
    return 'SHAPE_MISMATCH_ERROR';
  }

  if (Array.isArray(arrayValue) && arrayValue.length === 0) {
    const allowList = rolePolicy.allow || [];
    const denyList = rolePolicy.deny || [];

    const hasAllowedChild = allowList.some(p => p.startsWith(`${arrayPath}.`) || p === '*');
    const hasDeniedChild = denyList.some(p => p.startsWith(`${arrayPath}.`));

    if (hasAllowedChild && !hasDeniedChild) {
      return 'EMPTY_ARRAY_PERMITTED';
    }
    if (hasDeniedChild || (hasAllowedChild && hasDeniedChild)) {
      return 'EMPTY_ARRAY_CONTAINER';
    }
    return 'UNREVIEWED_CONTAINER';
  }

  return 'NON_EMPTY_ARRAY';
}

module.exports = { classifyBflaResponse, isBoplaEligible, evaluateArrayContainer };
