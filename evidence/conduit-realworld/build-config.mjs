#!/usr/bin/env node
// Generates policy.json and agent.config.json for the RealWorld ("Conduit") API from the PUBLIC RealWorld response-format spec only.
// Nothing here reads a response from the target. Spec: https://realworld-docs.netlify.app/specifications/backend/api-response-format/
import { writeFileSync } from 'node:fs';
const PORT = process.argv[2] ?? '3199';
const IDENTITIES = ['alice', 'bob'];            // two ordinary users. (An anonymous caller cannot be represented: FieldFence identities need a token.)
const SLUG = 'fieldfence-review-article';       // article created by the seed script (slug = slugified title)

// ---- RealWorld spec: the fields each response object is ALLOWED to contain ----
const PROFILE = ['username', 'bio', 'image', 'following'];                                  // spec "Profile"
const USER = ['email', 'token', 'username', 'bio', 'image'];                                // spec "User" (only ever the caller's OWN record)
const ARTICLE = ['slug', 'title', 'description', 'body', 'createdAt', 'updatedAt', 'favorited', 'favoritesCount']; // + tagList (list of strings) + author (Profile)
const COMMENT = ['id', 'createdAt', 'updatedAt', 'body'];                                    // + author (Profile)
// ---- Fields that must NEVER appear when a caller views ANOTHER person (credentials / contact data) ----
const SECRET = ['email', 'password', 'token'];

const prefixed = (p, xs) => xs.map((x) => `${p}.${x}`);
const authorAllow = (p) => prefixed(`${p}.author`, PROFILE);
const authorDeny = (p) => prefixed(`${p}.author`, SECRET);

const views = {
  '/api/user':                         { allow: prefixed('user', USER), deny: ['user.password'] },   // own record: email/token are expected, the password hash never
  '/api/profiles/alice':               { allow: prefixed('profile', PROFILE), deny: prefixed('profile', SECRET) },
  '/api/profiles/bob':                 { allow: prefixed('profile', PROFILE), deny: prefixed('profile', SECRET) },
  '/api/articles':                     { allow: ['articlesCount', ...prefixed('articles[]', ARTICLE), 'articles[].tagList', ...authorAllow('articles[]')], deny: authorDeny('articles[]') },
  '/api/articles/feed':                { allow: ['articlesCount', ...prefixed('articles[]', ARTICLE), 'articles[].tagList', ...authorAllow('articles[]')], deny: authorDeny('articles[]') },
  [`/api/articles/${SLUG}`]:           { allow: [...prefixed('article', ARTICLE), 'article.tagList', ...authorAllow('article')], deny: authorDeny('article') },
  [`/api/articles/${SLUG}/comments`]:  { allow: [...prefixed('comments[]', COMMENT), ...authorAllow('comments[]')], deny: authorDeny('comments[]') },
  '/api/tags':                         { allow: ['tags'], deny: [] },
};

const rules = {}; const endpoints = [];
for (const who of IDENTITIES) for (const [path, r] of Object.entries(views)) {
  rules[`${who}|${path}`] = { allow: [...r.allow].sort(), deny: [...r.deny].sort() };
  endpoints.push({ id: `${who}${path.replace(/[^A-Za-z0-9]+/g, '-').replace(/-$/, '')}`, identity: who, path, expected_status: 200, object_access: 'NOT_APPLICABLE' });
}
writeFileSync('policy.json', JSON.stringify({ revision: 1, note: 'Derived from the public RealWorld response-format spec BEFORE the target was started. See POLICY_RATIONALE.md.', rules }, null, 2) + '\n');
writeFileSync('agent.config.json', JSON.stringify({
  target: { base_url: `http://127.0.0.1:${PORT}`, timeout_ms: 8000, max_body_bytes: 1048576 },
  identities: Object.fromEntries(IDENTITIES.map((w) => [w, { token_env: `CONDUIT_TOKEN_${w.toUpperCase()}` }])),
  policy_file: 'policy.json', endpoints,
}, null, 2) + '\n');
console.log(`wrote policy.json (${Object.keys(rules).length} rules) and agent.config.json (${endpoints.length} checks)`);
