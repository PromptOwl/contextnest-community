---
"@promptowl/contextnest-community": minor
---

Schedules at a time of day (PO-1558 EX-1, EX-9). A schedule can now run at a time of day in a time zone, every day or on one weekday: `at_time` ("HH:MM"), `weekday` (0 = Sunday … 6, or null for every day) and `time_zone` (IANA) on `POST` and `PATCH /nests/:id/schedules`. The next run is the next local match, so "Mondays 8:00" stays 8:00 local when the clocks change. A new or edited timed schedule waits for its time instead of firing at once. Without `at_time` a schedule repeats every N minutes as before. In "Keep this nest current", daily and weekly runs ask for the time (and the day for weekly), in the owner's time zone, with Monday 8:00 as the default. Migration 108 adds the three nullable columns.
