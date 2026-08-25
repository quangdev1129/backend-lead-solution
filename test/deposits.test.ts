import request from 'supertest';
import { createApp } from '../src/app';
import { sequelize } from '../src/db/sequelize';
import { logger } from '../src/lib/logger';
import '../src/db/models';

const app = createApp();

beforeAll(async () => {
  await sequelize.authenticate();
});

beforeEach(async () => {
  await sequelize.truncate({ cascade: true });
});

afterAll(async () => {
  await sequelize.close();
});

async function createMember(username: string) {
  const res = await request(app).post('/members').send({ username });
  return res.body.member.id as string;
}

describe('POST /deposits', () => {
  it('creates a pending deposit with a pspRef, and does not move funds yet', async () => {
    const memberId = await createMember('bob01');

    const res = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 3 });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');
    expect(res.body.id).toBeDefined();
    expect(res.body.pspRef).toBeDefined();
    expect(res.body.turnoverMultiplier).toBe(3);

    // No funds moved — deposit is only pending until the PSP callback confirms it (A2).
    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('0.000000000000000000');
  });

  it('correlates the deposit audit event with the HTTP request ID', async () => {
    const memberId = await createMember('logged-deposit');
    const info = jest.spyOn(logger, 'info');

    try {
      const res = await request(app)
        .post('/deposits')
        .set('x-request-id', 'deposit-request-1')
        .send({ memberId, amount: '25.00', turnoverMultiplier: 1 });

      expect(res.status).toBe(201);
      expect(res.headers['x-request-id']).toBe('deposit-request-1');
      expect(info).toHaveBeenCalledWith(
        'deposit.created',
        expect.objectContaining({
          requestId: 'deposit-request-1',
          depositId: res.body.id,
          walletId: res.body.walletId,
          amount: '25.000000000000000000',
        }),
      );
    } finally {
      info.mockRestore();
    }
  });

  it('defaults turnoverMultiplier to 1 when omitted', async () => {
    const memberId = await createMember('bob02');

    const res = await request(app).post('/deposits').send({ memberId, amount: '50.00' });

    expect(res.status).toBe(201);
    expect(res.body.turnoverMultiplier).toBe(1);
  });

  it('accepts a turnoverMultiplier of 0 (no wagering required to withdraw)', async () => {
    const memberId = await createMember('bob03');

    const res = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 0 });

    expect(res.status).toBe(201);
  });

  it('rejects a non-positive amount', async () => {
    const memberId = await createMember('carol01');

    const res = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '0', turnoverMultiplier: 3 });

    expect(res.status).toBe(400);
  });

  it.each([
    ['0.0000000000000000009', 'invalid-amount-01'], // would be rounded by Postgres
    ['1000000000000000000', 'invalid-amount-02'], // overflows DECIMAL(36,18)
    ['1e2', 'invalid-amount-03'],
    ['+10.00', 'invalid-amount-04'],
    ['01.00', 'invalid-amount-05'],
  ])('rejects a non-canonical or out-of-range amount: %s', async (amount, username) => {
    const memberId = await createMember(username);

    const res = await request(app).post('/deposits').send({ memberId, amount, turnoverMultiplier: 1 });

    expect(res.status).toBe(400);
  });

  it('accepts the DECIMAL(36,18) precision boundary without changing it', async () => {
    const memberId = await createMember('boundary01');
    const amount = '999999999999999999.999999999999999999';

    const res = await request(app).post('/deposits').send({ memberId, amount, turnoverMultiplier: 0 });

    expect(res.status).toBe(201);
    expect(res.body.amount).toBe(amount);
  });

  it('rejects a negative or non-integer turnoverMultiplier', async () => {
    const memberId = await createMember('carol02');

    const negative = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: -1 });
    expect(negative.status).toBe(400);

    const fractional = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 1.5 });
    expect(fractional.status).toBe(400);

    const outsideDatabaseRange = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 2_147_483_648 });
    expect(outsideDatabaseRange.status).toBe(400);
  });

  it('returns 404 for a member with no wallet', async () => {
    const res = await request(app)
      .post('/deposits')
      .send({ memberId: '00000000-0000-0000-0000-000000000000', amount: '50.00', turnoverMultiplier: 3 });

    expect(res.status).toBe(404);
  });
});
