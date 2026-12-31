# Security Policy

FieldFence takes security seriously. For technical architecture and implemented controls, see [docs/SECURITY.md](docs/SECURITY.md) and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities, exposed credentials, or exploit payloads.

Instead, report suspected vulnerabilities privately via **GitHub Security Advisories** (Repository → Security → Report a vulnerability) on this repository:

https://github.com/lalith-h-15/fieldfence-demo/security/advisories

When reporting, please include:
- A clear description of the issue and its potential impact.
- Minimal reproduction steps or affected file/route paths.
- Any relevant commit SHA or environment details (never include live tokens or passwords).

## Scope Notes

- FieldFence is a deterministic response-authorization (BOPLA) regression testing tool and interactive demo, not a full API security platform.
- Known limitations and intentionally out-of-scope items are documented in [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).
- Do not test against third-party services or hosted instances without authorization.

## Disclosure Expectations

- Reports are reviewed on a best-effort basis by the repository maintainer.
- Please allow reasonable time to reproduce and address confirmed issues before public disclosure.
