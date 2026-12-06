/**
 * Small request boundary helpers for the push API routes.
 *
 * The browser body is untrusted: enforce same-origin where the browser supplies
 * Origin, require JSON, cap the body size, and return only bounded error codes.
 */

export class PushHttpError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'PushHttpError';
    this.status = status;
    this.code = code;
  }
}

export function enforceSameOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  if (!origin) return;
  let supplied: string;
  try {
    supplied = new URL(origin).origin;
  } catch {
    throw new PushHttpError(403, 'origin-not-allowed');
  }
  if (supplied !== new URL(request.url).origin) {
    throw new PushHttpError(403, 'origin-not-allowed');
  }
}

export async function readJsonObject(
  request: Request,
  maxBytes = 8 * 1024
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new PushHttpError(415, 'json-required');
  }

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new PushHttpError(413, 'body-too-large');
  }

  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new PushHttpError(413, 'body-too-large');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PushHttpError(400, 'invalid-json');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PushHttpError(400, 'json-object-required');
  }
  return parsed as Record<string, unknown>;
}
