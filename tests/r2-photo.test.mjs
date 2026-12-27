import test from 'node:test';
import assert from 'node:assert/strict';
import { createClinicService } from '../backend/clinic-service.mjs';

const config = {
  databaseUrl: 'postgresql://user:pass@ep-demo.ap-southeast-1.aws.neon.tech/swasthyam',
  authUrl: 'https://ep-demo.neonauth.c-5.ap-southeast-1.aws.neon.tech/swasthyam/auth',
  origin: 'https://trial.example.com'
};
const validWebp = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x08, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
]);

test('GET /api/clinic/photos/:id serves R2 WebP bytes and rejects invalid IDs', async () => {
  const store = new Map([['photos/11111111-1111-4111-8111-111111111111.webp', validWebp]]);
  const service = createClinicService(config, {
    cookieSecret: 'x'.repeat(32),
    photoStore: {
      put: async () => {},
      get: async key => store.has(key) ? { body: store.get(key) } : null,
      delete: async () => {}
    },
    query: async (_sql, params) => {
      if (params[0] === 'photo') {
        const { id } = JSON.parse(params[1]);
        if (id === '11111111-1111-4111-8111-111111111111') {
          return [{ result: { storage_key: 'photos/11111111-1111-4111-8111-111111111111.webp' } }];
        }
        const err = new Error('Photo unavailable');
        err.code = 'P0002';
        throw err;
      }
      throw new Error('Unexpected query');
    }
  });

  const ok = await service(new Request('https://trial.example.com/api/clinic/photos/11111111-1111-4111-8111-111111111111'));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/webp');
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), validWebp);

  const badId = await service(new Request('https://trial.example.com/api/clinic/photos/not-a-uuid'));
  assert.equal(badId.status, 404);

  const missing = await service(new Request('https://trial.example.com/api/clinic/photos/22222222-2222-4222-8222-222222222222'));
  assert.equal(missing.status, 404);
});
