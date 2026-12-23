// Status / BOLA classification for one execution.
//
// WHAT IS FROZEN: classifyBflaResponse (function-level denial) and the six status / six BOLA label names.
// WHAT IS DERIVED (not frozen code): the Revision 2.3.5 ZIP has no BOLA classifier and no function that
// produces STATUS_MATCH / STATUS_ASSERTION_FAILED for object-level checks. The mapping below is the unique
// one consistent with the six (status, BOLA) combinations that actually occur in manifest.extended.json
// (see test/classify.test.ts, which pins it to all 62 records). It needs owner sign-off.
import { classifyBflaResponse } from '@fieldfence/engine';
import type { EndpointDef } from './config';

export type StatusResult = ReturnType<typeof classifyBflaResponse>['statusResult'] | 'STATUS_MATCH';
export type BolaResult =
  | 'BOLA_OWNERSHIP_CONFIRMED' | 'BOLA_DENIAL_CONFIRMED' | 'BOLA_VIOLATION' | 'BOLA_INCONCLUSIVE' | 'NOT_APPLICABLE';

export type Actual = { transportError: true } | { status: number };
const DENIAL = [403, 404]; // the frozen default denial set

export function classifyStatus(actual: Actual, ep: Pick<EndpointDef, 'expected_status' | 'denial_scope'>): { statusResult: StatusResult; exitCode: number } {
  if ('transportError' in actual) return classifyBflaResponse({ status: 0, transportError: true }) as { statusResult: StatusResult; exitCode: number };
  const expectedDenial = DENIAL.includes(ep.expected_status);
  if (expectedDenial && ep.denial_scope === 'FUNCTION') {
    return classifyBflaResponse({ status: actual.status }) as { statusResult: StatusResult; exitCode: number }; // frozen rule, unmodified
  }
  if (actual.status === ep.expected_status) return { statusResult: 'STATUS_MATCH', exitCode: 0 };
  if (actual.status >= 500 && actual.status < 600) return { statusResult: 'HTTP_SERVER_ERROR', exitCode: 1 };
  return { statusResult: 'STATUS_ASSERTION_FAILED', exitCode: 1 };
}

export function classifyBola(actual: Actual, ep: Pick<EndpointDef, 'object_access'>): BolaResult {
  if (ep.object_access === 'NOT_APPLICABLE') return 'NOT_APPLICABLE';
  if ('transportError' in actual) return 'BOLA_INCONCLUSIVE';
  const s = actual.status;
  const is2xx = s >= 200 && s < 300;
  if (ep.object_access === 'OWN') return is2xx ? 'BOLA_OWNERSHIP_CONFIRMED' : 'BOLA_INCONCLUSIVE';
  if (DENIAL.includes(s)) return 'BOLA_DENIAL_CONFIRMED'; // FOREIGN object, access refused
  return is2xx ? 'BOLA_VIOLATION' : 'BOLA_INCONCLUSIVE';  // FOREIGN object, access granted / anything else
}
