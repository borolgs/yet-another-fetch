import { describe, expect, expectTypeOf, test, vi } from 'vitest';

import { createHttpClient, type HttpClientPlugin, type RequestContext } from '../client';
import { retryWhen } from '../retry';
import { baseUrl, setupMockAgent } from './helpers';

// Program-wide, as a consumer's augmentation would be.
declare module '../client' {
  interface RequestMeta {
    tag?: string;
  }
}

const agent = setupMockAgent();

describe('meta', () => {
  test('reaches every hook as the same object across attempts', async () => {
    const seen: unknown[] = [];
    const record = (ctx: RequestContext) => {
      seen.push(ctx.meta);
    };
    const client = createHttpClient({
      baseUrl,
      retries: 2,
      retryDelay: (ctx) => {
        record(ctx);
        return 0;
      },
      retryOn: (ctx) => {
        record(ctx);
        return true;
      },
      plugins: [{ onAttempt: record, onSettled: record }],
    });
    agent.intercept({ method: 'GET', path: '/data' }).reply(503, 'nope').persist();

    const meta = { tag: 'cascade' };
    await client.get('/data', { meta });

    // onAttempt, retryOn, retryDelay, onAttempt, onSettled
    expect(seen).toHaveLength(5);
    for (const value of seen) {
      expect(value).toBe(meta);
    }
  });

  test('is {} when the call passes none', async () => {
    const onSettled = vi.fn((ctx: RequestContext) => ctx.meta);
    const client = createHttpClient({ baseUrl, plugins: [{ onSettled }] });
    agent.intercept({ method: 'GET', path: '/data' }).reply(200, {});

    await client.get('/data');

    expect(onSettled.mock.results[0].value).toEqual({});
  });

  test('stays out of ctx.init', async () => {
    const onAttempt = vi.fn((ctx: RequestContext) => ctx.init);
    const client = createHttpClient({ baseUrl, plugins: [{ onAttempt }] });
    agent.intercept({ method: 'GET', path: '/data' }).reply(200, {});

    await client.get('/data', { meta: { tag: 'x' } });

    expect(onAttempt.mock.results[0].value).not.toHaveProperty('meta');
  });
});

describe('meta types', () => {
  /** Type-checks a call without sending it. */
  const typecheck = (_call: () => unknown) => {};

  test('default to the augmented RequestMeta', () => {
    const client = createHttpClient({
      baseUrl,
      plugins: [
        { onAttempt: (ctx) => expectTypeOf(ctx.meta.tag).toEqualTypeOf<string | undefined>() },
      ],
    });

    typecheck(() => client.get('/data', { meta: { tag: 'x' } }));
    // @ts-expect-error not in RequestMeta
    typecheck(() => client.get('/data', { meta: { other: 1 } }));
  });

  test('an explicit generic replaces RequestMeta for one client', () => {
    type Meta = { upstream: string; expected?: number[] };
    const plugin: HttpClientPlugin<Meta> = {
      onSettled: (ctx) => expectTypeOf(ctx.meta).toEqualTypeOf<Partial<Meta>>(),
    };
    const client = createHttpClient<{ meta: Meta }>({
      baseUrl,
      plugins: [plugin],
      retryOn: retryWhen({ predicate: (_, ctx) => ctx.meta.expected?.includes(404) === false }),
    });

    typecheck(() => client.get('/data', { meta: { upstream: 'ctproxy', expected: [404] } }));
    // @ts-expect-error `upstream` is required
    typecheck(() => client.get('/data', { meta: { expected: [404] } }));
    // @ts-expect-error `tag` belongs to RequestMeta, not to this client
    typecheck(() => client.get('/data', { meta: { upstream: 'ctproxy', tag: 'x' } }));
  });
});
