import { SHOW_MEDIA } from '@lbss/shared';
import { forwardView } from '@/lib/forward-view';

export async function POST(request: Request, { params }: { params: Promise<{ postId: string }> }) {
  if (!SHOW_MEDIA) {
    return Response.json({ message: 'Post not found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return forwardView(request, 'articles', (await params).postId);
}
