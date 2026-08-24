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

describe('POST /deposits', () => {
  it('creates a pending deposit with a psp_reference, and does not move funds yet', async () => {
    const memberId = await createMember('bob01');

    const res = await request(app)
      .post('/deposits')
      .send({ member_id: memberId, amount: '50.00', turnover_multiplier: '3' });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');
    expect(res.body.transaction_id).toBeDefined();
    expect(res.body.psp_reference).toBeDefined();

    // No funds moved — deposit is only pending until the PSP callback confirms it (A2).
    const walletRes = await request(app).get(`/members/${memberId}/wallet`);
    expect(walletRes.body.balance).toBe('0.000000000000000000');
  });

  it('rejects a non-positive amount', async () => {
    const memberId = await createMember('carol01');

    const res = await request(app)
      .post('/deposits')
      .send({ member_id: memberId, amount: '0', turnover_multiplier: '3' });

    expect(res.status).toBe(400);
  });

  it('returns 404 for a member with no wallet', async () => {
    const res = await request(app)
      .post('/deposits')
      .send({ member_id: '00000000-0000-0000-0000-000000000000', amount: '50.00', turnover_multiplier: '3' });

    expect(res.status).toBe(404);
  });
});
