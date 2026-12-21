import { NextRequest, NextResponse } from 'next/server';
import { SUPPORTED_MODELS } from '@/lib/models';
import { OPENCODE_MODELS } from '@/lib/opencode';
import { checkAuth, handleOptions } from '@/lib/completions';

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

  const data = SUPPORTED_MODELS.map(m => ({
    id: m.id,
    object: 'model',
    created: 1700000000,
    owned_by: m.tier?.includes('OpenCode') || OPENCODE_MODELS.some(om => om.id === m.id)
      ? 'opencode'
      : m.id.startsWith('claude') || m.id.startsWith('opus')
      ? 'anthropic'
      : 'google-antigravity',
    permission: [],
    root: m.wireModel,
    parent: null,
    input_token_limit: m.contextWindow,
    ...(m.maxOutputTokens ? { output_token_limit: m.maxOutputTokens } : {}),
    ...(m.capabilities ? { capabilities: m.capabilities } : {}),
  }));

  return NextResponse.json(
    { object: 'list', data },
    { headers: { 'Access-Control-Allow-Origin': '*' } }
  );
}
