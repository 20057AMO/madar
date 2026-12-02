import { HOST_PORT_MANAGER_PORT } from './server-port-core';

export interface DashboardPortOperation {
  id: string;
  status: 'queued' | 'running' | 'rolling_back' | 'succeeded' | 'failed';
  stage: string;
  previousPort: number;
  targetPort: number;
  errorCode: string | null;
  updatedAt: string;
}

export interface DashboardPortManagerInfo {
  available: true;
  tls: boolean;
  latestOperation: DashboardPortOperation | null;
}

export class PortManagerError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'PortManagerError';
  }
}

const PORT_MANAGER_URL = `http://host.docker.internal:${HOST_PORT_MANAGER_PORT}`;
const OPERATION_ID = /^[a-f0-9]{32}$/;
const OPERATION_STATUSES = new Set(['queued', 'running', 'rolling_back', 'succeeded', 'failed']);

function isPortOperation(value: unknown): value is DashboardPortOperation {
  if (typeof value !== 'object' || value === null) return false;
  const operation = value as Record<string, unknown>;
  return typeof operation.id === 'string'
    && OPERATION_ID.test(operation.id)
    && typeof operation.status === 'string'
    && OPERATION_STATUSES.has(operation.status)
    && typeof operation.stage === 'string'
    && Number.isSafeInteger(operation.previousPort)
    && Number.isSafeInteger(operation.targetPort)
    && (typeof operation.errorCode === 'string' || operation.errorCode === null)
    && typeof operation.updatedAt === 'string';
}

function isManagerInfo(value: unknown): value is DashboardPortManagerInfo {
  if (typeof value !== 'object' || value === null) return false;
  const info = value as Record<string, unknown>;
  return info.available === true
    && typeof info.tls === 'boolean'
    && (info.latestOperation === null || isPortOperation(info.latestOperation));
}

function managerToken(): string {
  const token = process.env.WSD_PORT_MANAGER_TOKEN;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    throw new PortManagerError('Automatic port changes are not configured', 503);
  }
  return token;
}

async function requestManager<T>(
  path: string,
  method: 'GET' | 'POST',
  isResult: (value: unknown) => value is T,
  body?: unknown,
): Promise<T> {
  const token = managerToken();
  let response: Response;
  try {
    response = await fetch(`${PORT_MANAGER_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new PortManagerError('Automatic port manager is unavailable', 503);
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new PortManagerError('Automatic port manager returned an invalid response', 502);
  }
  if (!response.ok) {
    const rawCode = typeof result === 'object' && result !== null && 'error' in result
      ? result.error
      : null;
    const code = typeof rawCode === 'string' && /^[a-z_]{1,64}$/.test(rawCode) ? rawCode : 'manager_error';
    const statusCode = response.status === 400 || response.status === 404 || response.status === 409
      ? response.status
      : 503;
    throw new PortManagerError(code, statusCode);
  }
  if (!isResult(result)) {
    throw new PortManagerError('Automatic port manager returned an invalid response', 502);
  }
  return result;
}

export function getDashboardPortManagerInfo(): Promise<DashboardPortManagerInfo> {
  return requestManager('/v1/health', 'GET', isManagerInfo);
}

export function startDashboardPortChange(port: number, expectedPort: number): Promise<DashboardPortOperation> {
  return requestManager('/v1/port-change', 'POST', isPortOperation, { port, expectedPort });
}

export function getDashboardPortChange(operationId: string): Promise<DashboardPortOperation> {
  if (!OPERATION_ID.test(operationId)) {
    throw new PortManagerError('Invalid port change operation', 400);
  }
  return requestManager(`/v1/port-change/${operationId}`, 'GET', isPortOperation);
}
