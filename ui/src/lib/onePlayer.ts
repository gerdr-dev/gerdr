// One player at a time: starting a video or audio pauses the one that was playing, wherever each is (two in a reply, the
// file viewer, the lightbox, a panel's page), and a message being read aloud (g.audio, ./audio.ts) takes turns with them.
//
// Heard on the document rather than set up in each player: panels are mounted into this same page and bring their own
// <video>s, and a new player anywhere must not have to remember this. `play` doesn't bubble, but capturing sees it. An
// element never put in the page (new Audio()) isn't seen: that is what audio.ts calls pausePlayers for.
//
// Space after seeking is here for the same reason (onRelease, onSpace).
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

// Space after a click or drag on the timeline plays / pauses. That leaves the focus on the timeline inside the player,
// where Chrome does nothing with Space, so the page scrolled; with the focus on the player itself Space works, and the
// arrows still seek. A keydown listener can't do it: keys pressed inside the controls are never shown to the page.
// Letting go of a slider (the volume's too) is, as the end of its pointer capture. Buttons keep the focus: Space
// presses them.
function onRelease(e: Event) {
  const el = e.target;
  // activeElement, not :focus: the player doesn't match that while the focus is on a control inside it
  if (el instanceof HTMLMediaElement && el.controls && document.activeElement === el) el.focus({ preventScroll: true });
}

// Space on the player itself, done here and marked as handled: the browser would play / pause too, but only after the
// page has seen the key, and a conversation takes a key typed outside any box for its composer (ChatView, and panels
// that do the same): it moved the focus there and the space was typed instead. Capturing, to come before all of them and
// because the browser's own handling ignores a preventDefault made any later (it would play / pause a second time).
function onSpace(e: KeyboardEvent) {
  const el = e.target;
  if (e.key !== " " || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!(el instanceof HTMLMediaElement) || !el.controls) return;
  e.preventDefault();
  if (e.repeat) return; // held down: once
  if (el.paused) void el.play().catch(() => {});
  else el.pause();
}

export function watchPlayers(): () => void {
  document.addEventListener("play", onPlay, true);
  document.addEventListener("lostpointercapture", onRelease, true);
  document.addEventListener("keydown", onSpace, true);
  return () => {
    document.removeEventListener("play", onPlay, true);
    document.removeEventListener("lostpointercapture", onRelease, true);
    document.removeEventListener("keydown", onSpace, true);
  };
}
