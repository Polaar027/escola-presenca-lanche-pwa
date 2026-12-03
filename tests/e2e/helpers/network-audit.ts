import type { Page, Request } from '@playwright/test';

export interface AuditedExternalRequest {
  url: string;
  method: string;
  resourceType: string;
  timestamp: string;
}

export interface NetworkAuditOptions {
  allowChromeExtension?: boolean;
  allowedOrigins?: string[];
}

export interface NetworkAuditHandle {
  getExternalRequests: () => AuditedExternalRequest[];
  assertZeroExternalRequests: () => void;
  reset: () => void;
  detach: () => void;
}

const DEFAULT_ALLOWED_ORIGINS = new Set<string>([
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]);

function isAllowedOrigin(
  origin: string,
  options: NetworkAuditOptions,
): boolean {
  if (!origin || origin === 'null') {
    return false;
  }
  if (DEFAULT_ALLOWED_ORIGINS.has(origin)) {
    return true;
  }
  if (options.allowedOrigins?.includes(origin)) {
    return true;
  }
  return false;
}

export function isAllowedRequestUrl(
  rawUrl: string,
  options: NetworkAuditOptions = {},
): boolean {
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('about:')) {
    return true;
  }
  if (rawUrl.startsWith('blob:')) {
    const innerRaw = rawUrl.slice('blob:'.length);
    try {
      const inner = new URL(innerRaw);
      return isAllowedOrigin(inner.origin, options);
    } catch {
      return false;
    }
  }
  if (
    (options.allowChromeExtension ?? true) &&
    rawUrl.startsWith('chrome-extension:')
  ) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    return isAllowedOrigin(parsed.origin, options);
  } catch {
    return false;
  }
}

export function attachExternalNetworkAudit(
  page: Page,
  options: NetworkAuditOptions = {},
): NetworkAuditHandle {
  const externalRequests: AuditedExternalRequest[] = [];

  const onRequest = (request: Request): void => {
    const url = request.url();
    if (!isAllowedRequestUrl(url, options)) {
      externalRequests.push({
        url,
        method: request.method(),
        resourceType: request.resourceType(),
        timestamp: new Date().toISOString(),
      });
    }
  };

  page.on('request', onRequest);

  return {
    getExternalRequests(): AuditedExternalRequest[] {
      return [...externalRequests];
    },
    assertZeroExternalRequests(): void {
      if (externalRequests.length > 0) {
        const formatted = externalRequests
          .map((r) => `  - [${r.method} ${r.resourceType}] ${r.url}`)
          .join('\n');
        throw new Error(
          `Detected ${externalRequests.length} unexpected external network request(s):\n${formatted}`,
        );
      }
    },
    reset(): void {
      externalRequests.length = 0;
    },
    detach(): void {
      page.off('request', onRequest);
    },
  };
}
