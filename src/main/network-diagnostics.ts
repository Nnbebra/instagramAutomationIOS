export interface ExternalIpResult {
  ip: string | null;
  message: string;
}

export async function resolveExternalIp(
  request: typeof fetch = fetch,
): Promise<ExternalIpResult> {
  try {
    const response = await request('https://api.ipify.org?format=json', {
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { ip?: unknown };
    if (typeof body.ip !== 'string' || body.ip.length === 0) {
      throw new Error('IP address is missing');
    }
    return { ip: body.ip, message: 'Внешний IP определён' };
  } catch {
    return { ip: null, message: 'Не удалось определить внешний IP' };
  }
}
