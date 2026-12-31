import { useEffect } from "react";
import { api } from "./api";
import { noticeSeen } from "./android";
import { useStore } from "./store";

/** Looked at for this long. Also lets the server make a turn's notice first, which this is to take back. */
const LOOK_MS = 1000;

/**
 * Someone has conversation `id` in front of them (`looking`): its notification leaves their phone, whichever device
 * they are looking on. Said again whenever its state changes, as a turn that ends while it is being watched notifies
 * the phone too. Apart from markRead: a conversation watched to its end never turns unread, so that says nothing.
 */
export function useNoticeSeen(id: string | undefined, looking: boolean) {
  const status = useStore((s) => (id ? s.sessions[id]?.status : undefined));
  useEffect(() => {
    if (id && looking) noticeSeen(id);
  }, [id, looking]);
  useEffect(() => {
    if (!id || !looking) return;
    const timer = setTimeout(() => void api.setUnread(id, false, "").catch(() => {}), LOOK_MS);
    return () => clearTimeout(timer);
  }, [id, looking, status]);
}
