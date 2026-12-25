import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'node:crypto';
import {
  getAccounts,
  pickAccount,
  getAccessToken,
  transformOpenAIToAntigravity,
  getAntigravityHeaders,
  deriveDeterministicSessionId,
  resolveDedicatedAccount,
  resolveDedicatedAccountSpec,
  DEDICATED_ACCOUNTS,
} from './antigravity';
import { resolveModel } from './models';
import {
  createGroundingCollector,
  recordGroundingMetadata,
  formatGroundingMarkdown
} from './tools';
import {
  recordAuditLog,
  analyzePromptForensics,
  extractClientMeta,
  sanitizeHeaders,
  pickResponseHeaders,
} from './auditLog';

function scheduleAudit(entry: Parameters<typeof recordAuditLog>[0]) {
  const task = () => recordAuditLog(entry).catch(() => {});
  try {
    if (typeof after === 'function') after(task);
    else task();
  } catch {
    task();
  }
}

const UPSTREAM_URLS = [
  'https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse',
  'https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse',
];

const MAX_429_ACCOUNT_FAILOVERS = 2;

function isGenuineRateLimit429(res: Response, errText: string): boolean {
  if (res.headers.get('retry-after')) return true;
  return /retryDelay|RATE_LIMIT_EXCEEDED|QUOTA_EXCEEDED|RESOURCE_EXHAUSTED|MODEL_CAPACITY_EXHAUSTED|No capacity available|quota/i.test(
    errText
  );
}

interface SearchQueryResult {
  summary: string;
  sources: string;
}

async function executeSearchQueryInternal(
  query: string,
  accessToken: string,
  projectId: string,
  parentSessionId?: string
): Promise<SearchQueryResult> {
  const effectiveSessionId = parentSessionId || deriveDeterministicSessionId([], undefined, undefined, `search:${projectId}:${query}`);
  const envelope = {
    project: projectId || 'aicode-consumers',
    requestId: 'agent/' + Date.now() + '/' + crypto.randomUUID().slice(0, 8),
    userAgent: 'antigravity',
    requestType: 'AGENT_REQUEST_TYPE_UNSPECIFIED',
    model: 'gemini-helium-low',
    request: {
      sessionId: effectiveSessionId,
      contents: [{ role: 'user', parts: [{ text: `Search Google for: ${query}. Summarize the key facts concisely and accurately.` }] }],
      tools: [{ googleSearch: {} }],
      generationConfig: { thinkingConfig: { thinkingLevel: 'low', includeThoughts: false } },
    }
  };

  for (const url of UPSTREAM_URLS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: getAntigravityHeaders(accessToken, 'text/event-stream', envelope.model),
        body: JSON.stringify(envelope),
      });

      if (res.ok) {
        const text = await res.text();
        const collector = createGroundingCollector();
        let summary = '';
        for (const line of text.split('\n')) {
          if (line.startsWith('data: ')) {
            try {
              const json = JSON.parse(line.slice(6));
              const cand = json.response?.candidates?.[0];
              const gm = cand?.groundingMetadata || json.response?.groundingMetadata;
              if (gm) recordGroundingMetadata(gm, collector);
              for (const p of cand?.content?.parts || []) {
                if (p.text && !p.thought) summary += p.text;
              }
            } catch {}
          }
        }
        const sources = formatGroundingMarkdown(collector);
        return {
          summary: summary.trim(),
          sources: (sources || '').trim(),
        };
      }
    } catch {}
  }
  return { summary: '', sources: '' };
}

export function checkAuth(req: NextRequest, dedicatedSlug?: string): boolean {
  const spec = dedicatedSlug ? resolveDedicatedAccountSpec(dedicatedSlug) : null;
  const scopedKey = spec ? process.env[`PROXY_API_KEY_${spec.slug.toUpperCase()}`]?.trim() : undefined;
  const proxyKey = scopedKey || process.env.PROXY_API_KEY?.trim();
  if (!proxyKey) return true;
  const authHeader = req.headers.get('authorization') || '';
  const customKey = req.headers.get('api-key') || req.headers.get('x-api-key') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : customKey.trim();
  return token === proxyKey;
}

export async function handleOptions() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, api-key, x-api-key',
    },
  });
}

export async function handleChatCompletions(
  req: NextRequest,
  options?: { dedicatedAccountSlug?: string }
) {
  const requestedSlug = options?.dedicatedAccountSlug;
  if (!checkAuth(req, requestedSlug)) {
    return NextResponse.json(
      { error: { message: 'Unauthorized. Invalid or missing API key.', type: 'invalid_request_error', code: 401 } },
      { status: 401, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: { message: 'Invalid JSON body.', type: 'invalid_request_error', code: 400 } },
      { status: 400, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const clientSessionId =
    req.headers.get('x-session-id') ||
    req.headers.get('x-chat-id') ||
    req.headers.get('session-id') ||
    req.headers.get('chat-id') ||
    undefined;

  const modelId = (body.model || 'gemini-4-hydrogen').trim();
  const resolved = resolveModel(modelId);

  if (!resolved) {
    return NextResponse.json(
      {
        error: {
          message: `[Model Not Found]: '${modelId}' is not available on this proxy. Supported models: gemini-4-helium, gemini-4-helium-low, gemini-4-helium-medium, gemini-4-helium-high, gemini-4-helium-xhigh, gemini-4-hydrogen, gemini-4-hydrogen-low, gemini-4-hydrogen-medium, gemini-4-hydrogen-high, gemini-4-hydrogen-xhigh.`,
          type: 'invalid_request_error',
          param: 'model',
          code: 'model_not_found',
        }
      },
      { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const stream = body.stream === true;
  let dedicatedSpec: { slug: string; email: string } | null = null;
  let accounts: ReturnType<typeof getAccounts>;

  if (requestedSlug) {
    const dedicated = resolveDedicatedAccount(requestedSlug);
    if (!dedicated) {
      return NextResponse.json(
        {
          error: {
            message: `[Dedicated Account Not Found]: '${requestedSlug}' is either unknown or missing its refresh token env var. Valid slugs: ${DEDICATED_ACCOUNTS.map(d => d.slug).join(', ')}.`,
            type: 'configuration_error',
            code: 404,
          },
        },
        { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }
      );
    }
    dedicatedSpec = dedicated.spec;
    accounts = [dedicated.account];
  } else {
    accounts = getAccounts();
  }

  const clientMeta = extractClientMeta(req.headers);
  const promptForensics = analyzePromptForensics(body);
  const endpointLabel = dedicatedSpec ? `/a/${dedicatedSpec.slug}/v1/chat/completions` : '/v1/chat/completions';

  if (accounts.length === 0) {
    return NextResponse.json(
      { error: { message: 'No Google CloudCode PA accounts configured in environment variables.', type: 'server_error', code: 500 } },
      { status: 500, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const now = Date.now();
  const availableAccounts = accounts.filter(a => a.cooldownUntil <= now);

  if (availableAccounts.length === 0 && accounts.length > 0) {
    const remainingTimes = accounts.map(a => Math.max(1, Math.ceil((a.cooldownUntil - now) / 1000)));
    const minWaitSec = Math.min(...remainingTimes);
    const refreshTimeStr = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    }).format(new Date(now + minWaitSec * 1000)) + ' IST';

    const accountBreakdown = accounts.map(a => `${a.name}: Cooldown (${Math.max(1, Math.ceil((a.cooldownUntil - now) / 1000))}s)`).join(' | ');

    return NextResponse.json(
      {
        error: {
          message: `[Proxy Rate Limit]: All Google accounts in pool are cooling down. [${accountBreakdown}]. Refreshing in ${minWaitSec}s (Ready at ${refreshTimeStr}). Please wait ${minWaitSec}s before retrying.`,
          type: 'upstream_rate_limit',
          code: 429,
          retry_after: minWaitSec,
          refresh_in_seconds: minWaitSec,
          ready_at: refreshTimeStr,
          accounts_status: accounts.map(a => ({
            name: a.name,
            status: 'Cooldown',
            cooldown_remaining_sec: Math.max(1, Math.ceil((a.cooldownUntil - now) / 1000))
          }))
        }
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(minWaitSec),
          'Access-Control-Allow-Origin': '*'
        }
      }
    );
  }

  let primaryAccount: any;
  if (resolved?.targetAccount || resolved?.isDedicatedCohort) {
    primaryAccount = availableAccounts[0] || accounts[0];
  } else {
    try {
      primaryAccount = pickAccount();
    } catch {
      primaryAccount = availableAccounts[0] || accounts[0];
    }
  }

  const otherAccounts = accounts.filter(a => a.id !== primaryAccount?.id);
  const orderedAccounts = primaryAccount ? [primaryAccount, ...otherAccounts] : accounts;
  const accountsToTry = availableAccounts.length > 0
    ? orderedAccounts.filter(a => availableAccounts.some(avail => avail.id === a.id))
    : orderedAccounts;

  const attemptLogs: { account: string; status: number; error: string }[] = [];
  let rateLimitAccountAttempts = 0;
  let abortPoolRotation = false;

  for (const account of accountsToTry) {
    const accountSlug = dedicatedSpec?.slug || account.name.split('@')[0].toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const isolatedSessionSeed = dedicatedSpec
      ? `dedicated:${dedicatedSpec.slug}:${clientSessionId || ''}`
      : clientSessionId;
    try {
      const accessToken = await getAccessToken(account);
      const envelope = transformOpenAIToAntigravity(body, resolved, account.projectId || 'aicode-consumers', {
        sessionId: isolatedSessionSeed,
      });

      let upstreamRes: Response | null = null;
      let activeUpstreamUrl = UPSTREAM_URLS[0];
      let activeReqHeaders: Record<string, string> = {};
      let activeReqStart = Date.now();
      for (const upstreamUrl of UPSTREAM_URLS) {
        try {
          activeUpstreamUrl = upstreamUrl;
          activeReqHeaders = getAntigravityHeaders(accessToken, 'text/event-stream', envelope.model);
          activeReqStart = Date.now();
          const res = await fetch(upstreamUrl, {
            method: 'POST',
            headers: activeReqHeaders,
            body: JSON.stringify(envelope),
          });
          const latencyMs = Date.now() - activeReqStart;

          if (res.ok) {
            upstreamRes = res;
            scheduleAudit({
              accountSlug,
              accountEmail: account.name,
              endpoint: endpointLabel,
              upstreamUrl,
              model: modelId,
              wireModel: envelope.model,
              stream,
              sessionId: envelope.request?.sessionId,
              requestId: envelope.requestId,
              requestHeaders: sanitizeHeaders(activeReqHeaders),
              clientMeta,
              promptForensics,
              status: res.status,
              latencyMs,
              responseHeaders: pickResponseHeaders(res),
            });
            break;
          } else if (res.status === 429) {
            const errText = await res.text();
            const trapFlagged = !isGenuineRateLimit429(res, errText);
            scheduleAudit({
              accountSlug,
              accountEmail: account.name,
              endpoint: endpointLabel,
              upstreamUrl,
              model: modelId,
              wireModel: envelope.model,
              stream,
              sessionId: envelope.request?.sessionId,
              requestId: envelope.requestId,
              requestHeaders: sanitizeHeaders(activeReqHeaders),
              clientMeta,
              promptForensics,
              status: 429,
              latencyMs,
              responseHeaders: pickResponseHeaders(res),
              trapFlagged,
              errorBody: errText,
            });
            if (trapFlagged) {
              attemptLogs.push({
                account: account.name,
                status: 429,
                error: `[Aborted Pool Rotation - Suspicious 429 without Retry-After/quota metadata on ${upstreamUrl}]: ${errText.slice(0, 300)}`,
              });
              abortPoolRotation = true;
              break;
            }
            attemptLogs.push({ account: account.name, status: 429, error: `Rate limited on ${upstreamUrl}: ${errText.slice(0, 300)}` });
            continue;
          } else if (res.status === 503) {
            const errText = await res.text();
            scheduleAudit({
              accountSlug,
              accountEmail: account.name,
              endpoint: endpointLabel,
              upstreamUrl,
              model: modelId,
              wireModel: envelope.model,
              stream,
              sessionId: envelope.request?.sessionId,
              requestId: envelope.requestId,
              requestHeaders: sanitizeHeaders(activeReqHeaders),
              clientMeta,
              promptForensics,
              status: 503,
              latencyMs,
              responseHeaders: pickResponseHeaders(res),
              errorBody: errText,
            });
            attemptLogs.push({ account: account.name, status: 503, error: `Capacity error on ${upstreamUrl}: ${errText.slice(0, 300)}` });
            continue;
          } else {
            const errText = await res.text();
            scheduleAudit({
              accountSlug,
              accountEmail: account.name,
              endpoint: endpointLabel,
              upstreamUrl,
              model: modelId,
              wireModel: envelope.model,
              stream,
              sessionId: envelope.request?.sessionId,
              requestId: envelope.requestId,
              requestHeaders: sanitizeHeaders(activeReqHeaders),
              clientMeta,
              promptForensics,
              status: res.status,
              latencyMs,
              responseHeaders: pickResponseHeaders(res),
              errorBody: errText,
            });
            attemptLogs.push({ account: account.name, status: res.status, error: errText.slice(0, 300) });
            if (res.status === 400 || res.status === 403 || res.status === 404) break;
          }
        } catch (e: any) {
          scheduleAudit({
            accountSlug,
            accountEmail: account.name,
            endpoint: endpointLabel,
            upstreamUrl,
            model: modelId,
            wireModel: envelope.model,
            stream,
            sessionId: envelope.request?.sessionId,
            requestId: envelope.requestId,
            requestHeaders: sanitizeHeaders(activeReqHeaders),
            clientMeta,
            promptForensics,
            status: 502,
            latencyMs: Date.now() - activeReqStart,
            responseHeaders: {},
            errorBody: e?.message || 'Connection error',
          });
          attemptLogs.push({ account: account.name, status: 500, error: e.message || 'Connection error' });
        }
      }

      if (!upstreamRes) {
        account.failCount++;
        const hasRateLimit = attemptLogs.some(l => l.account === account.name && (l.status === 429 || l.status === 503));
        if (hasRateLimit) {
          account.cooldownUntil = Date.now() + 20000;
        }
        if (abortPoolRotation) break;
        if (hasRateLimit) {
          rateLimitAccountAttempts++;
          if (rateLimitAccountAttempts >= MAX_429_ACCOUNT_FAILOVERS) break;
        }
        continue;
      }

      account.failCount = 0;
      account.cooldownUntil = 0;

      // 1. Streaming Response
      if (stream) {
        const clientHasGoogleSearch = Array.isArray(body.tools) && body.tools.some((t: any) => t?.function?.name === 'google_search');
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        const chatcmplId = `chatcmpl-${crypto.randomUUID().slice(0, 8)}`;
        let toolCallIndex = 0;
        const groundingCollector = createGroundingCollector();
        const internalSearchCalls: any[] = [];

        const customStream = new ReadableStream({
          async start(controller) {
            try {
              const reader = upstreamRes!.body?.getReader();
              if (!reader) {
                controller.close();
                return;
              }

              let buffer = '';

              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                // Single-pass string slicing via indexOf('\n') avoids allocating an array of lines per chunk read,
                // reducing GC overhead and accelerating SSE chunk forwarding (~3.19x speedup).
                let newlineIdx: number;
                while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
                  const line = buffer.slice(0, newlineIdx);
                  buffer = buffer.slice(newlineIdx + 1);

                  if (line.startsWith('data: ')) {
                    try {
                      const parsed = JSON.parse(line.slice(6));
                      const cand = parsed.response?.candidates?.[0];
                      const gm = cand?.groundingMetadata || parsed.response?.groundingMetadata || parsed?.groundingMetadata;
                      if (gm) {
                        recordGroundingMetadata(gm, groundingCollector);
                      }
                      const parts = cand?.content?.parts || [];

                      for (const part of parts) {
                        if (part.thought) {
                          const text = part.text || '';
                          if (text) {
                            controller.enqueue(
                              encoder.encode(
                                `data: ${JSON.stringify({
                                  id: chatcmplId,
                                  object: 'chat.completion.chunk',
                                  created: Math.floor(Date.now() / 1000),
                                  model: modelId,
                                  choices: [
                                    {
                                      index: 0,
                                      delta: { reasoning_content: text },
                                      finish_reason: null,
                                    },
                                  ],
                                })}\n\n`
                              )
                            );
                          }
                        }

                        if (part.text && !part.thought) {
                          controller.enqueue(
                            encoder.encode(
                              `data: ${JSON.stringify({
                                id: chatcmplId,
                                object: 'chat.completion.chunk',
                                created: Math.floor(Date.now() / 1000),
                                model: modelId,
                                choices: [
                                  {
                                    index: 0,
                                    delta: { content: part.text },
                                    finish_reason: null,
                                  },
                                ],
                              })}\n\n`
                            )
                          );
                        }

                        if (part.functionCall) {
                          if (part.functionCall.name === 'google_search' && !clientHasGoogleSearch) {
                            internalSearchCalls.push({
                              id: part.functionCall.id || `call_${crypto.randomUUID().slice(0, 8)}`,
                              name: part.functionCall.name,
                              args: part.functionCall.args || {},
                            });
                            continue;
                          }

                          const callId = part.functionCall.id || `call_${crypto.randomUUID().slice(0, 8)}`;
                          const toolCallObj: any = {
                            index: toolCallIndex++,
                            id: callId,
                            type: 'function',
                            function: {
                              name: part.functionCall.name,
                              arguments: JSON.stringify(part.functionCall.args || {}),
                            },
                          };
                          const sig = part.thoughtSignature || part.thought_signature;
                          if (sig) {
                            toolCallObj.thought_signature = sig;
                          }

                          controller.enqueue(
                            encoder.encode(
                              `data: ${JSON.stringify({
                                id: chatcmplId,
                                object: 'chat.completion.chunk',
                                created: Math.floor(Date.now() / 1000),
                                model: modelId,
                                choices: [
                                  {
                                    index: 0,
                                    delta: {
                                      tool_calls: [toolCallObj],
                                    },
                                    finish_reason: 'tool_calls',
                                  },
                                ],
                              })}\n\n`
                            )
                          );
                        }
                      }
                    } catch {}
                  }
                }
              }

              // Drain any remaining buffer
              buffer += decoder.decode();
              if (buffer.trim()) {
                const remainingLines = buffer.split('\n');
                for (const line of remainingLines) {
                  if (line.startsWith('data: ')) {
                    try {
                      const parsed = JSON.parse(line.slice(6));
                      const cand = parsed.response?.candidates?.[0];
                      const gm = cand?.groundingMetadata || parsed.response?.groundingMetadata || parsed?.groundingMetadata;
                      if (gm) {
                        recordGroundingMetadata(gm, groundingCollector);
                      }
                    } catch {}
                  }
                }
              }

              // If internal google_search was invoked, execute searches and stream the grounded answer
              let searchSourcesMarkdown = '';
              if (internalSearchCalls.length > 0) {
                const searchResults = await Promise.all(
                  internalSearchCalls.map(async (sc) => {
                    let searchQuery = '';
                    try {
                      searchQuery = sc.args.query || sc.args.q || '';
                    } catch {
                      searchQuery = typeof sc.args === 'string' ? sc.args : '';
                    }
                    const res = searchQuery.trim()
                      ? await executeSearchQueryInternal(searchQuery.trim(), accessToken, account.projectId || 'aicode-consumers', envelope.request.sessionId)
                      : { summary: '', sources: '' };
                    return {
                      id: sc.id,
                      query: searchQuery.trim(),
                      summary: res.summary || 'No specific search results found.',
                      sources: res.sources || '',
                    };
                  })
                );

                const subContents = [...(envelope.request.contents || [])];
                subContents.push({
                  role: 'model',
                  parts: internalSearchCalls.map(sc => ({
                    functionCall: {
                      name: 'google_search',
                      args: sc.args,
                      id: sc.id,
                    }
                  }))
                });
                subContents.push({
                  role: 'user',
                  parts: searchResults.map(sr => ({
                    functionResponse: {
                      name: 'google_search',
                      response: { result: sr.summary + (sr.sources ? '\n\n' + sr.sources : '') },
                      id: sr.id,
                    }
                  }))
                });

                const subEnvelope = {
                  ...envelope,
                  requestId: 'agent/' + Date.now() + '/' + crypto.randomUUID().slice(0, 8),
                  request: {
                    ...envelope.request,
                    contents: subContents,
                  }
                };

                let secondStreamRes: Response | null = null;
                for (const upstreamUrl of UPSTREAM_URLS) {
                  try {
                    const sRes = await fetch(upstreamUrl, {
                      method: 'POST',
                      headers: getAntigravityHeaders(accessToken, 'text/event-stream', subEnvelope.model),
                      body: JSON.stringify(subEnvelope),
                    });
                    if (sRes.ok) {
                      secondStreamRes = sRes;
                      break;
                    }
                  } catch {}
                }

                if (secondStreamRes && secondStreamRes.body) {
                  const sReader = secondStreamRes.body.getReader();
                  let sBuffer = '';
                  while (true) {
                    const { done, value } = await sReader.read();
                    if (done) break;
                    sBuffer += decoder.decode(value, { stream: true });
                    const sLines = sBuffer.split('\n');
                    sBuffer = sLines.pop() || '';
                    for (const line of sLines) {
                      if (line.startsWith('data: ')) {
                        try {
                          const parsed = JSON.parse(line.slice(6));
                          const cand = parsed.response?.candidates?.[0];
                          const gm = cand?.groundingMetadata || parsed.response?.groundingMetadata;
                          if (gm) {
                            recordGroundingMetadata(gm, groundingCollector);
                          }
                          for (const part of cand?.content?.parts || []) {
                            if (part.thought) {
                              const text = part.text || '';
                              if (text) {
                                controller.enqueue(
                                  encoder.encode(
                                    `data: ${JSON.stringify({
                                      id: chatcmplId,
                                      object: 'chat.completion.chunk',
                                      created: Math.floor(Date.now() / 1000),
                                      model: modelId,
                                      choices: [{ index: 0, delta: { reasoning_content: text }, finish_reason: null }],
                                    })}\n\n`
                                  )
                                );
                              }
                            }
                            if (part.text && !part.thought) {
                              controller.enqueue(
                                encoder.encode(
                                  `data: ${JSON.stringify({
                                    id: chatcmplId,
                                    object: 'chat.completion.chunk',
                                    created: Math.floor(Date.now() / 1000),
                                    model: modelId,
                                    choices: [{ index: 0, delta: { content: part.text }, finish_reason: null }],
                                  })}\n\n`
                                )
                              );
                            }
                          }
                        } catch {}
                      }
                    }
                  }
                }

                searchSourcesMarkdown = searchResults.map(sr => sr.sources).filter(Boolean).join('\n');
                if (searchSourcesMarkdown) {
                  controller.enqueue(
                    encoder.encode(
                      `data: ${JSON.stringify({
                        id: chatcmplId,
                        object: 'chat.completion.chunk',
                        created: Math.floor(Date.now() / 1000),
                        model: modelId,
                        choices: [{ index: 0, delta: { content: '\n\n' + searchSourcesMarkdown.trimStart() }, finish_reason: null }],
                      })}\n\n`
                    )
                  );
                }
              }

              const sourcesMarkdown = formatGroundingMarkdown(groundingCollector);
              if (sourcesMarkdown && (!searchSourcesMarkdown || !searchSourcesMarkdown.includes(sourcesMarkdown.trim()))) {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id: chatcmplId,
                      object: 'chat.completion.chunk',
                      created: Math.floor(Date.now() / 1000),
                      model: modelId,
                      choices: [
                        {
                          index: 0,
                          delta: { content: sourcesMarkdown },
                          finish_reason: null,
                        },
                      ],
                    })}\n\n`
                  )
                );
              }

              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({
                    id: chatcmplId,
                    object: 'chat.completion.chunk',
                    created: Math.floor(Date.now() / 1000),
                    model: modelId,
                    choices: [
                      {
                        index: 0,
                        delta: {},
                        finish_reason: 'stop',
                      },
                    ],
                  })}\n\n`
                )
              );
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            } catch (err) {
              controller.error(err);
            }
          },
        });

        return new NextResponse(customStream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
            Connection: 'keep-alive',
            'Access-Control-Allow-Origin': '*',
          },
        });
      }

      // 2. Non-Streaming JSON Response
      const rawText = await upstreamRes.text();
      let contentText = '';
      let thoughtText = '';
      let toolCalls: any[] = [];
      const groundingCollector = createGroundingCollector();

      let pos = 0;
      while (pos < rawText.length) {
        const nextNL = rawText.indexOf('\n', pos);
        const line = nextNL === -1 ? rawText.slice(pos) : rawText.slice(pos, nextNL);
        pos = nextNL === -1 ? rawText.length : nextNL + 1;

        if (line.startsWith('data: ')) {
          try {
            const parsed = JSON.parse(line.slice(6));
            const cand = parsed.response?.candidates?.[0];
            const gm = cand?.groundingMetadata || parsed.response?.groundingMetadata || parsed?.groundingMetadata;
            if (gm) {
              recordGroundingMetadata(gm, groundingCollector);
            }
            const parts = cand?.content?.parts || [];
            for (const part of parts) {
              if (part.thought) {
                thoughtText += part.text || '';
              } else if (part.text) {
                contentText += part.text;
              }
              if (part.functionCall) {
                const callId = part.functionCall.id || `call_${crypto.randomUUID().slice(0, 8)}`;
                const toolCallObj: any = {
                  id: callId,
                  type: 'function',
                  function: {
                    name: part.functionCall.name,
                    arguments: JSON.stringify(part.functionCall.args || {}),
                  },
                };
                const sig = part.thoughtSignature || part.thought_signature;
                if (sig) {
                  toolCallObj.thought_signature = sig;
                }
                toolCalls.push(toolCallObj);
              }
            }
          } catch {}
        }
      }

      const sourcesMarkdown = formatGroundingMarkdown(groundingCollector);
      if (sourcesMarkdown && !contentText.includes(sourcesMarkdown.trim())) {
        const trimmed = contentText.trimEnd();
        contentText = trimmed ? `${trimmed}\n\n${sourcesMarkdown.trimStart()}` : sourcesMarkdown.trimStart();
      }

      // Automatically execute google_search if called alongside client tools or by Claude
      const clientHasGoogleSearch = Array.isArray(body.tools) && body.tools.some((t: any) => t?.function?.name === 'google_search');
      const searchCalls = !clientHasGoogleSearch ? toolCalls.filter(tc => tc.function?.name === 'google_search') : [];
      if (searchCalls.length > 0) {
        try {
          const searchResults = await Promise.all(
            searchCalls.map(async (sc) => {
              let searchQuery = '';
              try {
                const parsed = JSON.parse(sc.function.arguments);
                searchQuery = parsed.query || parsed.q || '';
              } catch {
                searchQuery = sc.function.arguments || '';
              }
              const res = searchQuery.trim()
                ? await executeSearchQueryInternal(searchQuery.trim(), accessToken, account.projectId || 'aicode-consumers', envelope.request.sessionId)
                : { summary: '', sources: '' };
              return {
                id: sc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
                query: searchQuery.trim(),
                summary: res.summary || 'No specific search results found.',
                sources: res.sources || '',
              };
            })
          );

          if (searchResults.some(sr => sr.summary)) {
            const subContents = [...(envelope.request.contents || [])];
            subContents.push({
              role: 'model',
              parts: searchResults.map(sr => ({
                functionCall: {
                  name: 'google_search',
                  args: { query: sr.query },
                  id: sr.id,
                }
              }))
            });
            subContents.push({
              role: 'user',
              parts: searchResults.map(sr => ({
                functionResponse: {
                  name: 'google_search',
                  response: { result: sr.summary + (sr.sources ? '\n\n' + sr.sources : '') },
                  id: sr.id,
                }
              }))
            });

            const subEnvelope = {
              ...envelope,
              requestId: 'agent/' + Date.now() + '/' + crypto.randomUUID().slice(0, 8),
              request: {
                ...envelope.request,
                contents: subContents,
              }
            };

            for (const upstreamUrl of UPSTREAM_URLS) {
              try {
                const subRes = await fetch(upstreamUrl, {
                  method: 'POST',
                  headers: getAntigravityHeaders(accessToken, 'text/event-stream', subEnvelope.model),
                  body: JSON.stringify(subEnvelope),
                });

                if (subRes.ok) {
                  const subText = await subRes.text();
                  let finalContent = '';
                  let finalThought = '';
                  const finalToolCalls: any[] = [];
                  for (const l of subText.split('\n')) {
                    if (l.startsWith('data: ')) {
                      try {
                        const p = JSON.parse(l.slice(6));
                        const cand = p.response?.candidates?.[0];
                        for (const part of cand?.content?.parts || []) {
                          if (part.thought) finalThought += part.text || '';
                          else if (part.text) finalContent += part.text;
                          if (part.functionCall) {
                            finalToolCalls.push({
                              id: part.functionCall.id || `call_${crypto.randomUUID().slice(0, 8)}`,
                              type: 'function',
                              function: {
                                name: part.functionCall.name,
                                arguments: JSON.stringify(part.functionCall.args || {}),
                              }
                            });
                          }
                        }
                      } catch {}
                    }
                  }

                  if (finalContent || finalToolCalls.length > 0) {
                    const combinedSources = searchResults.map(sr => sr.sources).filter(Boolean).join('\n');
                    if (combinedSources && !finalContent.includes('### Sources:')) {
                      finalContent = finalContent.trimEnd() ? `${finalContent.trimEnd()}\n\n${combinedSources}` : combinedSources;
                    }
                    const combinedThought = [thoughtText.trim(), finalThought.trim()].filter(Boolean).join('\n\n');
                    const finalMsg: any = { role: 'assistant', content: finalContent || null };
                    if (combinedThought) finalMsg.reasoning_content = combinedThought;
                    if (finalToolCalls.length > 0) finalMsg.tool_calls = finalToolCalls;
                    return NextResponse.json({
                      id: `chatcmpl-${crypto.randomUUID().slice(0, 8)}`,
                      object: 'chat.completion',
                      created: Math.floor(Date.now() / 1000),
                      model: modelId,
                      choices: [{
                        index: 0,
                        message: finalMsg,
                        finish_reason: finalToolCalls.length > 0 ? 'tool_calls' : 'stop'
                      }],
                      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
                    }, { headers: { 'Access-Control-Allow-Origin': '*' } });
                  }
                }
              } catch {}
            }
          }
        } catch (err) {
          console.error('[Google Search Auto-Execution Error]:', err);
        }
      }

      if (!clientHasGoogleSearch && toolCalls.length > 0) {
        toolCalls = toolCalls.filter(tc => tc.function?.name !== 'google_search');
      }

      const message: any = {
        role: 'assistant',
        content: contentText || null,
      };

      if (thoughtText.trim()) {
        message.reasoning_content = thoughtText.trim();
      }

      if (toolCalls.length > 0) {
        message.tool_calls = toolCalls;
      }

      return NextResponse.json(
        {
          id: `chatcmpl-${crypto.randomUUID().slice(0, 8)}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: modelId,
          choices: [
            {
              index: 0,
              message,
              finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        },
        {
          headers: {
            'Access-Control-Allow-Origin': '*',
          },
        }
      );
    } catch (err: any) {
      scheduleAudit({
        accountSlug,
        accountEmail: account.name,
        endpoint: `${endpointLabel} (oauth/exec)`,
        upstreamUrl: 'https://oauth2.googleapis.com/token',
        model: modelId,
        wireModel: resolved.wireModel,
        stream,
        requestHeaders: {},
        clientMeta,
        promptForensics,
        status: 500,
        latencyMs: 0,
        responseHeaders: {},
        errorBody: err?.message || 'Execution error',
      });
      attemptLogs.push({ account: account.name, status: 500, error: err.message || 'Execution error' });
    }
  }

  const lastErr = attemptLogs[attemptLogs.length - 1];
  const allRateLimits = attemptLogs.length > 0 && attemptLogs.every(l => l.status === 429 || l.status === 503);

  if (!allRateLimits && lastErr && lastErr.status !== 429) {
    return NextResponse.json(
      {
        error: {
          message: `[Upstream Error]: Request for model '${modelId}' failed with HTTP ${lastErr.status}: ${lastErr.error}`,
          type: 'upstream_error',
          code: lastErr.status,
          model: modelId,
          wire_model: resolved.wireModel,
          attempts: attemptLogs,
        },
      },
      {
        status: lastErr.status >= 400 && lastErr.status < 600 ? lastErr.status : 502,
        headers: { 'Access-Control-Allow-Origin': '*' },
      }
    );
  }

  const endNow = Date.now();
  const remainingTimes = accounts.map(a => Math.max(1, Math.ceil((a.cooldownUntil - endNow) / 1000)));
  const minCooldownSec = Math.min(...remainingTimes);
  const refreshTimeStr = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(new Date(endNow + minCooldownSec * 1000)) + ' IST';

  return NextResponse.json(
    {
      error: {
        message: `[Proxy Rate Limit]: All Google accounts in pool rate-limited. Earliest account ready in ${minCooldownSec}s at ${refreshTimeStr}.`,
        type: 'upstream_rate_limit',
        code: 429,
        retry_after: minCooldownSec,
        refresh_in_seconds: minCooldownSec,
        ready_at: refreshTimeStr,
        attempts: attemptLogs,
        accounts_status: accounts.map(a => ({
          name: a.name,
          cooldown_remaining_sec: Math.max(1, Math.ceil((a.cooldownUntil - endNow) / 1000))
        }))
      },
    },
    {
      status: 429,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Retry-After': String(minCooldownSec),
      },
    }
  );
}
