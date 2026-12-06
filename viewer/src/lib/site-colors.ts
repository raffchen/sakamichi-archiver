/* Browser-chrome colors per archive site — the value of
   <meta name="theme-color"> (mobile address bar / toolbar tint).

   These are NOT the CSS accents: nogizaka's chrome purple (#a03fbf) is
   lighter than its deep header fill (--site-nogizaka46 #9c2fb5), while sakura
   and hinata happen to share their accent value.

   index.html pre-paints the same three values from the URL's site segment so
   the chrome bar is already right before the bundle and the index load. That
   copy is unavoidable (a classic inline script can't import a module), so
   src/lib/site-colors.test.ts pins the two maps together. */
export const SITE_CHROME: Record<string, string> = {
  nogizaka46: '#a03fbf',
  sakurazaka46: '#de8fa9',
  hinatazaka46: '#5bb2e5',
}

/* the site an address names, if any: the site is the second hash segment on
   every current route (#/talk/<site>…, #/media/<site>…, #/blog/<site>…,
   #/search/<site>, …). Query params are not part of the path — #/talk/site/m
   ?msg=3 must still resolve. An app-unknown section whose second segment
   happens to be a site key isn't worth special-casing: that address is dead
   and the app corrects the theme on mount. */
export function siteFromHash(hash: string): string | null {
  const path = (hash || '').split('?')[0]
  const seg = path.replace(/^#\/?/, '').split('/')
  return seg[1] && Object.hasOwn(SITE_CHROME, seg[1]) ? seg[1] : null
}
