/**
 * App pins (PO-1613): a pinned view that is an app (its layout has an html
 * block) shows as an icon tile on Home and the nest's front, and opens as the
 * app, full screen. Pure rules, kept out of the components so they are tested
 * without mounting React.
 */
import type { DocPin, DocPins } from "./api";
import { nestPath } from "./nest-url";

/** The view in its nest, opened as the app, full screen (PO-1585's `app=1`). */
export function appHref(nestId: string, nodeId: string): string {
  return `${nestPath(nestId)}?doc=${encodeURIComponent(nodeId)}&app=1`;
}

/**
 * The nest front's tiles are the apps pinned for everyone, in the steward's
 * order. My own app pins live on Home, so they are neither tiles nor chips
 * here. Every other pin stays a chip in Pinned.
 */
export function splitAppPins(pins: DocPins): { apps: DocPin[]; rest: DocPins } {
  const apps = pins.editorial.filter((p) => p.app === true);
  return {
    apps,
    rest: {
      ...pins,
      editorial: pins.editorial.filter((p) => p.app !== true),
      personal: pins.personal.filter((p) => p.app !== true),
    },
  };
}

/** The pin menu's words: an app says where its tile goes. */
export function pinMenuLabels(isApp: boolean): { everyone: string; me: string } {
  return isApp
    ? { everyone: "Pin to nest front", me: "Pin to my Home" }
    : { everyone: "Pin for everyone", me: "Pin for me" };
}
