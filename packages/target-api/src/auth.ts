import { createHash } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { IDENTITIES } from './data';
import type { Identity } from './types';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/**
 * Bearer-token authentication. We keep only SHA-256 hashes of the tokens in memory and look the
 * presented token up by its hash, so a plain-text token is never compared or stored.
 */
export function buildAuth(tokens: Record<Identity['name'], string>) {
  const byHash = new Map<string, Identity>();
  for (const [name, token] of Object.entries(tokens)) {
    byHash.set(sha(token), IDENTITIES[name as Identity['name']]);
  }
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.header('authorization') ?? '';
    const m = /^Bearer ([A-Za-z0-9._~+/=-]{8,512})$/.exec(header);
    const identity = m ? byHash.get(sha(m[1]!)) : undefined;
    if (!identity) {
      res.status(401).json({ error: 'unauthenticated' });
      return;
    }
    res.locals.identity = identity;
    next();
  };
}
