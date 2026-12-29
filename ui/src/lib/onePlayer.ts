// One player at a time: starting a video or audio pauses the one that was playing, wherever each is (two in a reply, the
// file viewer, the lightbox, a panel's page), and a message being read aloud (g.audio, ./audio.ts) takes turns with them.
//
// Heard on the document rather than set up in each player: panels are mounted into this same page and bring their own
// <video>s, and a new player anywhere must not have to remember this. `play` doesn't bubble, but capturing sees it. An
// element never put in the page (new Audio()) isn't seen: that is what audio.ts calls pausePlayers for.
//
// One that goes out of sight is paused too (outOfSight): its panel, tab or pane switched away from, the App put in the
// background. Those stay mounted, only hidden, so the sound went on with nothing on screen to stop it with.
//
// Space after seeking is here for the same reason (onRelease, onSpace).
import { stopAudio } from "./audio";

// What was started and may still be playing, with the element that tells whether it is in sight (sightOf). Not removed on
// `pause`: an element taken out of the page while playing pauses without the document hearing of it, so `paused` is
// asked instead.
const playing = new Map<HTMLMediaElement, Element>();

/** Pause what plays in the page; `keep`: which ones to leave alone. */
export function pausePlayers(keep?: (el: HTMLMediaElement) => boolean) {
  for (const el of playing.keys()) {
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
  playing.set(el, sightOf(el));
}

// Hidden (another panel or tab in front, a pane under a zoomed one), or a phone's page swiped off to the side, which is
// only moved there. Up and down doesn't count: scrolling on in a conversation while listening is no reason to stop.
function outOfSight(el: Element) {
  if (el.checkVisibility?.({ visibilityProperty: true }) === false) return true;
  const r = el.getBoundingClientRect();
  return r.right <= 0 || r.left >= window.innerWidth;
}

// A page with its own buttons may play an element it never shows (an <audio> without controls isn't drawn at all): what
// is asked about then is the nearest thing round it that was in sight as it started.
function sightOf(el: HTMLMediaElement): Element {
  let at: Element = el;
  while (outOfSight(at) && at.parentElement) at = at.parentElement;
  return at;
}

// Nothing tells when an element is hidden by something above it, and an IntersectionObserver takes scrolling away for it
// too. A playing element's own clock is the timer: about 4 a second, none when nothing plays.
function onTime(e: Event) {
  const el = e.target;
  if (!(el instanceof HTMLMediaElement) || el.paused || document.pictureInPictureElement === el) return;
  const at = playing.get(el);
  if (!at || !outOfSight(at)) return;
  el.pause();
  playing.delete(el);
}

// The App in the background, the phone locked, another browser tab. Picture in picture is for exactly that: it goes on.
// A message being read aloud (./audio.ts) does too, being for listening to with the phone put away.
function onHidden() {
  if (document.visibilityState === "hidden") pausePlayers((el) => document.pictureInPictureElement === el);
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
// page has seen the key, and a page may take keys pressed outside any box for itself (a waiting question card is
// answered with Space, ChatView; a panel may type them into its box). Capturing, to come before all of them and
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
  document.addEventListener("timeupdate", onTime, true);
  document.addEventListener("visibilitychange", onHidden);
  document.addEventListener("lostpointercapture", onRelease, true);
  document.addEventListener("keydown", onSpace, true);
  return () => {
    document.removeEventListener("play", onPlay, true);
    document.removeEventListener("timeupdate", onTime, true);
    document.removeEventListener("visibilitychange", onHidden);
    document.removeEventListener("lostpointercapture", onRelease, true);
    document.removeEventListener("keydown", onSpace, true);
  };
}
