import request from 'supertest';
import { createApp } from '../src/app';
import { sequelize } from '../src/db/sequelize';
import { Wager, Wallet, WalletTx } from '../src/db/models';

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

async function createFundedWallet(username: string, amount: string, turnoverMultiplier = 3) {
  const memberRes = await request(app).post('/members').send({ username });
  const memberId = memberRes.body.member.id as string;

  const depositRes = await request(app).post('/deposits').send({ memberId, amount, turnoverMultiplier });
  await request(app)
    .post('/psp/callbacks')
    .send({ pspRef: depositRes.body.pspRef, status: 'completed', amount });

  const walletRes = await request(app).get(`/members/${memberId}/wallet`);
  return walletRes.body.id as string;
}

describe('POST /wallets/:walletId/wagers', () => {
  it('debits the wallet across multiple wagers until the balance is exhausted', async () => {
    const walletId = await createFundedWallet('hank01', '100.00');

    const first = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '20' });
    expect(first.status).toBe(201);

    const second = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '80' });
    expect(second.status).toBe(201);

    // Balance is now exactly 0 — the next wager, however small, must be rejected.
    const third = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '1' });
    expect(third.status).toBe(422);
  });

  it('rejects a wager larger than the balance', async () => {
    const walletId = await createFundedWallet('ivan01', '10.00');

    const txCountBefore = await WalletTx.count({ where: { walletId } });

    const res = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '10.01' });
    expect(res.status).toBe(422);
    expect(await WalletTx.count({ where: { walletId } })).toBe(txCountBefore);
    expect(await Wager.count({ where: { walletId } })).toBe(0);
  });

  it('rejects an amount that would require database rounding', async () => {
    const walletId = await createFundedWallet('precision-wager', '10.00');

    const res = await request(app)
      .post(`/wallets/${walletId}/wagers`)
      .send({ amount: '0.0000000000000000009' });

    expect(res.status).toBe(400);
  });

  it('rejects a malformed walletId with 400, not 500', async () => {
    const res = await request(app).post('/wallets/not-a-uuid/wagers').send({ amount: '10' });
    expect(res.status).toBe(400);
  });

  it('prevents overdraft under concurrent wagers', async () => {
    const walletId = await createFundedWallet('jill01', '100.00');

    const send = () => request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '40' });
    const results = await Promise.all([send(), send(), send()]);

    const succeeded = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 422);
    // 100 / 40 -> exactly 2 can fit regardless of interleaving order (equal-sized wagers).
    expect(succeeded).toHaveLength(2);
    expect(rejected).toHaveLength(1);
  });

  it('keeps the wallet correct when a deposit callback and wager run concurrently', async () => {
    const memberRes = await request(app).post('/members').send({ username: 'callback-versus-wager' });
    const memberId = memberRes.body.member.id as string;
    const walletId = memberRes.body.wallet.id as string;

    const initial = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '100.00', turnoverMultiplier: 0 });
    await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: initial.body.pspRef, status: 'completed', amount: '100.00' });

    const pending = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 0 });
    const [callback, wager] = await Promise.all([
      request(app)
        .post('/psp/callbacks')
        .send({ pspRef: pending.body.pspRef, status: 'completed', amount: '50.00' }),
      request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '80.00' }),
    ]);

    expect(callback.status).toBe(200);
    expect(wager.status).toBe(201);
    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('70.000000000000000000');
    expect(walletRes.body.turnoverAccrued).toBe('80.000000000000000000');
  });

  it('rolls back the wager, wallet, and turnover when the ledger insert fails', async () => {
    const walletId = await createFundedWallet('ledger-rollback', '100.00');
    const ledgerFailure = jest.spyOn(WalletTx, 'create').mockRejectedValueOnce(new Error('simulated ledger failure'));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const res = await request(app).post(`/wallets/${walletId}/wagers`).send({ amount: '10.00' });
      expect(res.status).toBe(500);
    } finally {
      ledgerFailure.mockRestore();
      consoleError.mockRestore();
    }

    const wallet = await Wallet.findByPk(walletId);
    const memberWallet = await request(app).get(`/members/${wallet!.memberId}/wallet`);
    expect(memberWallet.body.balance).toBe('100.000000000000000000');
    expect(memberWallet.body.turnoverAccrued).toBe('0.000000000000000000');
    expect(await Wager.count({ where: { walletId } })).toBe(0);
    expect(await WalletTx.count({ where: { walletId } })).toBe(1); // original deposit only
  });
});
