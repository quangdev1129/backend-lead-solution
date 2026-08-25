import request from 'supertest';
import { createApp } from '../src/app';
import { createLogger } from '../src/lib/logger';

describe('structured logging', () => {
  it('writes machine-readable events and serializes errors', () => {
    const lines: string[] = [];
    const log = createLogger('debug', (line) => lines.push(line));

    log.info('audit.test', { requestId: 'req-1', error: new Error('boom') });

    expect(lines).toHaveLength(1);
    const event = JSON.parse(lines[0]);
    expect(event).toMatchObject({
      level: 'info',
      event: 'audit.test',
      requestId: 'req-1',
      error: { name: 'Error', message: 'boom' },
    });
    expect(new Date(event.timestamp).toISOString()).toBe(event.timestamp);
  });

  it('honors the minimum level and never propagates sink failures', () => {
    const lines: string[] = [];
    const log = createLogger('warn', (line) => lines.push(line));

    log.info('ignored');
    log.warn('written');
    expect(lines).toHaveLength(1);

    const broken = createLogger('info', () => {
      throw new Error('sink unavailable');
    });
    expect(() => broken.info('money.operation_committed')).not.toThrow();
  });

  it('propagates valid request IDs and replaces unsafe ones', async () => {
    const app = createApp();

    const propagated = await request(app).get('/not-found').set('x-request-id', 'trace-123');
    expect(propagated.headers['x-request-id']).toBe('trace-123');

    const replaced = await request(app).get('/not-found').set('x-request-id', 'unsafe request id');
    expect(replaced.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
