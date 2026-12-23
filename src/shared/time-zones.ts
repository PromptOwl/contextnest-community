/**
 * IANA zone renames that ICU (Node and Chromium) still reports under the old
 * name: `Intl.supportedValuesOf("timeZone")` lists "Asia/Calcutta" and
 * `resolvedOptions()` returns it. Stored zones and the zone picker both use
 * the current IANA name; Intl accepts both, so time math is unchanged.
 * Shared by the server (src/notify/email-prefs.ts) and the UI (EmailSetting).
 */
export const RENAMED_ZONES: Readonly<Record<string, string>> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Dacca": "Asia/Dhaka",
  "Asia/Thimbu": "Asia/Thimphu",
  "Asia/Ulan_Bator": "Asia/Ulaanbaatar",
  "Asia/Macao": "Asia/Macau",
  "Asia/Ujung_Pandang": "Asia/Makassar",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Godthab": "America/Nuuk",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Mendoza": "America/Argentina/Mendoza",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
};

/** The current IANA name for a zone name ICU may report under an old one. */
export const currentZoneName = (zone: string): string => RENAMED_ZONES[zone] ?? zone;

/** A zone list with old names replaced by current ones, de-duplicated and sorted. */
export function currentZoneNames(zones: readonly string[]): string[] {
  return [...new Set(zones.map(currentZoneName))].sort();
}
