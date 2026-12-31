// @vitest-environment node
/* Nth-year vs Nth-anniversary distinction. */
import { describe, expect, it } from 'vitest'
import { yearOrdinalError } from './anniversaries.mjs'

describe('yearOrdinalError', () => {
  const fifthYear = 'Nanami Konishi shared that she is now in her fifth year since joining Hinatazaka46.'

  it('rejects Nth-anniversary and N-years claims for an Nth-year source', () => {
    expect(
      yearOrdinalError(
        'Nanami Konishi celebrates 5th anniversary with Hinatazaka46. She reflects on her five years as a member.',
        fifthYear,
      ),
    ).toMatch(/not an anniversary/)
    expect(
      yearOrdinalError('Nanami Konishi reflects on her five years as a member of the group.', fifthYear),
    ).toMatch(/not completed years/)
  })

  it('accepts precise Nth-year wording and explicit anniversary sources', () => {
    expect(
      yearOrdinalError('Nanami Konishi reflects on being in her fifth year with Hinatazaka46.', fifthYear),
    ).toBeNull()
    const fourthAnniv = 'The 4th generation celebrated their 4th anniversary of joining the group.'
    expect(yearOrdinalError('4th generation celebrates 4th anniversary', fourthAnniv)).toBeNull()
    expect(yearOrdinalError('Celebrates 5th anniversary', '日向坂に加入させていただいて5年目の今')).toMatch(
      /not an anniversary/,
    )
    // Event titles like "8th YEAR BIRTHDAY LIVE" are not year-in-service phrases.
    expect(
      yearOrdinalError(
        'Hinatazaka46 announces 8th anniversary concert',
        'Nogizaka46 announced the 8th YEAR BIRTHDAY LIVE.',
      ),
    ).toBeNull()
  })

  it('does not treat age compounds like 19-year-olds as completed-year claims', () => {
    const source = 'She shared that she is now in her 16th year since joining the group.'
    expect(
      yearOrdinalError('A trio of 19-year-olds performed SWEET 19 BLUES on the show.', source),
    ).toBeNull()
    expect(yearOrdinalError('The group celebrated its 16-year anniversary.', source)).toMatch(
      /not an anniversary/,
    )
    expect(yearOrdinalError('She reflected on her 16 years as a member.', source)).toMatch(
      /not completed years/,
    )
  })

  it('ignores Nth-year wording that is not about years in service', () => {
    expect(
      yearOrdinalError(
        'She performed for six years as a Tohoku Golden Angels player before joining Nogizaka46.',
        'I was studying for entrance exams in my third year of junior high school.',
      ),
    ).toBeNull()
    expect(
      yearOrdinalError(
        'The next day would mark one year since she met the group and reflected on her 16th year.',
        'I spent the happiest 16th year in the world.',
      ),
    ).toBeNull()
    // A genuine service-year sentence still triggers the completed-years guard.
    expect(
      yearOrdinalError('She reflects on her 3 years as a member.', 'I am now in my third year with Nogizaka46.'),
    ).toMatch(/not completed years/)
  })
})
