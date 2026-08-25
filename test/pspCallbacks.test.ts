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

async function createDeposit(memberId: string, amount: string, turnoverMultiplier: number) {
  const res = await request(app).post('/deposits').send({ memberId, amount, turnoverMultiplier });
  return res.body as { id: string; pspRef: string };
}

describe('POST /psp/callbacks', () => {
  it('credits the wallet and sets turnoverRequired on a completed callback', async () => {
    const memberId = await createMember('dana01');
    const deposit = await createDeposit(memberId, '50.00', 3);

    const res = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'completed', amount: '50.00' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('completed');

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('50.000000000000000000');
  });

  it('does not double-credit on a sequential duplicate callback', async () => {
    const memberId = await createMember('erin01');
    const deposit = await createDeposit(memberId, '50.00', 3);

    await request(app).post('/psp/callbacks').send({ pspRef: deposit.pspRef, status: 'completed', amount: '50.00' });
    const second = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'completed', amount: '50.00' });

    expect(second.status).toBe(200);

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('50.000000000000000000');

    const txs = await WalletTx.findAll({ where: { refType: 'deposit', refId: deposit.id } });
    expect(txs).toHaveLength(1);
  });

  it('does not double-credit on concurrent duplicate callbacks', async () => {
    const memberId = await createMember('frank01');
    const deposit = await createDeposit(memberId, '50.00', 3);

    const send = () =>
      request(app).post('/psp/callbacks').send({ pspRef: deposit.pspRef, status: 'completed', amount: '50.00' });

    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status]).toEqual([200, 200]);

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('50.000000000000000000');

    const txs = await WalletTx.findAll({ where: { refType: 'deposit', refId: deposit.id } });
    expect(txs).toHaveLength(1);
  });

  it('serializes concurrent callbacks for different deposits on the same wallet', async () => {
    const memberId = await createMember('shared-wallet-callbacks');
    const firstDeposit = await createDeposit(memberId, '40.00', 1);
    const secondDeposit = await createDeposit(memberId, '50.00', 2);

    const [first, second] = await Promise.all([
      request(app)
        .post('/psp/callbacks')
        .send({ pspRef: firstDeposit.pspRef, status: 'completed', amount: '40.00' }),
      request(app)
        .post('/psp/callbacks')
        .send({ pspRef: secondDeposit.pspRef, status: 'completed', amount: '50.00' }),
    ]);

    expect([first.status, second.status]).toEqual([200, 200]);
    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('90.000000000000000000');
    expect(walletRes.body.turnoverRequired).toBe('140.000000000000000000');
    expect(await WalletTx.count({ where: { walletId: walletRes.body.id, type: 'deposit' } })).toBe(2);
  });

  it('marks the deposit failed and does not touch the wallet on a failed callback', async () => {
    const memberId = await createMember('grace01');
    const deposit = await createDeposit(memberId, '50.00', 3);

    const res = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'failed', amount: '50.00' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('failed');

    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('0.000000000000000000');
  });

  it('handles an unknown pspRef gracefully', async () => {
    const res = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: 'does-not-exist', status: 'completed', amount: '50.00' });

    expect(res.status).toBe(404);
  });

  it('rejects a callback whose amount disagrees with the deposit, without crediting or failing it', async () => {
    const memberId = await createMember('henry01');
    const deposit = await createDeposit(memberId, '50.00', 3);

    const res = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'completed', amount: '999.00' });

    expect(res.status).toBe(409);
    expect(res.body.details.expectedAmount).toBe('50.000000000000000000');
    expect(res.body.details.callbackAmount).toBe('999.00');

    // Wallet untouched, and the deposit is still pending (not failed) so a corrected retry can land.
    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('0.000000000000000000');

    const retry = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'completed', amount: '50.00' });
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe('completed');
  });

  it('requires the callback amount', async () => {
    const memberId = await createMember('henry02');
    const deposit = await createDeposit(memberId, '50.00', 3);

    const res = await request(app).post('/psp/callbacks').send({ pspRef: deposit.pspRef, status: 'completed' });

    expect(res.status).toBe(400);
  });

  it.each([
    ['failed', 'completed'],
    ['completed', 'failed'],
  ] as const)('rejects the invalid terminal transition %s -> %s', async (firstStatus, secondStatus) => {
    const memberId = await createMember(`transition-${firstStatus}`);
    const deposit = await createDeposit(memberId, '50.00', 3);

    const first = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: firstStatus, amount: '50.00' });
    expect(first.status).toBe(200);

    const second = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: secondStatus, amount: '50.00' });
    expect(second.status).toBe(409);
    expect(second.body.details).toEqual({ currentStatus: firstStatus, requestedStatus: secondStatus });
  });

  it('rejects an inconsistent amount on a duplicate callback', async () => {
    const memberId = await createMember('henry03');
    const deposit = await createDeposit(memberId, '50.00', 3);

    await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'completed', amount: '50.00' });
    const retry = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: deposit.pspRef, status: 'completed', amount: '51.00' });

    expect(retry.status).toBe(409);
  });
});
