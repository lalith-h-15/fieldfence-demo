// FLAG-ONLY helper: does a property path contain a word that usually names a credential or personal identifier?
// It never allows, denies or decides anything. It exists so a human is shown "this field is visible to every role, and its name looks sensitive".
// Matching is on whole WORDS inside each path segment (camelCase, snake_case and kebab-case are split), so `lastLoginIp` and `deluxeToken` match, `zip` and `description` do not.
// A name list is a weak signal by design (it misses unusual names and flags harmless ones); the point is to prompt a look, not to classify.
const WORDS = new Set(['token', 'secret', 'password', 'passwd', 'pwd', 'passcode', 'ssn', 'aadhaar', 'otp', 'cvv', 'iban', 'ip', 'credential', 'credentials', 'apikey', 'privatekey']);
const PAIRS: [string, string][] = [['api', 'key'], ['private', 'key'], ['secret', 'key'], ['access', 'key']];

function words(segment: string): string[] {
  return segment.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
}
/** The matching word (e.g. "token", "api key") for the first sensitive-looking segment of a property path, or null. */
export function sensitiveReason(propertyPath: string): string | null {
  for (const seg of propertyPath.split('.')) {
    const ws = words(seg.replace(/\[\]$/, ''));
    for (const w of ws) if (WORDS.has(w)) return w;
    for (let i = 0; i + 1 < ws.length; i++) for (const [a, b] of PAIRS) if (ws[i] === a && ws[i + 1] === b) return `${a} ${b}`;
  }
  return null;
}
