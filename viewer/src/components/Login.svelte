<script lang="ts">
  import { auth, login } from '../lib/auth.svelte'
  import { dialog } from '../lib/dialog'
  import { openBlog, ui } from '../lib/store.svelte'
  import { blogDirectoryHref } from '../lib/back-href'
  import { icon } from '../lib/icons'
  import { fade, slide } from 'svelte/transition'
  import { motionDuration } from '../lib/motion.svelte'
  import Scrollbar from './Scrollbar.svelte'

  let scrollEl = $state<HTMLElement | null>(null)
  let input = $state<HTMLInputElement | undefined>()
  let userInput = $state<HTMLInputElement | undefined>()
  let uname = $state('')
  let pw = $state('')

  const submit = () => {
    const user = uname.trim()
    if (!pw || auth.busy || (auth.usernameRequired && !user)) return
    void login(auth.usernameRequired ? user : '', pw)
  }
  $effect(() => {
    const el = auth.usernameRequired ? userInput : input
    el?.focus()
  })
  /* the gate is modal; the public blog is the one place a passwordless
     visitor can go, so that is the visible exit (and Esc) */
  function browseBlog() {
    auth.open = false
    auth.error = ''
    openBlog()
  }
  /* the visible exit is a real <a href> to the public blog, so middle-click
     and the status bar work; the click only dismisses the gate — the hash
     router opens the tab. Esc still takes the browseBlog() path. */
  function dismissGate() {
    auth.open = false
    auth.error = ''
  }
</script>

<!-- same sheet/card language as the info sheet; Esc dismisses — the gate
     re-opens the moment a gated request 401s, and the talk directory itself
     is empty until login, so dismissing is harmless. Esc and the card's
     visible exit both land on the public Blog tab, which is the one section
     a passwordless visitor can use (the gate covers the tab bar, and the app
     behind it is inert, so the exit is the only way out).
     Entry is instant (out-only transitions): an animated reveal would show
     the member directory through the backdrop for the first frames. -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="sheet login" role="presentation" out:fade={{ duration: motionDuration(120) }}>
  <div
    class="card sheet-scrollcard"
    role="dialog"
    aria-modal="true"
    aria-labelledby="login-title"
    tabindex="0"
    out:slide={{ duration: motionDuration(200) }}
    use:dialog={{ onClose: browseBlog, focus: 'none' }}
  >
    <div class="sheet-scrollwrap">
    <div class="sheet-scroll login-scroll" bind:this={scrollEl}>
    <span class="lock" aria-hidden="true">{@html icon('lock')}</span>
    <h2 id="login-title">Log in</h2>
    <p class="note">
      The Talk archive requires a login — the Blog tab is public
    </p>
    <form onsubmit={(e) => { e.preventDefault(); submit() }}>
      {#if auth.usernameRequired}
        <label class="sr-only" for="login-user">Username</label>
        <input
          id="login-user"
          bind:this={userInput}
          bind:value={uname}
          type="text"
          autocomplete="username"
          autocapitalize="none"
          spellcheck={false}
          placeholder="username"
          aria-describedby={auth.error ? 'login-err' : undefined}
          aria-invalid={auth.error ? 'true' : undefined}
          disabled={auth.busy}
        />
      {/if}
      <div class="row">
        <label class="sr-only" for="login-pw">Password</label>
        <input
          id="login-pw"
          bind:this={input}
          bind:value={pw}
          type="password"
          autocomplete="current-password"
          placeholder="password"
          aria-describedby={auth.error ? 'login-err' : undefined}
          aria-invalid={auth.error ? 'true' : undefined}
          disabled={auth.busy}
        />
        <button type="submit" disabled={auth.busy || !pw || (auth.usernameRequired && !uname.trim())}>
          {auth.busy ? '…' : 'Log in'}
        </button>
      </div>
    </form>
    {#if auth.error}
      <p class="err" id="login-err" role="alert">{auth.error}</p>
    {/if}
    <a class="browse" href={blogDirectoryHref(ui)} onclick={dismissGate}>Browse the blog</a>
    </div>
    <Scrollbar nested scroller={scrollEl} />
    </div>
  </div>
</div>

<style>
  /* cover the talk directory behind the gate: the card stretches to fill
     the whole sheet (overriding the global .sheet .card height cap) */
  .sheet.login .card {
    height: 100%;
    max-height: none;
    display: flex;
    flex-direction: column;
    padding: 0;
    overflow: hidden;
    /* the gate wears the site's solid color (--section — nogi's header
       gradient would clash with the other sites' flat gates) */
    background: var(--section, var(--accent, #7b6cd9));
    color: #fff;
  }
  .sheet.login .sheet-scroll {
    padding: 16px 16px calc(20px + env(safe-area-inset-bottom));
    display: flex;
    flex-direction: column;
    justify-content: center; /* a tall card reads better with the form mid-screen */
  }
  .lock {
    display: block;
    width: 34px;
    margin-bottom: 10px;
    opacity: 0.9;
  }
  .lock :global(svg) {
    display: block;
    width: 100%;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 4px;
  }
  .row {
    display: flex;
    gap: 8px;
  }
  input {
    flex: 1;
    font-size: 16px;
    padding: 9px 12px;
    border: 1px solid transparent;
    border-radius: 10px;
    outline: none;
  }
  input:focus {
    border-color: #fff;
  }
  input:focus-visible {
    outline: 2px solid var(--focus-ring-overlay);
    outline-offset: var(--focus-ring-offset);
    box-shadow: var(--focus-ring-overlay-shadow);
  }
  button {
    font-size: 14px;
    padding: 9px 16px;
    border: none;
    border-radius: 10px;
    background: #fff;
    /* fixed dark, NOT var(--ink): dark theme flips --ink to near-white,
       which washes out on this always-white button */
    color: #1c1c1e;
    font-weight: 600;
    cursor: pointer;
    transition: filter var(--t-state), transform var(--t-move);
  }
  @media (hover: hover) {
    button:not(:disabled):hover {
      filter: brightness(0.94);
    }
  }
  button:not(:disabled):active {
    filter: brightness(0.88);
    transform: scale(var(--chip));
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .err {
    color: #fff;
    font-size: 13px;
    margin: 10px 0 0;
  }
  /* the visible way out for a passwordless visitor: the public blog */
  .browse {
    align-self: flex-start;
    min-height: 44px;
    margin-top: 6px;
    padding: 8px 0;
    background: none;
    border: 0;
    color: #fff;
    font-size: 13px;
    font-weight: 500;
    text-decoration: underline;
    cursor: pointer;
    transition: opacity var(--t-state);
  }
  /* white on the site gradient: there is no darker ink to step to, so the
     quiet text button's colour step is a dim (the toast's white-on-ink button
     dims the same way). Gated like every other hover — an ungated one pinned
     the link at 0.85 after a tap. */
  @media (hover: hover) {
    .browse:hover {
      opacity: 0.85;
    }
  }
  /* press: the text-button press — the same 0.7 .clear and .bfs-aux-link use */
  .browse:active {
    opacity: 0.7;
  }
  .browse:focus-visible {
    outline: 2px solid var(--focus-ring-overlay);
    outline-offset: var(--focus-ring-offset);
    box-shadow: var(--focus-ring-overlay-shadow);
    border-radius: 3px;
  }
  /* beat the global .sheet .note (muted gray reads badly on the gradient) */
  .sheet.login .note {
    color: rgba(255, 255, 255, 0.92);
    font-size: 12.5px;
    line-height: 1.7;
    margin: 0 0 12px;
  }
</style>
