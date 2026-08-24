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

async function depositAndConfirm(memberId: string, amount: string, turnoverMultiplier: string) {
  const depositRes = await request(app)
    .post('/deposits')
    .send({ member_id: memberId, amount, turnover_multiplier: turnoverMultiplier });
  await request(app)
    .post('/psp/callbacks')
    .send({ psp_reference: depositRes.body.psp_reference, status: 'completed' });
}

async function wallet(memberId: string) {
  const res = await request(app).get(`/members/${memberId}/wallet`);
  return res.body as { id: string; balance: string };
}

describe('POST /withdrawals', () => {
  it('blocks a withdrawal when turnover has not been accrued', async () => {
    const memberId = await createMember('kate01');
    await depositAndConfirm(memberId, '100.00', '3'); // requires 300 turnover, none accrued

    const res = await request(app).post('/withdrawals').send({ member_id: memberId, amount: '10' });
    expect(res.status).toBe(422);
  });

  it('allows a withdrawal once accrued turnover meets the requirement, and debits the balance', async () => {
    const memberId = await createMember('leo01');
    await depositAndConfirm(memberId, '100.00', '0.5'); // requires 50 turnover
    const { id: walletId } = await wallet(memberId);

    // Accrue exactly the required turnover; balance drops to 50 (100 - 50 wagered).
    const wagerRes = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '50' });
    expect(wagerRes.status).toBe(201);

    const res = await request(app).post('/withdrawals').send({ member_id: memberId, amount: '30' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');

    const after = await wallet(memberId);
    expect(after.balance).toBe('20.000000000000000000'); // 50 - 30
  });

  it('rejects a withdrawal larger than the remaining balance even with turnover satisfied', async () => {
    const memberId = await createMember('mia01');
    await depositAndConfirm(memberId, '100.00', '0.5');
    const { id: walletId } = await wallet(memberId);
    await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '50' });

    const res = await request(app).post('/withdrawals').send({ member_id: memberId, amount: '999' });
    expect(res.status).toBe(422);
  });

  it('prevents double-spending the balance under concurrent withdrawals', async () => {
    const memberId = await createMember('noah01');
    await depositAndConfirm(memberId, '100.00', '0.01'); // requires 1 turnover
    const { id: walletId } = await wallet(memberId);
    await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '1' }); // balance now 99

    const send = () => request(app).post('/withdrawals').send({ member_id: memberId, amount: '60' });
    const results = await Promise.all([send(), send()]);

    const succeeded = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 422);
    // 99 / 60 -> only one of the two equal-sized withdrawals can fit, regardless of ordering.
    expect(succeeded).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const after = await wallet(memberId);
    expect(after.balance).toBe('39.000000000000000000');
  });
});
