import { NextRequest, NextResponse } from 'next/server';
import { SUPPORTED_MODELS } from '@/lib/models';
import { resolveDedicatedAccount } from '@/lib/antigravity';
import { checkAuth, handleOptions } from '@/lib/completions';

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

  const data = SUPPORTED_MODELS.map((m) => ({
    id: m.id,
    object: 'model',
    created: 1700000000,
    owned_by: `dedicated:${dedicated.spec.slug}`,
    permission: [],
    root: m.wireModel,
    parent: null,
    input_token_limit: m.contextWindow,
    ...(m.maxOutputTokens ? { output_token_limit: m.maxOutputTokens } : {}),
    ...(m.capabilities ? { capabilities: m.capabilities } : {}),
  }));

  return NextResponse.json({ object: 'list', data }, { headers: { 'Access-Control-Allow-Origin': '*' } });
}
