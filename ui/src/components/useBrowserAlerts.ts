/**
 * Browser plumbing for browser alerts (PO-1542, phase A). The rules are in
 * lib/browser-alerts.ts; this file connects them to `Notification`,
 * localStorage and the app's navigation.
 *
 * While alerts are on and allowed, one read every 30 s (also in a background
 * tab) of what the app already shows: open mentions, unread inbox rows and
 * chat unread counts. No model is called. When a conversation's unread count
 * goes up, its nest's conversation list is read once to name the sender.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as api from "../lib/api";
import {
  AlertCenter,
  alertPermission,
  alertSettingCopy,
  conversationAlert,
  isAlertsOn,
  setAlertsOn,
  turnOnAlerts,
  type AlertFeed,
  type AlertPermission,
  type AlertStore,
  type AlertTarget,
  type ConversationUnread,
} from "../lib/browser-alerts";
import { keys, reads } from "../lib/queries";

const FEED_MS = 30_000;
const CHANGED = "cn-alerts-changed";

function browserStore(): AlertStore {
  return {
    get: (k) => {
      try {
        return window.localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        window.localStorage.setItem(k, v);
      } catch {
        /* storage full or blocked: alerts still work in this tab */
      }
    },
  };
}

function currentPermission(): AlertPermission {
  const has = typeof window !== "undefined" && "Notification" in window;
  return alertPermission({
    hasNotification: has,
    isSecureContext: typeof window !== "undefined" && window.isSecureContext,
    permission: has ? Notification.permission : undefined,
  });
}

/** The setting: what the browser allows, whether I turned alerts on, and the switch. */
export function useAlertSetting(me: string | null | undefined) {
  const store = useMemo(browserStore, []);
  const [permission, setPermission] = useState<AlertPermission>(currentPermission);
  const [on, setOn] = useState(() => isAlertsOn(store, me));

  useEffect(() => {
    const sync = () => {
      setPermission(currentPermission());
      setOn(isAlertsOn(store, me));
    };
    sync();
    window.addEventListener(CHANGED, sync);
    window.addEventListener("storage", sync);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener(CHANGED, sync);
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", sync);
    };
  }, [store, me]);

  const turnOn = useCallback(async () => {
    if (!me || !("Notification" in window)) return;
    await turnOnAlerts({
      permission: Notification.permission,
      isSecureContext: window.isSecureContext,
      requestPermission: () => Notification.requestPermission(),
      store,
      me,
    });
    window.dispatchEvent(new Event(CHANGED));
  }, [me, store]);

  const turnOff = useCallback(() => {
    if (!me) return;
    setAlertsOn(store, me, false);
    window.dispatchEvent(new Event(CHANGED));
  }, [me, store]);

  const active = on && permission === "granted";
  return { permission, on: active, copy: alertSettingCopy(permission, active), turnOn, turnOff };
}

/**
 * Run the alerts for this tab. Returns how many alerts showed since the tab
 * last had focus, for the tab title.
 */
export function useBrowserAlerts(params: {
  me: string | null | undefined;
  open: (t: AlertTarget) => void;
  isViewing: (t: AlertTarget) => boolean;
}): number {
  const { me } = params;
  const { on } = useAlertSetting(me);
  const [unseen, setUnseen] = useState(0);
  const latest = useRef(params);
  latest.current = params;
  const onRef = useRef(on);
  onRef.current = on;

  const prefs = useQuery({ ...reads.chatPreferences(), enabled: on, retry: false });

  const center = useMemo(
    () =>
      new AlertCenter({
        store: browserStore(),
        show: ({ title, body, tag, onClick }) => {
          try {
            const n = new Notification(title, { body, tag });
            n.onclick = () => {
              onClick();
              setUnseen(0);
              n.close();
            };
          } catch {
            /* the browser refused (for example Android Chrome needs a service worker) */
          }
        },
        open: (t) => latest.current.open(t),
        focusWindow: () => window.focus(),
        isOn: () => onRef.current,
        isFocused: () => document.visibilityState === "visible" && document.hasFocus(),
        isViewing: (t) => latest.current.isViewing(t),
        prefs: undefined,
      }),
    // One center per signed-in person: a switch starts over.
    [me],
  );

  useEffect(() => {
    center.setPrefs(prefs.data);
  }, [center, prefs.data]);

  const feed = useQuery({
    queryKey: [...keys.me, "alert-feed", me ?? ""],
    queryFn: async (): Promise<AlertFeed> => {
      const [work, chat] = await Promise.all([api.getMyAlertFeed(), api.getChatUnread().catch(() => null)]);
      const conversations: ConversationUnread[] = [];
      for (const n of chat?.nests ?? []) {
        for (const c of n.conversations) conversations.push({ nestId: n.nest_id, nestName: n.nest_name, id: c.id, unread: c.unread });
      }
      return { mentions: work.mentions ?? [], notifications: work.notifications ?? [], conversations };
    },
    enabled: on && !!me,
    refetchInterval: FEED_MS,
    refetchIntervalInBackground: true,
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    if (!feed.data) return;
    const { conversationsToRead } = center.process(feed.data);
    setUnseen(center.unseen);
    if (conversationsToRead.length === 0) return;
    const byNest = new Map<string, ConversationUnread[]>();
    for (const c of conversationsToRead) byNest.set(c.nestId, [...(byNest.get(c.nestId) ?? []), c]);
    for (const [nestId, list] of byNest) {
      api
        .listConversations(nestId)
        .then((r) => {
          for (const c of list) {
            const alert = conversationAlert(r.conversations, c);
            if (alert) center.showAlert(alert);
          }
          setUnseen(center.unseen);
        })
        .catch(() => undefined);
    }
  }, [center, feed.data]);

  useEffect(() => {
    const clear = () => {
      center.seen();
      setUnseen(0);
    };
    const visible = () => {
      if (document.visibilityState === "visible" && document.hasFocus()) clear();
    };
    window.addEventListener("focus", clear);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", clear);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [center]);

  return on ? unseen : 0;
}
