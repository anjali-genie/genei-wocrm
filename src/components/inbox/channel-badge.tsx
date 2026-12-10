/** Small "Instagram" pill shown next to a contact's name for IG chats. */
export function ChannelBadge() {
  return (
    <span
      title="Instagram"
      className="inline-flex shrink-0 items-center rounded-full bg-gradient-to-r from-[#f58529] via-[#dd2a7b] to-[#8134af] px-1.5 py-px text-[9px] font-semibold leading-4 text-white"
    >
      Instagram
    </span>
  )
}

/** "From ad" pill for chats that started from a click-to-message ad. */
export function AdReferralBadge({
  referral,
}: {
  referral: { ad_title?: string | null; ad_id?: string | null; source?: string | null } | null | undefined
}) {
  if (!referral) return null
  const label = referral.ad_title?.trim() || (referral.ad_id ? `Ad ${referral.ad_id}` : "Ad")
  return (
    <span
      title={`Started from ad: ${label}`}
      className="inline-flex max-w-[160px] shrink-0 items-center gap-1 truncate rounded-full border border-amber-500/40 bg-amber-500/10 px-1.5 py-px text-[9px] font-semibold leading-4 text-amber-500"
    >
      📣 <span className="truncate">From ad: {label}</span>
    </span>
  )
}
