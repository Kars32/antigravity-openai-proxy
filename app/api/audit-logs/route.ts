import { NextRequest, NextResponse } from 'next/server';
import { DEDICATED_ACCOUNTS, resolveDedicatedAccountSpec } from '@/lib/antigravity';
import { checkAuth, handleOptions } from '@/lib/completions';
import { getAuditLogs, clearAuditLogs, isRedisAuditConfigured } from '@/lib/auditLog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return handleOptions();
}

export async function GET(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json(
      { error: { message: 'Unauthorized.', code: 401 } },
      { status: 401, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const { searchParams } = new URL(req.url);
  const rawAccount = searchParams.get('account') || undefined;
  const spec = rawAccount ? resolveDedicatedAccountSpec(rawAccount) : null;
  const limit = Number(searchParams.get('limit') || '100');
  const statusRaw = searchParams.get('status');
  const status = statusRaw ? Number(statusRaw) : undefined;
  const trapOnly = searchParams.get('trapOnly') === 'true' || searchParams.get('trapOnly') === '1';
  const banOnly = searchParams.get('banOnly') === 'true' || searchParams.get('banOnly') === '1';

  const { source, logs } = await getAuditLogs({
    accountSlug: spec?.slug || rawAccount,
    limit: Number.isFinite(limit) ? limit : 100,
    status: status !== undefined && Number.isFinite(status) ? status : undefined,
    trapOnly,
    banOnly,
  });

  return NextResponse.json(
    {
      success: true,
      source,
      redisConfigured: isRedisAuditConfigured(),
      dedicatedAccounts: DEDICATED_ACCOUNTS.map((d) => d.slug),
      count: logs.length,
      logs,
    },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}

export async function DELETE(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json(
      { error: { message: 'Unauthorized.', code: 401 } },
      { status: 401, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const { searchParams } = new URL(req.url);
  const rawAccount = searchParams.get('account') || undefined;
  const spec = rawAccount ? resolveDedicatedAccountSpec(rawAccount) : null;
  await clearAuditLogs(spec?.slug || rawAccount);

  return NextResponse.json(
    { success: true, message: spec ? `Cleared audit logs for ${spec.slug}.` : 'Cleared all audit logs.' },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}
