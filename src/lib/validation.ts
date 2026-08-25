import { z } from 'zod';
import { dec } from './money';

// PostgreSQL DECIMAL(36,18) allows at most 18 digits on either side of the
// decimal point. Keep that storage contract at the HTTP boundary so values are
// never silently rounded or turned into database overflow errors. Requiring the
// ordinary, canonical decimal form also excludes exponent notation and signs.
const decimal36Scale18Pattern = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;

export const decimalAmountSchema = z
  .string()
  .regex(decimal36Scale18Pattern, 'must be a decimal string with at most 18 integer and 18 fractional digits');

export const positiveDecimalAmountSchema = decimalAmountSchema.refine(
  (value) => dec(value).isGreaterThan(0),
  'must be greater than zero',
);

// Sequelize INTEGER maps to PostgreSQL's signed four-byte integer.
export const turnoverMultiplierSchema = z.number().int().min(0).max(2_147_483_647);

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
