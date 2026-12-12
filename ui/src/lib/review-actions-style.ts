/**
 * The one Approve / Reject button pair for governance decisions. ReviewActions
 * (document review) and the My Work inbox (archive requests) both render a
 * decision from these so the two workflows look like one.
 */
export const APPROVE_BUTTON_CLASS =
  "border-green-200 text-green-700 hover:bg-green-50 hover:text-green-800";
export const REJECT_BUTTON_CLASS =
  "border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800";
/** Request changes / Send back: amber, so a send-back never looks like a
 *  reject for good (glossary; #768 W3-7). */
export const SEND_BACK_BUTTON_CLASS =
  "border-amber-300 text-amber-800 hover:bg-amber-50 hover:text-amber-900";
