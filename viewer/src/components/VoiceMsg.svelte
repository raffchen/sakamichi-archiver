<script lang="ts">
  import type { Msg } from '../lib/types'
  import { fmtDur, fmtStamp } from '../lib/format'
  import { icon } from '../lib/icons'
  import { claimMedia, releaseMedia } from '../lib/store.svelte'
  import { loadVolume, saveVolume, loadPosition, savePosition, clearPosition } from '../lib/mediaPersist'

  let { m, autostart = false }: { m: Msg; autostart?: boolean } = $props()

  let audio = $state<HTMLAudioElement | undefined>()
  let playing = $state(false)
  let dur = $state(0)
  let cur = $state(0)
  /* volume survives reloads (localStorage device preference); position is
     session-scoped (in memory — see mediaPersist.ts): reopening a clip
     resumes, a page reload starts it from the top */
  const savedVol = loadVolume()
  let vol = $state(savedVol.vol)
  let muted = $state(savedVol.muted)
  /* before the first play the label shows the clip's total length; once
     playback (or a scrub) moves the position, it becomes a running clock */
  let started = $state(false)

  const toggle = () => {
    const a = audio
    if (!a) return
    if (a.paused) void a.play?.()?.catch(() => {}) // AutoplayPolicy can reject the first gesture
    else a.pause()
  }

  /* the speaker button is also the only in-app volume escape on touch (the
     slider is hidden there): from any silent state — muted, or a zero volume
     persisted from another input mode — it always brings sound back, using a
     comfortable level when the slider sits at 0 */
  const silent = $derived(muted || vol === 0)
  /* three levels rather than two: the slider's thirds. Below a third is the
     one-wave speaker, the middle third the two-wave one, and the top the
     three-wave one — so a level persisted at 0.5 or 0.8 looks like the level
     it is instead of flipping straight from low to high */
  const volIcon = $derived(
    silent
      ? 'fa-volume-xmark'
      : vol < 1 / 3
        ? 'fa-volume-low'
        : vol < 2 / 3
          ? 'fa-volume-medium'
          : 'fa-volume-high',
  )
  function toggleMute() {
    if (!silent) {
      muted = true
      return
    }
    muted = false
    if (vol === 0) vol = 0.8
  }

  /* the media-page voice player remounts this per selected row and wants
     playback to start immediately (the tap that chose the row provides the
     user activation) */
  $effect(() => {
    if (autostart && audio) void audio.play?.()?.catch(() => {})
  })

  /* volume preference: save on change (fires on mount too — harmless rewrite) */
  $effect(() => {
    saveVolume(vol, muted)
  })

  /* position: persist while playing (throttled), on pause and on teardown —
     session-scoped, so closing/reopening the clip resumes but a reload
     resets to 0:00 */
  let lastSaved = 0
  const persist = () => {
    if (audio && cur > 0.5 && cur < dur - 0.5) {
      savePosition(m.id, cur)
      lastSaved = cur
    }
  }
  $effect(() => {
    return () => {
      if (playing) persist()
    }
  })
</script>

<div class="bubble media voice">
  <div class="vrow">
    <button
      class="go"
      onclick={toggle}
      aria-label={playing
        ? `Pause voice message — ${fmtStamp(m.at)}`
        : `Play voice message — ${fmtStamp(m.at)}`}
    >
      {@html icon(playing ? 'pause' : 'play')}
    </button>
    <!-- draggable scrubber: two-way bound with the audio's currentTime,
         so dragging seeks and playback moves the thumb. The time shows the
         position within the file instead of the total length. -->
    <input
      class="scrub"
      type="range"
      min="0"
      max={dur || 1}
      step="0.1"
      bind:value={cur}
      oninput={() => (started = true)}
      style="--p: {dur ? Math.round((cur / dur) * 100) : 0}%"
      aria-label="position"
    />
    <span class="dur">{started ? (cur ? fmtDur(cur) : '0:00') : fmtDur(dur || null)}</span>
    <div class="vol-wrap" class:silent>
      <!-- the speaker comes first in the DOM even though the popover sits above
           it on screen. The popover is absolutely positioned, so the visual
           stacking does not care; the reading and tab order does. Emitting the
           popover first put the slider before the button that reveals it: a
           screen reader announced "volume, slider" before the mute button, and
           forward Tab from the speaker left the group without ever reaching
           the slider (Shift+Tab was the only way in). -->
      <button
        class="vol-toggle"
        onclick={toggleMute}
        aria-label={silent ? 'unmute' : 'mute'}
        title={silent ? 'unmute' : 'mute'}
      >
        <i class="fa-solid {volIcon}"></i>
      </button>
      <div class="vol-pop">
        <input
          class="vol-slider"
          type="range"
          min="0"
          max="1"
          step="0.01"
          bind:value={vol}
          oninput={() => {
            /* moving the level is a request for sound: un-silence the player
               rather than leave the slider driving a muted element */
            if (muted) muted = false
          }}
          style="--v: {Math.round(vol * 100)}%"
          aria-label="volume"
        />
      </div>
    </div>
  </div>
</div>

{#if m.file}
  <audio
    src={m.file}
    preload="metadata"
    bind:this={audio}
    bind:currentTime={cur}
    bind:duration={dur}
    bind:volume={vol}
    bind:muted={muted}
    onloadedmetadata={(e) => {
      const t = loadPosition(m.id)
      if (t > 0 && t < e.currentTarget.duration - 0.5) {
        e.currentTarget.currentTime = t
        cur = t
        started = true
      }
    }}
    ontimeupdate={(e) => {
      if (Math.abs(e.currentTarget.currentTime - lastSaved) > 2) persist()
    }}
    onplay={(e) => {
      playing = true
      started = true
      claimMedia(e.currentTarget)
    }}
    onpause={(e) => {
      playing = false
      releaseMedia(e.currentTarget)
      persist()
    }}
    onended={(e) => {
      playing = false
      releaseMedia(e.currentTarget)
      clearPosition(m.id) // finished — start from the top next time
    }}
  ></audio>
{:else}
  <div class="missing">🔊 Voice message not archived</div>
{/if}

<style>
  audio {
    display: none;
  }
</style>
