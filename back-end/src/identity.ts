import type { RequestHandler } from 'express';
import type { Deps } from './deps.js';

/**
 * Sets `req.user` to the app's single user, the OS account running the
 * back end.
 */
export function identity(deps: Deps): RequestHandler {
  return (req, _res, next) => {
    req.user = deps.users.ensureLocalUser();
    next();
  };
}
