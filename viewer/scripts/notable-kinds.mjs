/* Lightweight group Digest taxonomy constants shared by the Editor Pass
   contract (notables-llm.mjs) and the read model (notables.mjs). Kept free
   of db/embed imports so server.mjs can load the read path cheaply. */

export const NOTABLE_KINDS = ['release', 'live', 'roster', 'solo', 'milestone']
export const NOTABLE_KIND_RANK = Object.fromEntries(NOTABLE_KINDS.map((k, i) => [k, i]))

/* Shared domain-kind rubric (group Digest Editor Pass + monthly member
   digest notables). Wording is duplicated verbatim into prompts; tests pin
   both the constants and prompt hashes. */
export const NOTABLE_KIND_DEFS = {
  release:
    'single/album/song/music-video announcements and releases; Senbatsu, formation, center and track/video reveals',
  live:
    'concert/tour announcements, kickoffs and finales, festivals, Kohaku appearances, stage/arena events',
  roster:
    'graduations, graduation ceremonies, captain/role appointments, hiatuses and returns, new accounts/generations',
  solo:
    'photobooks, new acting/MC/regular media/ambassador roles, magazine covers and career debuts (exclude routine guest episodes and non-cover plugs)',
  milestone:
    'group/generation anniversaries, birthdays, career firsts, and numerical records (charts, views, blog-post counts)',
}

export const NOTABLE_INCLUSION_RULES =
  'Only include group-level happenings that clear this bar: new announcements, events, releases, roles, ' +
  'milestones and notable achievements. Exclude routine diary chatter, greetings, countdown hype, ' +
  'ticket/meet-and-greet application rounds, merchandise/cafe plugs and non-cover magazine mentions. ' +
  'If a month has no qualifying happenings, return empty storylines (and only attachments that belong ' +
  'to an open storyline).'

/** Stable storyline id anchored on (site, lead post). */
export function notableStorylineId(site, anchorPostId) {
  const s = String(site ?? '').trim().toLowerCase()
  const id = String(anchorPostId ?? '').trim()
  if (!s || !id) throw new Error('notableStorylineId: site and anchorPostId required')
  return `${s}:${id}`
}
