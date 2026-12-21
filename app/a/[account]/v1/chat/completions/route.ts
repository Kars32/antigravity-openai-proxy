import { NextRequest } from 'next/server';
import { handleChatCompletions, handleOptions } from '@/lib/completions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function OPTIONS() {
  return handleOptions();
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ account: string }> }
) {
  const { account } = await context.params;
  return handleChatCompletions(req, { dedicatedAccountSlug: account });
}
