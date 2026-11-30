import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [svelte({ compilerOptions: { runes: true } })],
  test: {
    environment: 'happy-dom',
    // src: svelte/store tests (happy-dom); scripts/blog-feed: the server's
    // extracted feed machinery — node env (fs + node:sqlite), no DOM
    include: ['src/**/*.test.ts', 'scripts/blog-feed.test.mjs'],
    // format.ts renders browser-local time; pin UTC so expectations are stable
    env: { TZ: 'UTC' },
  },
})
