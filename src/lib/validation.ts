import { z } from 'zod';

// A route param that fails Postgres's UUID parsing (e.g. "abc") would otherwise reach the DB driver
// as a raw error and fall through to the generic 500 handler. Validating it here turns that into a
// clean 400 instead.
const uuidParam = z.string().uuid();

export function parseUuidParam(value: string, paramName: string): string {
  const result = uuidParam.safeParse(value);
  if (!result.success) {
    throw new z.ZodError([
      { code: 'invalid_string', validation: 'uuid', message: `${paramName} must be a UUID`, path: [paramName] },
    ]);
  }
  return result.data;
}
