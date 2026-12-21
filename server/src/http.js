/** Passes rejected promises from async route handlers to the error handler. */
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** An error whose message is safe to show the caller, with the HTTP status to use. */
export class HttpError extends Error {
  /** @param {string} [code]  A stable reason the client can act on, e.g. NO_SPEECH. */
  constructor(status, message, code) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}
