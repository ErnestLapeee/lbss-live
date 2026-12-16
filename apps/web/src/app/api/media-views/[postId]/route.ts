import { forwardView } from '@/lib/forward-view';

export async function POST(request: Request, { params }: { params: Promise<{ postId: string }> }) {
  return forwardView(request, 'articles', (await params).postId);
}
