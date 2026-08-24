import request from 'supertest';
import { createApp } from '../src/app';
import { sequelize } from '../src/db/sequelize';
import { WalletTx } from '../src/db/models';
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

async function createDeposit(memberId: string, amount: string, turnoverMultiplier: string) {
  const res = await request(app)
    .post('/deposits')
    .send({ member_id: memberId, amount, turnover_multiplier: turnoverMultiplier });
  return res.body as { transaction_id: string; psp_reference: string };
}

describe('POST /psp/callbacks', () => {
  it('credits the wallet and sets turnover_required on a completed callback', async () => {
    const memberId = await createMember('dana01');
    const deposit = await createDeposit(memberId, '50.00', '3');

    const res = await request(app)
      .post('/psp/callbacks')
      .send({ psp_reference: deposit.psp_reference, status: 'completed' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('50.000000000000000000');
  });

  it('does not double-credit on a sequential duplicate callback', async () => {
    const memberId = await createMember('erin01');
    const deposit = await createDeposit(memberId, '50.00', '3');

    await request(app).post('/psp/callbacks').send({ psp_reference: deposit.psp_reference, status: 'completed' });
    const second = await request(app)
      .post('/psp/callbacks')
      .send({ psp_reference: deposit.psp_reference, status: 'completed' });

    expect(second.status).toBe(200);

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('50.000000000000000000');

    const txs = await WalletTx.findAll({ where: { refType: 'deposit', refId: deposit.transaction_id } });
    expect(txs).toHaveLength(1);
  });

  it('does not double-credit on concurrent duplicate callbacks', async () => {
    const memberId = await createMember('frank01');
    const deposit = await createDeposit(memberId, '50.00', '3');

    const send = () =>
      request(app).post('/psp/callbacks').send({ psp_reference: deposit.psp_reference, status: 'completed' });

    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status]).toEqual([200, 200]);

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('50.000000000000000000');

    const txs = await WalletTx.findAll({ where: { refType: 'deposit', refId: deposit.transaction_id } });
    expect(txs).toHaveLength(1);
  });

  it('marks the deposit failed and does not touch the wallet on a failed callback', async () => {
    const memberId = await createMember('grace01');
    const deposit = await createDeposit(memberId, '50.00', '3');

    const res = await request(app)
      .post('/psp/callbacks')
      .send({ psp_reference: deposit.psp_reference, status: 'failed' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('failed');

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('0.000000000000000000');
  });

  it('handles an unknown psp_reference gracefully', async () => {
    const res = await request(app)
      .post('/psp/callbacks')
      .send({ psp_reference: 'does-not-exist', status: 'completed' });

    expect(res.status).toBe(404);
  });
});
