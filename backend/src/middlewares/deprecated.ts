import type { NextFunction, Request, Response } from 'express';

/**
 * Marks an endpoint as deprecated while keeping it functional.
 *
 * Sends RFC 8594 / RFC 8288 style hints so tooling (and the browser network
 * tab) can see that a newer, menu-specific URL exists:
 *   Deprecation: true
 *   Link: </api/jobs>; rel="successor-version"
 */
export function deprecated(successorPath: string) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Deprecation', 'true');
    res.setHeader('Link', `<${successorPath}>; rel="successor-version"`);
    res.setHeader(
      'Warning',
      `299 - "Endpoint ini sudah dipindahkan ke ${successorPath} dan akan dihapus."`,
    );
    next();
  };
}
