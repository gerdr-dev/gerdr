/**
 * Videos in the Markdown editor: `![](cut.mp4)` and `<video src="cut.mp4" controls></video>`, played in place. Both are
 * the image node (selected, dragged, deleted, copied like one), drawn as a player when its src is a video.
 */
import { type Editor } from "@tiptap/react";
import { NodeSelection } from "@tiptap/pm/state";

/** Whether an image's src is a video, by its extension: the ones browsers play, as in the chat (ChatMedia). */
export const isVideo = (src: string) => /\.(mp4|m4v|mov|webm)$/i.test(src.split(/[?#]/)[0]);

/** Where a <video> or <audio> plays from: its src, or its first <source>'s. */
export const videoSrc = (el: Element) => el.getAttribute("src") || el.querySelector("source[src]")?.getAttribute("src") || "";

// The size of each video seen on this page, by URL. A <video> is 300x150 until its metadata arrives; the box is kept
// from the start (16:9 for one not seen yet) so the text under it doesn't jump.
const sizes = new Map<string, { w: number; h: number }>();

/** Chrome's controls (the buttons and the timeline over them) take up this much at the bottom, px. */
const CONTROLS = 72;

/**
 * A player for `url`. Only the metadata is loaded until it is played: a page can hold several videos of 100 MB each.
 * `from` is the <video> in the file, if it was written as one: what it says about looping, sound, its poster and width
 * is kept; autoplay isn't, a page that starts talking when opened is no use here.
 */
export function videoPlayer(url: string, from?: Element | null, toURL?: (src: string) => string) {
  const video = document.createElement("video");
  video.controls = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.loop = !!from?.hasAttribute("loop");
  video.muted = !!from?.hasAttribute("muted");
  const poster = from?.getAttribute("poster");
  if (poster && toURL) video.poster = toURL(poster);
  const wide = /^(\d+)(%|px)?$/.exec(from?.getAttribute("width") ?? "");
  const fit = () => {
    const { w, h } = sizes.get(url) ?? { w: 1280, h: 720 };
    video.style.aspectRatio = `${w} / ${h}`;
    video.style.width = wide ? wide[1] + (wide[2] ?? "px") : `min(${w}px, ${((70 * w) / h).toFixed(2)}vh)`;
  };
  fit();
  video.addEventListener("loadedmetadata", () => {
    if (!video.videoWidth || !video.videoHeight) return;
    sizes.set(url, { w: video.videoWidth, h: video.videoHeight });
    fit();
  });
  video.src = url;
  return video;
}

/**
 * The node view of a video. The picture is the block's (a click selects it, a drag moves it); the controls are the
 * player's: dragging the timeline must seek, not drag the block away.
 */
export function videoView(video: HTMLVideoElement) {
  let onControls = false;
  const at = (e: PointerEvent) => {
    if (e.type === "pointermove" && e.buttons) return; // a drag under way stays what it started as
    onControls = e.clientY > video.getBoundingClientRect().bottom - CONTROLS;
    video.draggable = !onControls;
  };
  // On the way there, not only when pressed: Chrome's timeline keeps the press to itself, the page never hears of it
  video.addEventListener("pointermove", at);
  video.addEventListener("pointerdown", at, true);
  return {
    dom: video,
    stopEvent: (e: Event) => onControls && /^(mouse|pointer|touch|click|dblclick|drag)/.test(e.type),
    // Out of the page it can still be playing (cut, or deleted while it plays)
    destroy: () => video.pause(),
  };
}

/** Space on a selected video or audio plays / pauses it, as in any player: typed over the selection it would replace it. */
export function playSelected(editor: Editor): boolean {
  const sel = editor.state.selection;
  const dom = sel instanceof NodeSelection ? editor.view.nodeDOM(sel.from) : null;
  const media = dom instanceof HTMLElement && dom.dataset.mdAudio !== undefined ? dom.querySelector("audio") : dom;
  if (!(media instanceof HTMLMediaElement)) return false;
  if (media.paused) void media.play().catch(() => {});
  else media.pause();
  return true;
}
