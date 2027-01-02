/* Inline SVGs so the viewer needs no icon package.
   Stroke icons use currentColor via CSS; header icons are filled.

   The five tab icons are traced from the official app's bottom nav
   (screenshots 2026-11): bold ~2.1 strokes, speech bubble with tail at
   bottom-right, document with round-cap lines, left-facing megaphone with
   grip, org logo as the Official icon (nogizaka: filled triangle with
   knocked-out "46"; sakurazaka: outlined layered triangle with "46";
   hinatazaka: sakura's layered pair with nogi's filled triangle on top).
   The front triangle + "46" share the SAME coordinates in all three
   (nogizaka's M19.3 3.9v16H6.1 / 46 at 14.4,18.3) so switching sites
   doesn't shift the mark; only the back triangle and fill style differ.
   Sakurazaka's back triangle is hinatazaka's (+2.1,+3.0 offset, right +
   bottom edges only — no hypotenuse, so the "46" is never crossed).
   bell with separate clapper circle; sakurazaka's last tab is "Fanclub"
   (leaf-bud emblem) instead of Info. The Info tab itself uses the mockup's
   circled-i mark rather than the official app's bell. */

const S = 'viewBox="0 0 24 24"'

export const icons: Record<string, string> = {

  /* the lightbox's close glyph: a drawn cross, not the ✕ character. Text
     glyphs hang off the font's baseline, so their ink lands below the box
     centre and drifts between the platforms' system fonts — next to the
     download arrow (an SVG, exactly centred) the ✕ always read a couple of
     pixels low. Both controls center a 24-box the same way now. */
  xmark: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5.7 5.7 18.3 18.3M18.3 5.7 5.7 18.3"/></svg>`,

  /* padlock for the login gate (currentColor so it works on any background) */
  lock: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="5.2" y="10.2" width="13.6" height="9.6" rx="2"/><path d="M8.3 10.2V7.5a3.7 3.7 0 0 1 7.4 0v2.7"/><circle cx="12" cy="15" r="1.4" fill="currentColor" stroke="none"/></svg>`,
  talk: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round"><path d="M6.1 4.3h11.8c1 0 1.8.8 1.8 1.8v7.8c0 1-.8 1.8-1.8 1.8h-2.9v4.9l-2.9-4.9H6.1c-1 0-1.8-.8-1.8-1.8V6.1c0-1 .8-1.8 1.8-1.8z"/></svg>`,
  blog: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><rect x="4.9" y="3.9" width="14.2" height="16.2" rx="1.6" stroke-linejoin="round"/><path d="M8.4 8.4h7.2M8.4 12h7.2M8.4 15.6h7.2"/></svg>`,
  /* Notable tab: sparkle/star for the shared notable-post digest */
  notable: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M12 3.4l2.6 5.3 5.8.9-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.9z"/></svg>`,
  news: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"><path d="M6.6 10.4 20 4.4v15.2L6.6 13.6z"/><path d="M4.1 9.2h2.5v5.6H4.1z"/><path d="M8.6 14.9v2.5c0 .7.6 1.3 1.3 1.3h.9c.7 0 1.3-.6 1.3-1.3v-2.5"/></svg>`,
  official: `<svg ${S}><path fill="currentColor" stroke="none" d="M19.3 3.9v16H6.1z"/><text x="14.4" y="18.3" font-size="5" font-weight="700" text-anchor="middle" fill="var(--bar, #fff)" stroke="none">46</text></svg>`,
  'official-saka': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"><path d="M21.4 6.9v16H8.2"/><path d="M19.3 3.9v16H6.1z"/><text x="14.4" y="18.3" font-size="5" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">46</text></svg>`,
  /* hinatazaka: sakura's layered pair, but the TOP triangle is nogi's filled
     "46" one (the icon hinata had before). The back triangle copies the
     filled one's size, offset down-right like sakura's, and — like sakura's
     back triangle — draws only its right + bottom edges (no hypotenuse), so
     the knockout "46" is never crossed by a back stroke. */
  'official-hinata': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linejoin="round"><path d="M21.4 6.9v16H8.2"/><path fill="currentColor" stroke="none" d="M19.3 3.9v16H6.1z"/><text x="14.4" y="18.3" font-size="5" font-weight="700" text-anchor="middle" fill="var(--bar, #fff)" stroke="none">46</text></svg>`,
  info: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>`,
  /* media-list tab icons (official app: picture / film / speaker) */
  grid: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>`,
  photo: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="9.5" r="1.6" fill="currentColor" stroke="none"/><path d="M5.5 17.5 10.5 12l3.5 3.5 2.5-2.5 2.5 2.5" stroke-linecap="round"/></svg>`,
  film: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M3.5 15.5h17" stroke-linecap="round"/><path d="M7 18v-2.5M12 18v-2.5M17 18v-2.5"/><path d="M10 8.2v4.6l4-2.3z" fill="currentColor" stroke="none"/></svg>`,
  voice: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M4 9.5v5h3l4.5 3.8V5.7L7 9.5H4z"/><path d="M15 9a4.2 4.2 0 0 1 0 6"/><path d="M17.5 7a7 7 0 0 1 0 10"/></svg>`,
  back: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>`,
  forward: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>`,
  play: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg>`,
  pause: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4h4v16H7zM13 4h4v16h-4z"/></svg>`,
  mute: `<svg ${S} fill="currentColor"><path d="M4 9h3l4-4v14l-4-4H4z"/><path d="M15 9.5 20 15M20 9.5 15 15" stroke="currentColor" stroke-width="1.8" fill="none"/></svg>`,
  download: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v11"/><path d="M7.5 11.5 12 16l4.5-4.5"/><path d="M5 19.5h14"/></svg>`,
  /* month/year archive calendar (BlogMember header trigger) */
  calendar: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.6" y="5.2" width="16.8" height="15.2" rx="2.2"/><path d="M3.6 9.8h16.8M8.2 3.4v3.4M15.8 3.4v3.4"/></svg>`,
  /* lightbox zoom toggle (touch + non-gesture path): magnifier with + / − */
  'zoom-in': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6"/><path d="m15.3 15.3 4.6 4.6M8.3 10.8h5M10.8 8.3v5"/></svg>`,
  'zoom-out': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6"/><path d="m15.3 15.3 4.6 4.6M8.3 10.8h5"/></svg>`,
  /* touch lightbox video controls: fullscreen enter / exit */
  fullscreen: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg>`,
  'fullscreen-exit': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5"/></svg>`,
  'chevron-down': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v15"/><path d="M6 13.5 12 19.5l6-6"/></svg>`,
  /* pure chevron (no stem) for the filter sheet's accordion rows — the
     stemmed arrow above reads as "scroll down" in Thread, not "expand" */
  chevron: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
  /* the message menu dots (official app: horizontal ··· at the row's end) */
  kebab: `<svg ${S}><circle cx="5" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.9" fill="currentColor" stroke="none"/></svg>`,
  link: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9.5 14.5 14.5 9.5"/><path d="M11 6.5 12.8 4.7a4 4 0 0 1 5.7 5.7L16.6 12.3"/><path d="M13 17.5 11.2 19.3a4 4 0 0 1-5.7-5.7L7.4 11.7"/></svg>`,
  check: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 10 17.5 19 7"/></svg>`,
  /* the filter sheet's partial (mixed) tri-state check: a dash between the check
     and the greyed-out off state */
  minus: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 12h12"/></svg>`,
  /* the official Blogs ⇅ sort icon: up + down arrow pair */
  sort: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 20V5.5"/><path d="M4.5 9 8 5l3.5 4"/><path d="M16 4v14.5"/><path d="M12.5 15l3.5 4 3.5-4"/></svg>`,
  /* dark-mode toggle (Talk + Blogs headers): moon shows in light mode (tap
     for dark), sun in dark — the header icons inherit the head fg */
  moon: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.2 14.3A8.4 8.4 0 0 1 9.7 3.8a8.4 8.4 0 1 0 10.5 10.5z"/></svg>`,
  sun: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.3"/><path d="M12 2.7v2.1M12 19.2v2.1M2.7 12h2.1M19.2 12h2.1M5.4 5.4l1.5 1.5M17.1 17.1l1.5 1.5M18.6 5.4l-1.5 1.5M6.9 17.1l-1.5 1.5"/></svg>`,
  /* view-filter funnel (Blogs header, right of the ⇅ sort icon — the menu
     it opens is filters-only: graduated toggle, per-generation, Reset) */
  filter: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 4.5h15.6l-6.3 7.4v6.6l-3 2v-8.6z"/></svg>`,
  /* settings cog — kept for callers that still want the old gear glyph */
  gear: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.1"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56h.01a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03z"/></svg>`,
  /* Display Settings shell control (3.5): two adjustment sliders */
  sliders: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.1" stroke-width="1.9"/><circle cx="9" cy="17" r="2.1" stroke-width="1.9"/></svg>`,
  /* Theme: System option (3.5) — a display following the device */
  system: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="4.8" width="17.2" height="11.8" rx="2"/><path d="M8.4 20h7.2M12 16.6V20"/></svg>`,
  /* magnifier (member-scoped search: thread header, blog-scope entries) */
  search: `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="11" cy="11" r="6.2"/><path d="m15.6 15.6 4.6 4.6"/></svg>`,
  /* the chat-app ja→en mark: ionicons' “language” glyph (the supplied
     language-svgrepo-com.svg is the filled ionicons v5 icon; this is its
     outline form, same silhouette). Authored in the 512 viewBox, with the
     stroke scaled to 2 at the set's 24-viewBox scale (42.67/512 ≈ 2/24), so
     at the 18px chip size the mark weighs ~1.5px — the same as the text
     icons beside it, not a bold filled glyph. */
  translate: `<svg viewBox="0 0 512 512" fill="none" stroke="currentColor" stroke-width="42.67" stroke-linecap="round" stroke-linejoin="round"><path d="M48 112h288M192 64v48M272 448l96-224 96 224M301.5 384h133M281.3 112S257 206 199 277 80 384 80 384"/><path d="M256 336s-35-27-72-75-56-85-56-85"/></svg>`,

  /* 5.4: inline stroke replacements for the last Font Awesome Solid glyphs */
  'angles-left': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 6 5.5 12l6 6M18.5 6l-6 6 6 6"/></svg>`,
  'angles-right': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 6l6 6-6 6M5.5 6l6 6-6 6"/></svg>`,
  'comment-dots': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M6.1 4.3h11.8c1 0 1.8.8 1.8 1.8v7.8c0 1-.8 1.8-1.8 1.8h-2.9v4.9l-2.9-4.9H6.1c-1 0-1.8-.8-1.8-1.8V6.1c0-1 .8-1.8 1.8-1.8z"/><circle cx="8.5" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="10.5" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10.5" r="1" fill="currentColor" stroke="none"/></svg>`,
  images: `<svg ${S} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="7.2" y="7.2" width="12.6" height="11.6" rx="2"/><path d="M4.6 16.8V6.3A1.8 1.8 0 0 1 6.4 4.5h10.4"/><circle cx="10.6" cy="10.8" r="1.15" fill="currentColor" stroke="none"/><path d="m19.8 17.2-3.4-3.4-5.2 5"/></svg>`,
  'volume-xmark': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 9.5v5h3l4.5 3.8V5.7L7 9.5H4z"/><path d="M15.5 9.5 20 14M20 9.5l-4.5 4.5"/></svg>`,
  'volume-low': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 9.5v5h3l4.5 3.8V5.7L7 9.5H4z"/><path d="M14.8 9.9a3.1 3.1 0 0 1 0 4.2"/></svg>`,
  'volume-medium': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 9.5v5h3l4.5 3.8V5.7L7 9.5H4z"/><path d="M14.6 9.2a4 4 0 0 1 0 5.6"/><path d="M17.2 7.3a6.8 6.8 0 0 1 0 9.4"/></svg>`,
  'volume-high': `<svg ${S} fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 9.5v5h3l4.5 3.8V5.7L7 9.5H4z"/><path d="M14.4 9a3.8 3.8 0 0 1 0 6"/><path d="M16.9 7a6.8 6.8 0 0 1 0 10"/><path d="M19.4 5.1a9.4 9.4 0 0 1 0 13.8"/></svg>`,

}

export const icon = (name: string) => {
  const svg = icons[name]
  if (!svg) return ''
  return svg.startsWith('<svg ') && !svg.includes('aria-hidden=')
    ? svg.replace('<svg ', '<svg aria-hidden="true" ')
    : svg
}
