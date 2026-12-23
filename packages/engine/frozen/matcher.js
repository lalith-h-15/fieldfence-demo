// matcher.js
'use strict';

/**
 * Shared Policy Matcher used identically by runtime engine, validator, and metric evaluator.
 * Evaluates an extracted property path against an endpoint-role policy.
 * 
 * Exact Canonical PolicyState:
 * - 'EXPLICITLY_DENIED'
 * - 'ALLOWED'
 * - 'UNREVIEWED'
 * 
 * Precedence rules:
 * 1. Explicit deny match -> 'EXPLICITLY_DENIED'
 * 2. Explicit allow match OR global wildcard allow ('*') -> 'ALLOWED'
 * 3. Otherwise -> 'UNREVIEWED'
 * 
 * Explicit deny strictly overrides wildcard allow.
 */
function matchPolicyState(propertyPath, rolePolicy) {
  if (!rolePolicy) {
    return 'UNREVIEWED';
  }

  const denyList = Array.isArray(rolePolicy.deny) ? rolePolicy.deny : [];
  const allowList = Array.isArray(rolePolicy.allow) ? rolePolicy.allow : [];

  // 1. Explicit Deny Match
  if (denyList.includes(propertyPath)) {
    return 'EXPLICITLY_DENIED';
  }

  // 2. Explicit Allow Match or Global Wildcard Allow
  if (allowList.includes(propertyPath) || allowList.includes('*')) {
    return 'ALLOWED';
  }

  // 3. Otherwise Unreviewed
  return 'UNREVIEWED';
}

module.exports = { matchPolicyState };
