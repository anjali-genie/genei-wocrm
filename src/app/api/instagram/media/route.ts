import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { loadInstagramConfigForAccount } from '@/lib/instagram/config'
import { listRecentMedia } from '@/lib/instagram/api'

/** GET → the connected account's latest posts/reels (for comment rules). */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const cfg = await loadInstagramConfigForAccount(supabaseAdmin(), accountId)
    if (!cfg) return NextResponse.json({ media: [], connected: false })
    try {
      const media = await listRecentMedia(cfg.token)
      return NextResponse.json({
        connected: true,
        media: media.map((m) => ({
          id: m.id,
          caption: (m.caption ?? '').slice(0, 120),
          type: m.media_product_type === 'REELS' ? 'reel' : (m.media_type ?? '').toLowerCase(),
          thumbnail: m.thumbnail_url ?? (m.media_type === 'IMAGE' ? m.media_url : null) ?? null,
          permalink: m.permalink ?? null,
          timestamp: m.timestamp ?? null,
        })),
      })
    } catch (err) {
      return NextResponse.json(
        { connected: true, media: [], error: err instanceof Error ? err.message : String(err) },
        { status: 200 },
      )
    }
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) return toErrorResponse(error)
    console.error('[instagram-media] GET failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
