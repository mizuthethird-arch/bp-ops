import { AppError } from '@barpraza/service-kit';
import type { NextFunction, Request, Response } from 'express';

/** /internal/* is for services on the compose network only: a request that carries a browser cookie is refused. */
export function refuseCookies(req: Request, _res: Response, next: NextFunction): void {
  if (req.headers.cookie) throw new AppError('forbidden', 'Forbidden');
  next();
}
