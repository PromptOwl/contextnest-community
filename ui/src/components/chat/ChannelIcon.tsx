/** A channel's mark: the lock for a private one, "#" for an open one
 *  (PO-1639). The one place that choice is drawn; text uses channelLabel(). */
import { Hash, Lock } from "lucide-react";

export function ChannelIcon({ private: isPrivate, className }: { private?: boolean | null; className?: string }) {
  return isPrivate ? <Lock className={className} aria-label="Private" /> : <Hash className={className} aria-hidden />;
}
