import { NextRequest, NextResponse } from 'next/server';
import { resolveDedicatedAccount } from '@/lib/antigravity';
import { checkAuth, handleOptions } from '@/lib/completions';
import { SUPPORTED_MODELS } from '@/lib/models';
import { isRedisAuditConfigured } from '@/lib/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return handleOptions();
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ account: string }> }
) {
  const { account } = await context.params;
  if (!checkAuth(req, account)) {
    return NextResponse.json(
      { error: { message: 'Unauthorized.', code: 401 } },
      { status: 401, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const dedicated = resolveDedicatedAccount(account);
  if (!dedicated) {
    return NextResponse.json(
      { error: { message: `Dedicated account '${account}' is not configured.`, code: 404 } },
      { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const now = Date.now();
  return NextResponse.json(
    {
      status: 'online',
      mode: 'dedicated-single-account',
      slug: dedicated.spec.slug,
      email: dedicated.account.name,
      projectId: dedicated.account.projectId,
      isCoolingDown: dedicated.account.cooldownUntil > now,
      cooldownRemainingSec: Math.max(0, Math.ceil((dedicated.account.cooldownUntil - now) / 1000)),
      failCount: dedicated.account.failCount,
      redisAuditConfigured: isRedisAuditConfigured(),
      modelsCount: SUPPORTED_MODELS.length,
      endpoints: {
        base: `/a/${dedicated.spec.slug}/v1`,
        chat: `/a/${dedicated.spec.slug}/v1/chat/completions`,
        models: `/a/${dedicated.spec.slug}/v1/models`,
        images: `/a/${dedicated.spec.slug}/v1/images/generations`,
        logs: `/a/${dedicated.spec.slug}/logs`,
      },
      timestamp: new Date().toISOString(),
    },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}
