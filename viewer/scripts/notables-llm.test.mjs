// @vitest-environment node
/* notables-llm.mjs — frozen Editor Pass contract for the group Digest feed:
   taxonomy/rubric prompt pin, JSON schema, stable storyline ids, and strict
   citation/attachment validation. */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  NOTABLE_INCLUSION_RULES,
  NOTABLE_INSTR,
  NOTABLE_KIND_DEFS,
  NOTABLE_KIND_RANK,
  NOTABLE_KINDS,
  NOTABLE_PROMPT_ID,
  NOTABLE_SCHEMA,
  NotableValidationError,
  guardNotablePass,
  notableMonthInputHash,
  notablePassMessages,
  notablePassOutputText,
  notableStorylineId,
  validateNotablePass,
} from './notables-llm.mjs'

const sha = (s) => createHash('sha256').update(s).digest('hex')

const baseOpts = {
  allowedPostIds: ['1', '2', '3', '4', '5'],
  openStorylineIds: ['nogizaka46:90'],
}

const validPass = {
  storylines: [
    {
      kind: 'release',
      title: "43rd Single 'Kimi Loss' Formation Announced",
      summary: 'Nogizaka46 revealed the formation and centers for the 43rd single.',
      significance: 'New single formation reveal',
      anchor_post_id: '1',
      post_ids: ['1', '2', '2'],
      key_posts: [{ post_id: '1', member_name: 'Nagi Inoue', angle: 'Named center' }],
    },
  ],
  attachments: [
    {
      storyline_id: 'nogizaka46:90',
      post_id: '4',
      member_key: 'm_a',
      angle: 'Reflected on the ceremony',
    },
  ],
}

describe('frozen Editor Pass prompt + taxonomy', () => {
  it('pins the prompt id and prompt text hash', () => {
    expect(NOTABLE_PROMPT_ID).toBe('notable-pass-v5')
    expect(sha(NOTABLE_INSTR)).toBe('d1c01fb6a8a2f6d23a27b6085a7fafc197f956884aba8bb88dc21a1816ee2b7b')
  })

  it('defines the five domain kinds in display/rank order', () => {
    expect(NOTABLE_KINDS).toEqual(['release', 'live', 'roster', 'solo', 'milestone'])
    expect(NOTABLE_KIND_RANK).toEqual({ release: 0, live: 1, roster: 2, solo: 3, milestone: 4 })
    expect(Object.keys(NOTABLE_KIND_DEFS)).toEqual(NOTABLE_KINDS)
    for (const k of NOTABLE_KINDS) {
      expect(NOTABLE_INSTR).toContain(`${k} = `)
      expect(NOTABLE_INSTR).toContain(NOTABLE_KIND_DEFS[k])
    }
    expect(NOTABLE_INSTR).toContain(NOTABLE_INCLUSION_RULES)
  })

  it('carries the inclusion rubric, significance rule and grouping guardrails', () => {
    for (const p of [
      NOTABLE_INSTR,
      NOTABLE_INCLUSION_RULES,
    ]) {
      expect(p).toMatch(/Exclude routine diary chatter/i)
      expect(p).toMatch(/ticket\/meet-and-greet application rounds/i)
      expect(p).toMatch(/merchandise\/cafe plugs/i)
      expect(p).toMatch(/non-cover magazine mentions/i)
    }
    expect(NOTABLE_INSTR).toContain('significance')
    expect(NOTABLE_INSTR).toMatch(/empty storylines/i)
    expect(NOTABLE_INSTR).toMatch(/generic headings/i)
    expect(NOTABLE_INSTR).toContain('bare post_id value only')
    expect(NOTABLE_INSTR).toContain('never a prefixed form like "POST 40319"')
    expect(NOTABLE_INSTR).toMatch(/do not output Japanese characters/i)
    expect(NOTABLE_INSTR).toMatch(/never move a center, W-center or formation from one song to another/i)
    expect(NOTABLE_INSTR).toMatch(/never use nicknames/i)
    expect(NOTABLE_INSTR).toMatch(/dance practice, practice video, teaser/i)
    expect(NOTABLE_INSTR).toMatch(/never upgrade "video" or "dance practice" to "music video"/i)
    expect(NOTABLE_INSTR).toMatch(/Use exact show\/program titles/i)
    expect(NOTABLE_INSTR).toMatch(/attribute MC\/host\/regular roles to the specific show rather than its network\/channel/i)
    expect(NOTABLE_INSTR).toMatch(/Distinguish "Nth year" \/ N年目 from an Nth anniversary/i)
    expect(NOTABLE_INSTR).toMatch(/never .*"celebrates 5th anniversary" or "five years as a member"/i)
  })

  it('JSON schema matches the contract and kinds', () => {
    expect(NOTABLE_SCHEMA.required).toEqual(['storylines', 'attachments'])
    expect(NOTABLE_SCHEMA.additionalProperties).toBe(false)
    const st = NOTABLE_SCHEMA.properties.storylines.items
    expect(st.required).toEqual(['kind', 'title', 'summary', 'significance', 'anchor_post_id', 'post_ids', 'key_posts'])
    expect(st.properties.kind.enum).toEqual(NOTABLE_KINDS)
    expect(st.properties.post_ids.minItems).toBe(1)
    expect(st.properties.key_posts.minItems).toBe(1)
    expect(st.properties.key_posts.maxItems).toBe(3)
    expect(st.additionalProperties).toBe(false)
    const att = NOTABLE_SCHEMA.properties.attachments.items
    expect(att.required).toEqual(['storyline_id', 'post_id', 'member_key', 'angle'])
    expect(att.additionalProperties).toBe(false)
  })
})

describe('notableStorylineId', () => {
  it('is stable, lowercase site-prefixed, and anchored on the lead post', () => {
    expect(notableStorylineId('nogizaka46', '40319')).toBe('nogizaka46:40319')
    expect(notableStorylineId(' Nogizaka46 ', ' 40319 ')).toBe('nogizaka46:40319')
    expect(notableStorylineId('sakurazaka46', '12')).toBe('sakurazaka46:12')
    expect(() => notableStorylineId('', '1')).toThrow(/site and anchorPostId required/)
    expect(() => notableStorylineId('nogizaka46', '')).toThrow(/site and anchorPostId required/)
  })
})

describe('notablePassMessages + input hash', () => {
  const candidates = [
    {
      post_id: '101',
      at: '2026/11/13 10:00:00',
      title: 'Title 101',
      member_key: '井上_和',
      member_name: 'Nagi Inoue',
      kind: 'announcement',
      blurb: 'Nogizaka46 performed Kimi Loss on Kohaku.',
    },
  ]
  const openStorylines = [
    {
      id: 'nogizaka46:90',
      month: '2026-10',
      kind: 'release',
      anchor_date: '2026/10/19 10:00:00',
      title: '43rd Single Formation',
      summary: 'The formation was revealed.',
      post_ids: ['90'],
    },
  ]

  it('renders site/month, open storylines, candidate headers and song hints', () => {
    const songs = [{ title: 'Kimi Loss', sites: ['nogizaka46'], jp: ['君ロス'] }]
    const [sys, user] = notablePassMessages({
      site: 'nogizaka46',
      month: '2026/11',
      candidates,
      openStorylines,
      songs,
    })
    expect(sys.content).toContain(NOTABLE_INSTR)
    expect(sys.content).toContain('Kimi Loss')
    expect(user.content).toContain('Site: nogizaka46')
    expect(user.content).toContain('Month: 2026/11')
    expect(user.content).toContain('Candidates: 1')
    expect(user.content).toContain('Open storylines: 1')
    expect(user.content).toContain(
      '### post_id=101 | 2026/11/13 10:00:00 | Nagi Inoue | 井上_和',
    )
    expect(user.content).toContain('Nogizaka46 performed Kimi Loss on Kohaku.')
    expect(user.content).toContain(
      '### storyline_id=nogizaka46:90 | release | 2026/10/19 10:00:00 | 43rd Single Formation',
    )
    expect(user.content).toContain('posts=90')
    const noSongs = notablePassMessages({ site: 'nogizaka46', month: '2026/11', candidates, openStorylines })
    expect(noSongs[0].content).toBe(NOTABLE_INSTR)
    const empty = notablePassMessages({ site: 'nogizaka46', month: '2026/11' })
    expect(empty[1].content).toContain('(none)')
  })

  it('hashes candidates/open storylines order-independently and detects changes', () => {
    const base = notableMonthInputHash('nogizaka46', '2026/11', candidates, openStorylines)
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    expect(notableMonthInputHash('nogizaka46', '2026-11', [...candidates].reverse(), [...openStorylines].reverse())).toBe(base)
    expect(notableMonthInputHash('nogizaka46', '2026/11', [{ ...candidates[0], blurb: 'Changed' }], openStorylines)).not.toBe(base)
    expect(notableMonthInputHash('nogizaka46', '2026/11', [{ ...candidates[0], kind: 'promo' }], openStorylines)).not.toBe(base)
    expect(notableMonthInputHash('nogizaka46', '2026/11', [{ ...candidates[0], title: 'Other' }], openStorylines)).not.toBe(base)
    expect(notableMonthInputHash('nogizaka46', '2026/11', candidates, [{ ...openStorylines[0], title: 'Other' }])).not.toBe(base)
    expect(notableMonthInputHash('sakurazaka46', '2026/11', candidates, openStorylines)).not.toBe(base)
    expect(notableMonthInputHash('nogizaka46', '2026/12', candidates, openStorylines)).not.toBe(base)
  })
})

describe('validateNotablePass', () => {
  it('normalizes a valid pass, dedupes post ids and prepends a missing anchor', () => {
    const out = validateNotablePass(JSON.stringify(validPass), baseOpts)
    expect(out.storylines).toHaveLength(1)
    expect(out.storylines[0]).toEqual({
      kind: 'release',
      title: "43rd Single 'Kimi Loss' Formation Announced",
      summary: 'Nogizaka46 revealed the formation and centers for the 43rd single.',
      significance: 'New single formation reveal',
      anchor_post_id: '1',
      post_ids: ['1', '2'],
      key_posts: [{ post_id: '1', member_name: 'Nagi Inoue', angle: 'Named center' }],
    })
    expect(out.attachments).toEqual([
      {
        storyline_id: 'nogizaka46:90',
        post_id: '4',
        member_key: 'm_a',
        angle: 'Reflected on the ceremony',
      },
    ])
    expect(notablePassOutputText(out)).toContain('Nagi Inoue Named center')
    expect(notablePassOutputText(out)).toContain('Reflected on the ceremony')

    const missingAnchor = validateNotablePass(
      {
        storylines: [{ ...validPass.storylines[0], post_ids: ['2'] }],
        attachments: [],
      },
      baseOpts,
    )
    expect(missingAnchor.storylines[0].post_ids).toEqual(['1', '2'])
  })

  it('tolerates fenced JSON and allows a quiet month with empty arrays', () => {
    const quiet = validateNotablePass({ storylines: [], attachments: [] }, baseOpts)
    expect(quiet).toEqual({ storylines: [], attachments: [] })
    const fenced = validateNotablePass('```json\n' + JSON.stringify(validPass) + '\n```', baseOpts)
    expect(fenced.storylines).toHaveLength(1)
  })

  it('dedupes duplicate anchors/posts and clamps overflow counts', () => {
    const dup = validateNotablePass(
      {
        storylines: [
          validPass.storylines[0],
          { ...validPass.storylines[0], title: 'Duplicate anchor' },
          { ...validPass.storylines[0], anchor_post_id: '3', post_ids: ['2', '3'], key_posts: [{ post_id: '3', member_name: 'Member C', angle: '' }] },
        ],
        attachments: [
          validPass.attachments[0],
          validPass.attachments[0],
          { ...validPass.attachments[0], post_id: '1' },
          { ...validPass.attachments[0], post_id: '5' },
        ],
      },
      baseOpts,
    )
    expect(dup.storylines.map((s) => s.anchor_post_id)).toEqual(['1', '3'])
    expect(dup.storylines[1].post_ids).toEqual(['3'])
    expect(dup.attachments.map((a) => a.post_id)).toEqual(['4', '5'])

    const capped = validateNotablePass(
      {
        storylines: [validPass.storylines[0]],
        attachments: Array.from({ length: 5 }, (_, i) => ({
          storyline_id: 'nogizaka46:90',
          post_id: String(i + 1),
          member_key: 'm',
          angle: '',
        })),
      },
      { ...baseOpts, allowedPostIds: ['1', '2', '3', '4', '5', '6', '7'], maxAttachments: 2 },
    )
    expect(capped.attachments.map((a) => a.post_id)).toEqual(['3', '4'])
  })

  it('rejects bad kinds, missing required prose and unknown citations', () => {
    expect(() =>
      validateNotablePass({ storylines: [{ ...validPass.storylines[0], kind: 'promo' }], attachments: [] }, baseOpts),
    ).toThrow(NotableValidationError)
    for (const field of ['title', 'summary', 'significance']) {
      expect(() =>
        validateNotablePass(
          { storylines: [{ ...validPass.storylines[0], [field]: '  ' }], attachments: [] },
          baseOpts,
        ),
      ).toThrow(/missing/)
    }
    expect(() =>
      validateNotablePass(
        { storylines: [{ ...validPass.storylines[0], anchor_post_id: '404' }], attachments: [] },
        baseOpts,
      ),
    ).toThrow(/unknown anchor_post_id/)
    // unknown/hallucinated citations are dropped, not fatal
    const cleaned = validateNotablePass(
      { storylines: [{ ...validPass.storylines[0], post_ids: ['1', '404'] }], attachments: [] },
      baseOpts,
    )
    expect(cleaned.storylines[0].post_ids).toEqual(['1'])
    expect(() =>
      validateNotablePass(
        { storylines: [{ ...validPass.storylines[0], post_ids: [] }], attachments: [] },
        baseOpts,
      ),
    ).toThrow(/post_ids must be a non-empty array/)
    const staleAtt = validateNotablePass(
      { storylines: [validPass.storylines[0]], attachments: [{ ...validPass.attachments[0], storyline_id: 'nope' }] },
      baseOpts,
    )
    expect(staleAtt.attachments).toEqual([])
    const unknownAtt = validateNotablePass(
      { storylines: [validPass.storylines[0]], attachments: [{ ...validPass.attachments[0], post_id: '404' }] },
      baseOpts,
    )
    expect(unknownAtt.attachments).toEqual([])
    expect(() =>
      validateNotablePass(
        { storylines: [validPass.storylines[0]], attachments: [{ ...validPass.attachments[0], member_key: '' }] },
        baseOpts,
      ),
    ).toThrow(/missing member_key/)
  })

  it('rejects malformed key_posts', () => {
    expect(() =>
      validateNotablePass(
        { storylines: [{ ...validPass.storylines[0], key_posts: [] }], attachments: [] },
        baseOpts,
      ),
    ).toThrow(/at least one key_post/)
    expect(() =>
      validateNotablePass(
        {
          storylines: [
            {
              ...validPass.storylines[0],
              key_posts: [{ post_id: '2', member_name: '', angle: '' }],
            },
          ],
          attachments: [],
        },
        baseOpts,
      ),
    ).toThrow(/missing member_name/)
    // a key post that is a valid candidate but missing from post_ids is folded in
    const folded = validateNotablePass(
      {
        storylines: [
          {
            ...validPass.storylines[0],
            post_ids: ['1'],
            key_posts: [{ post_id: '2', member_name: 'Someone', angle: '' }],
          },
        ],
        attachments: [],
      },
      baseOpts,
    )
    expect(folded.storylines[0].post_ids).toEqual(['1', '2'])
    expect(folded.storylines[0].key_posts[0].post_id).toBe('2')
    // but a key post already owned by an earlier storyline is still rejected
    expect(() =>
      validateNotablePass(
        {
          storylines: [
            validPass.storylines[0],
            {
              ...validPass.storylines[0],
              anchor_post_id: '3',
              post_ids: ['3'],
              key_posts: [{ post_id: '1', member_name: 'Someone', angle: '' }],
            },
          ],
          attachments: [],
        },
        baseOpts,
      ),
    ).toThrow(/already belongs to an earlier storyline/)
  })

  it('rejects non-object output and missing storylines array', () => {
    expect(() => validateNotablePass('nope', baseOpts)).toThrow(NotableValidationError)
    expect(() => validateNotablePass({ attachments: [] }, baseOpts)).toThrow(/storylines must be an array/)
  })
})

describe('guardNotablePass', () => {
  const members = [
    { slug: 'member_a', roman: 'Member A', site: 'nogizaka46' },
    { slug: 'member_b', roman: 'Member B', site: 'sakurazaka46' },
  ]
  const songs = [{ title: 'Kimi Loss', sites: ['nogizaka46'], jp: ['君ロス'] }]
  const out = validateNotablePass(validPass, baseOpts)

  it('canonicalizes Japanese song aliases across nested output strings', () => {
    const withJp = {
      ...out,
      storylines: [{ ...out.storylines[0], title: '君ロス release confirmed' }],
    }
    const guarded = guardNotablePass(withJp, { sourceText: 'Member A wrote', members, site: 'nogizaka46', songs })
    expect(guarded.storylines[0].title).toBe('Kimi Loss release confirmed')
  })

  it('rejects upgrading a dance practice video into a music video claim', () => {
    const candidates = [
      { post_id: '1', blurb: "Member A shared that 'Addiction -Dance Practice-' was released on YouTube." },
    ]
    const base = { sourceText: 'Member A wrote', members, site: 'nogizaka46', candidates }
    const wrong = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Addiction music video release',
          summary: 'The music video for the song Addiction has been released.',
        },
      ],
    }
    expect(() => guardNotablePass(wrong, base)).toThrow(/describes a dance practice|claims a music video/i)
    const generic = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Addiction video release',
          summary: 'The video for the song Addiction has been released.',
        },
      ],
    }
    expect(() => guardNotablePass(generic, base)).toThrow(/dance practice/i)
    const right = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Addiction dance practice video release',
          summary: 'The dance practice video for the song Addiction was released on YouTube.',
        },
      ],
    }
    expect(guardNotablePass(right, base).storylines[0].title).toBe('Addiction dance practice video release')
  })

  it('does not reject a valid MV storyline when another cited post mentions a teaser', () => {
    const candidates = [
      { post_id: '1', blurb: 'The music video for Song premiered on YouTube.' },
      { post_id: '2', blurb: 'Teaser videos for the individual PVs began releasing.' },
    ]
    const pass = {
      storylines: [
        {
          ...out.storylines[0],
          title: 'Song music video release',
          summary: 'The music video for Song has been released.',
          post_ids: ['1', '2'],
        },
      ],
      attachments: [],
    }
    expect(
      guardNotablePass(pass, {
        sourceText: 'Member A wrote',
        members,
        site: 'nogizaka46',
        candidates,
      }).storylines[0].title,
    ).toBe('Song music video release')
  })

  it('canonicalizes show titles and rejects attributing a show MC role to the channel', () => {
    const candidates = [
      {
        post_id: '1',
        blurb: 'Rio Nagashima will become the third MC for TBS Channel 1\'s Nogizaka Oshimeshi-chu starting in January 2027.',
      },
    ]
    const base = { sourceText: 'Rio Nagashima wrote', members, site: 'nogizaka46', candidates }
    const wrong = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Rio Nagashima appointed as TBS Channel 1 MC',
          summary: 'Rio Nagashima will become the third MC for Nogizaka Otameshichuu.',
        },
      ],
    }
    expect(() => guardNotablePass(wrong, base)).toThrow(/TBS Channel 1 instead of the show Nogizaka Otameshichuu/)
    const right = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Rio Nagashima appointed MC of Nogizaka Oshimeshi-chu',
          summary: 'Rio Nagashima will become the third MC of Nogizaka Otameshichuu.',
        },
      ],
    }
    expect(guardNotablePass(right, base).storylines[0].title).toBe(
      'Rio Nagashima appointed MC of Nogizaka Otameshichuu',
    )
  })

  it('rejects upgrading a fifth-year reflection into a 5th-anniversary claim', () => {
    const candidates = [
      {
        post_id: '1',
        blurb:
          'Nanami Konishi shared that she is now in her fifth year since joining Hinatazaka46, reflecting on her journey.',
      },
    ]
    const base = { sourceText: 'Nanami Konishi wrote', members, site: 'nogizaka46', candidates }
    const wrong = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Nanami Konishi celebrates 5th anniversary with Hinatazaka46',
          summary: 'Nanami Konishi reflects on her five years as a member of the group.',
        },
      ],
    }
    expect(() => guardNotablePass(wrong, base)).toThrow(/not an anniversary|not completed years/)
    const right = {
      ...out,
      storylines: [
        {
          ...out.storylines[0],
          title: 'Nanami Konishi reflects on being in her fifth year with Hinatazaka46',
          summary: 'Nanami Konishi shared that she is now in her fifth year since joining Hinatazaka46.',
        },
      ],
    }
    expect(guardNotablePass(right, base).storylines[0].title).toBe(
      'Nanami Konishi reflects on being in her fifth year with Hinatazaka46',
    )
  })

  it('flags ungrounded roster names and accepts source-grounded cross-site names', () => {
    expect(() =>
      guardNotablePass(
        {
          ...out,
          storylines: [
            {
              ...out.storylines[0],
              key_posts: [{ post_id: '1', member_name: 'Member B', angle: 'Guest' }],
            },
          ],
        },
        { sourceText: 'Member A wrote', members, site: 'nogizaka46' },
      ),
    ).toThrow(/mentioned Member B from another site \(sakurazaka46\)/)

    const guarded = guardNotablePass(
      {
        ...out,
        storylines: [
          {
            ...out.storylines[0],
            key_posts: [{ post_id: '1', member_name: 'Member B', angle: 'Guest' }],
          },
        ],
      },
      { sourceText: 'Member A went with Member B', members, site: 'nogizaka46' },
    )
    expect(guarded.storylines[0].key_posts[0].member_name).toBe('Member B')
  })
})
