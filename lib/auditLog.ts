import crypto from 'node:crypto';

export interface PromptForensics {
  messageCount: number;
  systemChars: number;
  totalChars: number;
  hasRfc2119: boolean;
  flaggedPatterns: string[];
  hasTools: boolean;
  toolNames: string[];
  mediaTypes: string[];
}

export interface AuditLogEntry {
  id: string;
  timestamp: number;
  istTime: string;
  accountSlug: string;
  accountEmail: string;
  endpoint: string;
  upstreamUrl: string;
  model: string;
  wireModel?: string;
  stream: boolean;
  sessionId?: string;
  requestId?: string;
  requestHeaders: Record<string, string>;
  clientMeta: {
    ip: string | null;
    country: string | null;
    userAgent: string | null;
  };
  promptForensics?: PromptForensics;
  status: number;
  latencyMs: number;
  responseHeaders: Record<string, string>;
  responseId?: string;
  traceId?: string;
  modelVersion?: string;
  trapFlagged: boolean;
  banDetected: boolean;
  validationRequired: boolean;
  errorBody?: string;
}

const MAX_LOGS_PER_ACCOUNT = 300;
const MAX_GLOBAL_LOGS = 500;
const REDIS_GLOBAL_KEY = 'agp:audit:all';
const REDIS_ACCT_PREFIX = 'agp:audit:';

const memoryByAccount = new Map<string, AuditLogEntry[]>();
const memoryGlobal: AuditLogEntry[] = [];

const KNOWN_FLAG_PATTERNS: [string, RegExp][] = [
  ['rfc_2119', /\brfc\s*2119\b/i],
  ['must_not_upper', /\bMUST NOT\b|\bSHALL NOT\b/],
  ['claude_code', /claude[- ]code|anthropic-cli/i],
  ['opencode', /\bopencode\b/i],
  ['cline_roo', /\bcline\b|\broo[- ]code\b/i],
  ['openclaw', /\bopenclaw\b/i],
  ['aider', /\baider\b/i],
  ['system_override', /ignore (all )?previous instructions|jailbreak/i],
  ['free_use', /\bfree use\b/i],
];

const INTERESTING_RES_HEADERS = [
  'retry-after',
  'date',
  'server',
  'server-timing',
  'x-goog-request-params',
  'x-gemini-service-tier',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-debug-tracking-id',
  'cf-ray',
  'alt-svc',
];

function formatIST(ts: number): string {
  try {
    return (
      new Date(ts).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour12: true,
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }) + ' IST'
    );
  } catch {
    return new Date(ts).toISOString();
  }
}

export function extractClientMeta(headers: Headers): AuditLogEntry['clientMeta'] {
  return {
    ip: headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || null,
    country: headers.get('x-vercel-ip-country') || null,
    userAgent: headers.get('user-agent')?.slice(0, 200) || null,
  };
}

export function sanitizeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (/authorization|cookie|token|key|secret/i.test(k)) continue;
    out[k] = String(v).slice(0, 300);
  }
  return out;
}

export function pickResponseHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of INTERESTING_RES_HEADERS) {
    const val = res.headers.get(name);
    if (val) out[name] = val.slice(0, 300);
  }
  res.headers.forEach((val, key) => {
    if ((key.startsWith('x-goog-') || key.startsWith('x-ratelimit-') || key.startsWith('x-gemini-')) && !out[key]) {
      out[key] = val.slice(0, 300);
    }
  });
  return out;
}

export function analyzePromptForensics(body: any): PromptForensics {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  let systemChars = 0;
  let totalChars = 0;
  let allText = '';
  const mediaSet = new Set<string>();

  for (const m of messages) {
    if (!m) continue;
    let txt = '';
    if (typeof m.content === 'string') {
      txt = m.content;
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part) continue;
        if (typeof part === 'string') {
          txt += part + '\n';
        } else if (part.type === 'text' && typeof part.text === 'string') {
          txt += part.text + '\n';
        } else if (part.inlineData?.mimeType || part.inline_data?.mime_type) {
          mediaSet.add(String(part.inlineData?.mimeType || part.inline_data?.mime_type));
        } else if (part.image_url) {
          mediaSet.add('image_url');
        } else if (part.audio_url || part.input_audio) {
          mediaSet.add('audio');
        } else if (part.video_url) {
          mediaSet.add('video_url');
        } else if (part.fileData?.mimeType || part.file_data?.mime_type) {
          mediaSet.add(String(part.fileData?.mimeType || part.file_data?.mime_type));
        } else if (part.type) {
          mediaSet.add(String(part.type));
        }
      }
    }
    totalChars += txt.length;
    if (m.role === 'system') systemChars += txt.length;
    if (allText.length < 250000) allText += txt + '\n';
  }

  const flaggedPatterns: string[] = [];
  for (const [label, re] of KNOWN_FLAG_PATTERNS) {
    if (re.test(allText)) flaggedPatterns.push(label);
  }

  const toolNames: string[] = [];
  if (Array.isArray(body?.tools)) {
    for (const t of body.tools) {
      const n = t?.function?.name || t?.type;
      if (n) toolNames.push(String(n));
    }
  }

  return {
    messageCount: messages.length,
    systemChars,
    totalChars,
    hasRfc2119: flaggedPatterns.includes('rfc_2119'),
    flaggedPatterns,
    hasTools: toolNames.length > 0,
    toolNames: toolNames.slice(0, 30),
    mediaTypes: [...mediaSet].slice(0, 20),
  };
}

async function redisPipeline(commands: (string | number)[][]): Promise<any[] | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;

  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

export async function recordAuditLog(
  input: Omit<AuditLogEntry, 'id' | 'timestamp' | 'istTime' | 'trapFlagged' | 'banDetected' | 'validationRequired'> & {
    trapFlagged?: boolean;
    banDetected?: boolean;
    validationRequired?: boolean;
  }
): Promise<AuditLogEntry> {
  const now = Date.now();
  const errStr = (input.errorBody || '').slice(0, 2500);
  const banDetected = input.banDetected ?? (input.status === 403 && /TOS_VIOLATION|disabled in this account/i.test(errStr));
  const validationRequired =
    input.validationRequired ?? (input.status === 403 && /VALIDATION_REQUIRED|Verify your account/i.test(errStr));
  const trapFlagged =
    input.trapFlagged ??
    (input.status === 429 &&
      !input.responseHeaders['retry-after'] &&
      !/retryDelay|RATE_LIMIT_EXCEEDED|QUOTA_EXCEEDED|RESOURCE_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED|No capacity available|quota/i.test(
        errStr
      ));

  const entry: AuditLogEntry = {
    id: `aud_${crypto.randomUUID().slice(0, 10)}`,
    timestamp: now,
    istTime: formatIST(now),
    ...input,
    errorBody: errStr || undefined,
    trapFlagged,
    banDetected,
    validationRequired,
  };

  // Always emit structured JSON line to Vercel Runtime Logs
  const logPayload = JSON.stringify({ tag: 'AGP_AUDIT', ...entry });
  if (entry.banDetected || entry.trapFlagged || entry.validationRequired || entry.status >= 400) {
    console.warn(logPayload);
  } else {
    console.log(logPayload);
  }

  // Per-account isolated memory ring buffer
  const acctList = memoryByAccount.get(entry.accountSlug) || [];
  acctList.unshift(entry);
  if (acctList.length > MAX_LOGS_PER_ACCOUNT) acctList.length = MAX_LOGS_PER_ACCOUNT;
  memoryByAccount.set(entry.accountSlug, acctList);

  memoryGlobal.unshift(entry);
  if (memoryGlobal.length > MAX_GLOBAL_LOGS) memoryGlobal.length = MAX_GLOBAL_LOGS;

  // Persist to Upstash Redis when configured (isolated list per account + global feed)
  const serialized = JSON.stringify(entry);
  const acctKey = `${REDIS_ACCT_PREFIX}${entry.accountSlug}`;
  await redisPipeline([
    ['LPUSH', acctKey, serialized],
    ['LTRIM', acctKey, 0, MAX_LOGS_PER_ACCOUNT - 1],
    ['LPUSH', REDIS_GLOBAL_KEY, serialized],
    ['LTRIM', REDIS_GLOBAL_KEY, 0, MAX_GLOBAL_LOGS - 1],
  ]);

  return entry;
}

export async function getAuditLogs(opts?: {
  accountSlug?: string;
  limit?: number;
  status?: number;
  trapOnly?: boolean;
  banOnly?: boolean;
}): Promise<{ source: 'redis' | 'memory'; logs: AuditLogEntry[] }> {
  const limit = Math.max(1, Math.min(MAX_GLOBAL_LOGS, opts?.limit ?? 100));
  const redisKey = opts?.accountSlug ? `${REDIS_ACCT_PREFIX}${opts.accountSlug}` : REDIS_GLOBAL_KEY;
  const maxFetch = opts?.accountSlug ? MAX_LOGS_PER_ACCOUNT : MAX_GLOBAL_LOGS;

  let source: 'redis' | 'memory' = 'memory';
  let items: AuditLogEntry[] = [];

  const res = await redisPipeline([['LRANGE', redisKey, 0, maxFetch - 1]]);
  const rawList = res?.[0]?.result;
  if (Array.isArray(rawList)) {
    source = 'redis';
    for (const raw of rawList) {
      try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed.status === 'number') items.push(parsed);
      } catch {}
    }
  } else {
    items = opts?.accountSlug ? [...(memoryByAccount.get(opts.accountSlug) || [])] : [...memoryGlobal];
  }

  if (opts?.status !== undefined && Number.isFinite(opts.status)) {
    items = items.filter((l) => l.status === opts.status);
  }
  if (opts?.trapOnly) items = items.filter((l) => l.trapFlagged);
  if (opts?.banOnly) items = items.filter((l) => l.banDetected || l.validationRequired);

  return { source, logs: items.slice(0, limit) };
}

export async function clearAuditLogs(accountSlug?: string): Promise<void> {
  if (accountSlug) {
    memoryByAccount.delete(accountSlug);
    await redisPipeline([['DEL', `${REDIS_ACCT_PREFIX}${accountSlug}`]]);
    return;
  }
  memoryByAccount.clear();
  memoryGlobal.length = 0;
  await redisPipeline([['DEL', REDIS_GLOBAL_KEY]]);
}

export function isRedisAuditConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim());
}
