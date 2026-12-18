import { afterEach, describe, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  localStorage.clear();
});

describe('Artifact V2 Grant API transport', () => {
  test('calls grant-context, PUT, PATCH, and DELETE routes with encoded IDs and Bearer token', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { api, setToken } = await import('./api');
    setToken('jwt-v2-token');

    await api.getArtifactV2GrantContext('art_123');
    await api.putArtifactV2Grant('art_123', { topic_id: 'p2p_7_9', mode: 'follow_active' });
    await api.patchArtifactV2Grant('art_123', 'grant_9', { status: 'paused' });
    await api.deleteArtifactV2Grant('art_123', 'grant_9');

    expect(fetchMock).toHaveBeenCalledTimes(4);

    const [url1, opt1] = fetchMock.mock.calls[0];
    expect(url1).toBe('/api/v1/artifact-v2/apps/art_123/grant-context');
    expect(opt1.method).toBe('GET');
    expect(opt1.headers.Authorization).toBe('Bearer jwt-v2-token');

    const [url2, opt2] = fetchMock.mock.calls[1];
    expect(url2).toBe('/api/v1/artifact-v2/apps/art_123/grant');
    expect(opt2.method).toBe('PUT');
    expect(JSON.parse(opt2.body)).toEqual({ topic_id: 'p2p_7_9', mode: 'follow_active' });

    const [url3, opt3] = fetchMock.mock.calls[2];
    expect(url3).toBe('/api/v1/artifact-v2/apps/art_123/grant/grant_9');
    expect(opt3.method).toBe('PATCH');
    expect(JSON.parse(opt3.body)).toEqual({ status: 'paused' });

    const [url4, opt4] = fetchMock.mock.calls[3];
    expect(url4).toBe('/api/v1/artifact-v2/apps/art_123/grant/grant_9');
    expect(opt4.method).toBe('DELETE');
  });
});
