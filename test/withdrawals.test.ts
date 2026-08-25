import request from 'supertest';
import { createApp } from '../src/app';
import { sequelize } from '../src/db/sequelize';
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

async function depositAndConfirm(memberId: string, amount: string, turnoverMultiplier: number) {
  const depositRes = await request(app).post('/deposits').send({ memberId, amount, turnoverMultiplier });
  await request(app)
    .post('/psp/callbacks')
    .send({ pspRef: depositRes.body.pspRef, status: 'completed', amount });
}

async function wallet(memberId: string) {
  const res = await request(app).get(`/members/${memberId}/wallet`);
  return res.body as { id: string; balance: string };
}

describe('POST /withdrawals', () => {
  it('blocks a withdrawal when turnover has not been accrued, and says how much is outstanding', async () => {
    const memberId = await createMember('kate01');
    await depositAndConfirm(memberId, '100.00', 3); // requires 300 turnover, none accrued

    const res = await request(app).post('/withdrawals').send({ memberId, amount: '10' });
    expect(res.status).toBe(422);
    expect(res.body.details).toEqual({
      turnoverRequired: '300.000000000000000000',
      turnoverAccrued: '0.000000000000000000',
      turnoverOutstanding: '300.000000000000000000',
    });
  });

  it('allows a withdrawal once accrued turnover meets the requirement, and debits the balance', async () => {
    const memberId = await createMember('leo01');
    // Two deposits: one carries the turnover requirement (multiplier 1), the other adds spare
    // balance with no requirement (multiplier 0) — since wagers are debit-only in this scope, this
    // is the only integer-multiplier setup that leaves balance to withdraw after satisfying turnover
    // from a single deposit (see DECISIONS.md's note on the debit-only-wagers limitation).
    await depositAndConfirm(memberId, '100.00', 1); // requires 100 turnover
    await depositAndConfirm(memberId, '50.00', 0); // no additional requirement, +50 balance
    const { id: walletId } = await wallet(memberId);

    const wagerRes = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '100' });
    expect(wagerRes.status).toBe(201);

    const res = await request(app).post('/withdrawals').send({ memberId, amount: '30' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');

    const after = await wallet(memberId);
    expect(after.balance).toBe('20.000000000000000000'); // 150 - 100 wagered - 30 withdrawn
  });

  it('rejects a withdrawal larger than the remaining balance even with turnover satisfied', async () => {
    const memberId = await createMember('mia01');
    await depositAndConfirm(memberId, '100.00', 0); // multiplier 0 -> immediately unlocked

    const res = await request(app).post('/withdrawals').send({ memberId, amount: '999' });
    expect(res.status).toBe(422);
    // Balance shortfall, not a turnover shortfall -> no turnover details on this one.
    expect(res.body.details).toBeUndefined();
  });

  it('rejects an amount that would require database rounding', async () => {
    const memberId = await createMember('precision-withdrawal');
    await depositAndConfirm(memberId, '10.00', 0);

    const res = await request(app)
      .post('/withdrawals')
      .send({ memberId, amount: '0.0000000000000000009' });

    expect(res.status).toBe(400);
  });

  it('prevents double-spending the balance under concurrent withdrawals', async () => {
    const memberId = await createMember('noah01');
    await depositAndConfirm(memberId, '99.00', 0); // multiplier 0 -> immediately unlocked

    const send = () => request(app).post('/withdrawals').send({ memberId, amount: '60' });
    const results = await Promise.all([send(), send()]);

    const succeeded = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 422);
    // 99 / 60 -> only one of the two equal-sized withdrawals can fit, regardless of ordering.
    expect(succeeded).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const after = await wallet(memberId);
    expect(after.balance).toBe('39.000000000000000000');
  });

  it('keeps the wallet correct when a deposit callback and withdrawal run concurrently', async () => {
    const memberId = await createMember('callback-versus-withdrawal');
    await depositAndConfirm(memberId, '100.00', 0);

    const pending = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 0 });
    const [callback, withdrawal] = await Promise.all([
      request(app)
        .post('/psp/callbacks')
        .send({ pspRef: pending.body.pspRef, status: 'completed', amount: '50.00' }),
      request(app).post('/withdrawals').send({ memberId, amount: '80.00' }),
    ]);

    expect(callback.status).toBe(200);
    expect(withdrawal.status).toBe(201);
    const after = await wallet(memberId);
    expect(after.balance).toBe('70.000000000000000000');
  });
});
