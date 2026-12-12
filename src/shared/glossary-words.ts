/**
 * The glossary's words for pins and nest roles, in one place for the server
 * and the UI (the UI imports this file). Hootie's Confirm card, the pin menus
 * and the Share dialog all read them here, so a card never names an action or
 * a role differently from the screen that does it (#773 walk-through W-1;
 * community glossary: "Pin for everyone", "Pin to my Home"; roles Viewer,
 * Editor, Admin). No imports.
 */

export const PIN_WORDS = {
  everyone: "Pin for everyone",
  me: "Pin to my Home",
  unpinEveryone: "Unpin for everyone",
  unpinMe: "Unpin from my Home",
  pinnedEveryone: "Pinned for everyone",
  pinnedMe: "Pinned to your Home",
} as const;

/** A nest role by its stored permission (read | write | admin). */
export const ROLE_WORDS = {
  read: "Viewer",
  write: "Editor",
  admin: "Admin",
} as const;
