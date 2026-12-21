import { NextRequest, NextResponse } from 'next/server';
import { resolveDedicatedAccountSpec } from '@/lib/antigravity';
import { checkAuth, handleOptions } from '@/lib/completions';
import { getAuditLogs, clearAuditLogs, isRedisAuditConfigured } from '@/lib/auditLog';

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

  const spec = resolveDedicatedAccountSpec(account);
  if (!spec) {
    return NextResponse.json(
      { error: { message: `Unknown dedicated account '${account}'.`, code: 404 } },
      { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  const { searchParams } = new URL(req.url);
  const limit = Number(searchParams.get('limit') || '100');
  const statusRaw = searchParams.get('status');
  const status = statusRaw ? Number(statusRaw) : undefined;
  const trapOnly = searchParams.get('trapOnly') === 'true' || searchParams.get('trapOnly') === '1';
  const banOnly = searchParams.get('banOnly') === 'true' || searchParams.get('banOnly') === '1';

  const { source, logs } = await getAuditLogs({
    accountSlug: spec.slug,
    limit: Number.isFinite(limit) ? limit : 100,
    status: status !== undefined && Number.isFinite(status) ? status : undefined,
    trapOnly,
    banOnly,
  });

  return NextResponse.json(
    {
      success: true,
      account: spec.slug,
      email: spec.email,
      source,
      redisConfigured: isRedisAuditConfigured(),
      count: logs.length,
      logs,
    },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}

export async function DELETE(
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

  const spec = resolveDedicatedAccountSpec(account);
  if (!spec) {
    return NextResponse.json(
      { error: { message: `Unknown dedicated account '${account}'.`, code: 404 } },
      { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }
    );
  }

  await clearAuditLogs(spec.slug);
  return NextResponse.json(
    { success: true, message: `Cleared audit logs for ${spec.slug}.` },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}
