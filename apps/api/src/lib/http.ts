/** An error with an HTTP status, turned into a JSON response by the app's error handler. */
export class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
export const badRequest = (m: string) => new HttpError(400, m);
export const notFound = (m = "Not found") => new HttpError(404, m);
export const conflict = (m: string) => new HttpError(409, m);
export const forbidden = (m: string) => new HttpError(403, m);

/** Rounds to cents so sums of NUMERIC values don't drift in floating point. */
export const money = (v: number) => Math.round(v * 100) / 100;
