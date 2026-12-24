// One player at a time: starting a video or audio pauses the one that was playing, wherever each is (two in a reply, the
// file viewer, the lightbox, a panel's page), and a message being read aloud (g.audio, ./audio.ts) takes turns with them.
//
// Heard on the document rather than set up in each player: panels are mounted into this same page and bring their own
// <video>s, and a new player anywhere must not have to remember this. `play` doesn't bubble, but capturing sees it. An
// element never put in the page (new Audio()) isn't seen: that is what audio.ts calls pausePlayers for.
import { stopAudio } from "./audio";

// What was started and may still be playing. Not removed on `pause`: an element taken out of the page while playing
// pauses without the document hearing of it, so `paused` is asked instead.
const playing = new Set<HTMLMediaElement>();

/** Pause what plays in the page; `keep`: which ones to leave alone. */
export function pausePlayers(keep?: (el: HTMLMediaElement) => boolean) {
  for (const el of playing) {
    if (!el.paused && keep?.(el)) continue;
    el.pause();
    playing.delete(el);
  }
}

// Not a player: a silent clip with no controls is a moving picture, a stream (srcObject) a call or a camera's preview
const isPlayer = (el: HTMLMediaElement) => !el.srcObject && (el.controls || !el.muted);

function onPlay(e: Event) {
  const el = e.target;
  if (!(el instanceof HTMLMediaElement) || !isPlayer(el)) return;
  stopAudio();
  // Elements without the browser's controls are driven by their page, which may mean several to sound together (a video
  // editor's picture and its music track): they stop the others' players, not each other
  pausePlayers((x) => x === el || (!x.controls && !el.controls));
  playing.add(el);
}

export function watchPlayers(): () => void {
  document.addEventListener("play", onPlay, true);
  return () => document.removeEventListener("play", onPlay, true);
}
