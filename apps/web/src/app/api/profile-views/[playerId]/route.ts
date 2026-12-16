import { forwardView } from '@/lib/forward-view';

export async function POST(request: Request, { params }: { params: Promise<{ playerId: string }> }) {
  return forwardView(request, 'players', (await params).playerId);
}
