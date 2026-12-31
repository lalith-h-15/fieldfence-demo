import { useId, useState } from 'react';

export const GLOSSARY: Record<string, { label: string; def: string }> = {
  BOPLA: { label: 'BOPLA', def: 'Broken Object Property Level Authorization: an API returns a property (a field) of a record that this caller is not allowed to see, even though they are allowed to see the record itself.' },
  property: { label: 'property', def: 'One named piece of data in an API response, such as "email" or "risk_flag". Also called a field.' },
  policy: { label: 'policy', def: 'The list, per role and endpoint, of fields that are allowed and fields that must never appear. FieldFence compares every response with it.' },
  role: { label: 'role', def: 'A kind of user: here a student, a faculty member or an admin. Each sees a different slice of the same data.' },
  serializer: { label: 'serializer', def: 'The piece of API code that decides which fields of a record go into the response. One extra line here can expose a new field everywhere.' },
  agent: { label: 'agent', def: 'The FieldFence program that calls your API as each role and checks what comes back. It sends only field names and fingerprints onward, never the response bodies.' },
  drift: { label: 'unreviewed drift', def: 'A field that is neither allowed nor forbidden by the policy yet. FieldFence does not guess: it asks a person to decide.' },
  gate: { label: 'CI gate', def: 'A check in the build pipeline that must pass before code can be merged. FieldFence makes it fail when a forbidden field is exposed.' },
  exit: { label: 'exit code', def: 'The number a program returns when it finishes. 0 means success; anything else means failure. CI systems use it to pass or fail a build.' },
  finding: { label: 'finding', def: 'A recorded problem: which role, which endpoint, which field, and why it was flagged.' },
  fingerprint: { label: 'fingerprint', def: 'A keyed one-way hash of a value. It proves a field was present without revealing what the value was.' },
  frozen: { label: 'frozen rules', def: 'The detection rules were fixed and hash-checked before this project was built, so the verdicts cannot be quietly changed.' },
};

export function Term({ k, children }: { k: keyof typeof GLOSSARY; children?: React.ReactNode }) {
  const id = useId(); const [open, setOpen] = useState(false); const g = GLOSSARY[k]!;
  return (
    <span className="term" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="term-btn" aria-describedby={open ? id : undefined} aria-expanded={open} onClick={() => setOpen((o) => !o)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}>{children ?? g.label}</button>
      {open && <span role="tooltip" id={id} className="term-tip"><strong>{g.label}</strong>{g.def}</span>}
    </span>
  );
}
