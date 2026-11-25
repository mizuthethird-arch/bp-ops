import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('bp-ops identity', () => {
  it('is named @barpraza/bp-ops', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).name).toBe('@barpraza/bp-ops');
  });

  it('uses the ops database, user and broker user of bp-platform/env/ops.env', () => {
    const env = readFileSync('.env.example', 'utf8');
    expect(env).toContain('SERVICE_NAME=bp-ops');
    expect(env).toContain('DB_NAME=ops');
    expect(env).toContain('DB_USER=ops');
    expect(env).toContain('RABBITMQ_URL=amqp://ops:ops@rabbitmq:5672/bp');
  });

  it('links openapi to the ops contract', () => {
    expect(readFileSync('openapi.link', 'utf8').trim()).toBe('node_modules/@barpraza/contracts/openapi/ops.yaml');
  });
});
