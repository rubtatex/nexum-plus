import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../src/api/client.ts';

function clientAnswering(response: () => Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(response);
  const onUnauthenticated = vi.fn();
  return { api: createApiClient({ fetch, onUnauthenticated }), fetch, onUnauthenticated };
}

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

describe('API client', () => {
  it('sends JSON under the versioned address and returns the answer', async () => {
    const { api, fetch } = clientAnswering(json(200, { id: 'a/b' }));
    expect(await api.users.update('a/b', { disabled: true })).toEqual({ id: 'a/b' });
    expect(fetch).toHaveBeenCalledWith('/api/v1/users/a%2Fb', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: '{"disabled":true}',
    });
  });

  it('accepts an empty answer', async () => {
    const { api } = clientAnswering(async () => new Response(null, { status: 204 }));
    expect(await api.auth.logout()).toBeUndefined();
  });

  it('turns the error of the server into an ApiError', async () => {
    const { api, onUnauthenticated } = clientAnswering(
      json(409, { error: { code: 'username_taken', message: 'Taken' } }),
    );
    const error: unknown = await api.users.list().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'username_taken', message: 'Taken' });
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it('keeps which part of the request an error is about', async () => {
    const path = '/sections/0/cards/2';
    const { api } = clientAnswering(json(400, { error: { code: 'unknown_card', message: 'No', path } }));
    const saving = api.dashboards.setLayout('home', { revision: 'r', sections: [] });
    await expect(saving).rejects.toMatchObject({ code: 'unknown_card', path });
  });

  it('keeps who refused a command', async () => {
    const refusal = { integration: 'zc95', code: 'nothing_runs' };
    const { api } = clientAnswering(json(409, { error: { code: 'command_refused', message: 'No', refusal } }));
    await expect(api.devices.list()).rejects.toMatchObject({ code: 'command_refused', message: 'No', refusal });
  });

  it('reports a lost session', async () => {
    const { api, onUnauthenticated } = clientAnswering(
      json(401, { error: { code: 'unauthenticated', message: '' } }),
    );
    await expect(api.users.list()).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it('tells an account that expired from a sign-in refused for that reason', async () => {
    const body = { error: { code: 'account_expired', message: '' } };
    const lost = clientAnswering(json(401, body));
    await expect(lost.api.users.list()).rejects.toMatchObject({ code: 'account_expired' });
    expect(lost.onUnauthenticated).toHaveBeenCalledExactlyOnceWith('account_expired');
    const refused = clientAnswering(json(403, body));
    await expect(refused.api.auth.login({ username: 'a', password: 'b' })).rejects.toMatchObject({ status: 403 });
    expect(refused.onUnauthenticated).not.toHaveBeenCalled();
  });

  it('treats a network failure or a foreign answer as an unreachable server', async () => {
    for (const answer of [
      () => Promise.reject(new TypeError('Failed to fetch')),
      async () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
      async () => new Response('<h1>Hotel Wi-Fi</h1>', { status: 200 }),
    ]) {
      const { api } = clientAnswering(answer);
      await expect(api.auth.me()).rejects.toMatchObject({ code: 'unreachable' });
    }
  });
});
