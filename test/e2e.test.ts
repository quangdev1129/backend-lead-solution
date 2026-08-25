// End-to-end: walks the full lifecycle through the real HTTP surface only (no reaching into
// models directly), asserting wallet state after every transition — not just the final outcome.
// The per-endpoint test files already cover each step's edge cases in isolation; this file exists
// to catch the class of bug where each endpoint is individually correct but leaves the wrong
// intermediate state for the next one to consume.
import request from 'supertest';
import { createApp } from '../src/app';
import { sequelize } from '../src/db/sequelize';
import { WalletTx } from '../src/db/models';
import { dec } from '../src/lib/money';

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

async function getWallet(memberId: string) {
  const res = await request(app).get(`/members/${memberId}/wallet`);
  return res.body as {
    id: string;
    balance: string;
    turnoverRequired: string;
    turnoverAccrued: string;
  };
}

describe('End-to-end: deposit -> callback -> wager -> withdrawal', () => {
  it('walks a member through the full lifecycle, one state transition at a time', async () => {
    // 1. Sign up -> zero-balance wallet.
    const memberRes = await request(app).post('/members').send({ username: 'olivia01' });
    expect(memberRes.status).toBe(201);
    const memberId = memberRes.body.member.id as string;

    let wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('0.000000000000000000');
    expect(wallet.turnoverRequired).toBe('0.000000000000000000');

    // 2. Deposit created -> Pending, no funds moved yet. turnoverMultiplier 1 (an integer, per spec).
    const depositRes = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '100.00', turnoverMultiplier: 1 });
    expect(depositRes.status).toBe(201);
    expect(depositRes.body.status).toBe('pending');

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('0.000000000000000000');

    // 3. Withdrawal attempted too early -> blocked, no turnover accrued yet.
    const earlyWithdrawal = await request(app).post('/withdrawals').send({ memberId, amount: '10' });
    expect(earlyWithdrawal.status).toBe(422);

    // 4. PSP confirms the deposit (amount matches what was quoted) -> balance credited,
    // turnover_required set (100 * 1 = 100).
    const callbackRes = await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: depositRes.body.pspRef, status: 'completed', amount: '100.00' });
    expect(callbackRes.status).toBe(200);
    expect(callbackRes.body.status).toBe('completed');

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('100.000000000000000000');
    expect(wallet.turnoverRequired).toBe('100.000000000000000000');
    expect(wallet.turnoverAccrued).toBe('0.000000000000000000');

    // 5. Withdrawal still blocked -> funds are there, but turnover isn't met yet.
    const stillBlocked = await request(app).post('/withdrawals').send({ memberId, amount: '10' });
    expect(stillBlocked.status).toBe(422);
    expect(stillBlocked.body.details.turnoverOutstanding).toBe('100.000000000000000000');

    // 6. Wager partway -> turnover accrues but hasn't met the requirement.
    const wager1 = await request(app).post(`/wallets/${wallet.id}/wagers`).send({ amount: '60' });
    expect(wager1.status).toBe(201);

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('40.000000000000000000');
    expect(wallet.turnoverAccrued).toBe('60.000000000000000000');

    const partialBlocked = await request(app).post('/withdrawals').send({ memberId, amount: '10' });
    expect(partialBlocked.status).toBe(422);
    expect(partialBlocked.body.details.turnoverOutstanding).toBe('40.000000000000000000');

    // 7. Wager the rest of the requirement -> turnover now satisfied (60 + 40 = 100). Balance is now
    // fully drained by wagering (wagers are debit-only in this scope, see DECISIONS.md), so top up
    // with a second deposit at multiplier 0 -> adds balance without raising turnoverRequired.
    const wager2 = await request(app).post(`/wallets/${wallet.id}/wagers`).send({ amount: '40' });
    expect(wager2.status).toBe(201);

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('0.000000000000000000');
    expect(wallet.turnoverAccrued).toBe('100.000000000000000000');

    const topUpDeposit = await request(app)
      .post('/deposits')
      .send({ memberId, amount: '50.00', turnoverMultiplier: 0 });
    await request(app)
      .post('/psp/callbacks')
      .send({ pspRef: topUpDeposit.body.pspRef, status: 'completed', amount: '50.00' });

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('50.000000000000000000');
    expect(wallet.turnoverRequired).toBe('100.000000000000000000'); // unchanged: multiplier 0

    // 8. Withdrawal now unblocked -> succeeds, debits the wallet, Pending.
    const withdrawalRes = await request(app).post('/withdrawals').send({ memberId, amount: '20' });
    expect(withdrawalRes.status).toBe(201);
    expect(withdrawalRes.body.status).toBe('pending');

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('30.000000000000000000');
    // Turnover isn't consumed by a withdrawal under the cumulative-gate model (see DECISIONS.md) —
    // it stays satisfied for any further withdrawal within the remaining balance.
    expect(wallet.turnoverAccrued).toBe('100.000000000000000000');

    const secondWithdrawal = await request(app).post('/withdrawals').send({ memberId, amount: '30' });
    expect(secondWithdrawal.status).toBe(201);

    wallet = await getWallet(memberId);
    expect(wallet.balance).toBe('0.000000000000000000');

    // The materialized balance must remain exactly reconstructible from the append-only ledger.
    const ledger = await WalletTx.findAll({ where: { walletId: wallet.id } });
    const reconstructedBalance = ledger.reduce((sum, tx) => sum.plus(dec(tx.amount)), dec('0'));
    expect(reconstructedBalance.toFixed(18)).toBe(wallet.balance);
    expect(ledger.filter((tx) => tx.type === 'deposit')).toHaveLength(2);
    expect(ledger.filter((tx) => tx.type === 'wager')).toHaveLength(2);
    expect(ledger.filter((tx) => tx.type === 'withdrawal')).toHaveLength(2);
  });
});
