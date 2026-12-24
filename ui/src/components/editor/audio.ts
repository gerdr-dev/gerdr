/**
 * Audio in the Markdown editor: `![Theme](theme.mp3)` and `<audio src="theme.mp3" controls></audio>`, played in place.
 * As with videos (video.ts), both are the image node drawn as a player. The browser's audio player is nothing but
 * controls, so the name over it is what a click selects and a drag moves.
 */
import { resolveLocalPath } from "@/lib/mdPaths";

/** Whether an image's src is audio, by its extension: the same ones as in the chat (ChatMedia). */
export const isAudio = (src: string) => /\.(mp3|m4a|wav|ogg|oga|opus|aac|flac)$/i.test(src.split(/[?#]/)[0]);

/** A player for `url` under its name. `from` is the <audio> in the file, if it was written as one. */
export function audioPlayer(url: string, name: string, from?: Element | null) {
  const box = document.createElement("div");
  box.dataset.mdAudio = "";
  const label = box.appendChild(document.createElement("div"));
  label.textContent = name;
  const audio = box.appendChild(document.createElement("audio"));
  audio.controls = true;
  audio.preload = "metadata";
  audio.loop = !!from?.hasAttribute("loop");
  audio.muted = !!from?.hasAttribute("muted");
  audio.src = url;
  return box;
}

/** What to call it: the words written for it, or its file's name. */
export const audioName = (src: string, words?: string | null) => words || resolveLocalPath("", src.split(/[?#]/)[0]).split("/").pop() || src;

/** The node view: presses on the player are the player's (seeking must not drag the block away), the rest the block's. */
export function audioView(box: HTMLElement) {
  const audio = box.querySelector("audio")!;
  const at = (e: PointerEvent) => {
    if (e.type === "pointermove" && e.buttons) return; // a drag under way stays what it started as
    box.draggable = e.target !== audio;
  };
  box.addEventListener("pointermove", at);
  box.addEventListener("pointerdown", at, true);
  return {
    dom: box,
    stopEvent: (e: Event) => e.target === audio && /^(mouse|pointer|touch|click|dblclick|drag|key)/.test(e.type),
    destroy: () => audio.pause(),
  };
}
