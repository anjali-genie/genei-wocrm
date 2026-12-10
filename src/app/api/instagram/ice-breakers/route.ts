import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { loadInstagramConfigForAccount } from '@/lib/instagram/config'
import { IG_MAX_ICE_BREAKERS, setIceBreakers } from '@/lib/instagram/api'

/**
 * PUT { ice_breakers: [{ question, answer? }] } → saves them and
 * publishes the questions to Instagram (empty list removes them).
 * A tap arrives as a postback with payload `ice_<index>`; the inbound
 * handler sends `answer` when one is set, otherwise the bots see the
 * question as the customer's message.
 */
export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => ({}))) as {
      ice_breakers?: Array<{ question?: string; answer?: string }>
    }
    const items = (body.ice_breakers ?? [])
      .map((i) => ({ question: (i.question ?? '').trim(), answer: (i.answer ?? '').trim() || null }))
      .filter((i) => i.question)
    if (items.length > IG_MAX_ICE_BREAKERS) {
      return NextResponse.json({ error: `Instagram allows at most ${IG_MAX_ICE_BREAKERS} questions.` }, { status: 400 })
    }
    if (items.some((i) => i.question.length > 80)) {
      return NextResponse.json({ error: 'Each question can be at most 80 characters.' }, { status: 400 })
    }
    if (items.some((i) => (i.answer ?? '').length > 1000)) {
      return NextResponse.json({ error: 'Each answer can be at most 1000 characters.' }, { status: 400 })
    }

    const admin = supabaseAdmin()
    const cfg = await loadInstagramConfigForAccount(admin, accountId)
    if (!cfg) return NextResponse.json({ error: 'Connect Instagram first.' }, { status: 400 })

    try {
      await setIceBreakers(
        cfg.token,
        items.map((i, idx) => ({ question: i.question, payload: `ice_${idx}` })),
      )
    } catch (err) {
      return NextResponse.json(
        { error: `Instagram: ${err instanceof Error ? err.message : String(err)}` },
        { status: 400 },
      )
    }
    const { error } = await admin
      .from('instagram_config')
      .update({ ice_breakers: items, updated_at: new Date().toISOString() })
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ice_breakers: items })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) return toErrorResponse(error)
    console.error('[instagram-ice-breakers] PUT failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
