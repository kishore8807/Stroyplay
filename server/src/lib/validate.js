import { HttpError } from './errors.js';

/** Parses with a zod schema; throws a 400 HttpError with a readable message. */
export function parse(schema, data) {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const msg = r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
  throw new HttpError(400, 'VALIDATION_ERROR', msg);
}
