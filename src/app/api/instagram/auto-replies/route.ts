import { NextResponse } from 'next/server'
import {
  ForbiddenError,
  UnauthorizedError,
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { cleanRule, type RuleInput } from '@/lib/instagram/rules'

/**
 * Instagram auto-reply rules (migration 067).
 *   GET                 → rules + the last 30 auto-replies sent (any member)
 *   POST   {rule}       → create (admin)
 *   PATCH  {id, ...}    → update (admin)
 *   DELETE ?id=…        → delete (admin)
 */

function authError(error: unknown) {
  if (error instanceof UnauthorizedError || error instanceof ForbiddenError) return toErrorResponse(error)
  return null
}

export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const admin = supabaseAdmin()
    const [rules, log] = await Promise.all([
      admin
        .from('instagram_auto_replies')
        .select('*')
        .eq('account_id', accountId)
        .order('created_at', { ascending: true }),
      admin
        .from('instagram_auto_reply_log')
        .select('dedupe_key, rule_id, ig_username, comment_text, status, error, created_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(30),
    ])
    if (rules.error) return NextResponse.json({ error: rules.error.message }, { status: 500 })
    return NextResponse.json({ rules: rules.data ?? [], log: log.data ?? [] })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-auto-replies] GET failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const cleaned = cleanRule((await request.json().catch(() => ({}))) as RuleInput, false)
    if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 })
    const { data, error } = await supabaseAdmin()
      .from('instagram_auto_replies')
      .insert({ ...cleaned.row, account_id: accountId })
      .select('*')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ rule: data }, { status: 201 })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-auto-replies] POST failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => ({}))) as RuleInput & { id?: string }
    if (!body.id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    const cleaned = cleanRule(body, true)
    if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 })
    const { data, error } = await supabaseAdmin()
      .from('instagram_auto_replies')
      .update({ ...cleaned.row, updated_at: new Date().toISOString() })
      .eq('id', body.id)
      .eq('account_id', accountId)
      .select('*')
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data) return NextResponse.json({ error: 'Rule not found' }, { status: 404 })
    return NextResponse.json({ rule: data })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-auto-replies] PATCH failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const id = new URL(request.url).searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    const { error } = await supabaseAdmin()
      .from('instagram_auto_replies')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ success: true })
  } catch (error) {
    const res = authError(error)
    if (res) return res
    console.error('[instagram-auto-replies] DELETE failed:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
