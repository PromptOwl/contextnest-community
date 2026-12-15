/**
 * The name and the timing of a schedule: the Repeat box of the distill form
 * and the Edit dialog of the Schedules tab use the same fields.
 */
import { WEEKDAYS, type RepeatForm } from "../../lib/distill";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const SELECT = "h-9 w-full rounded-md border bg-background px-2 text-sm";

export function ScheduleFields({
  idPrefix,
  name,
  onName,
  timing,
  onTiming,
  timeZone,
  disabled,
}: {
  /** Makes the field ids unique when two forms are on one page. */
  idPrefix: string;
  name: string;
  onName: (name: string) => void;
  timing: RepeatForm;
  onTiming: (timing: RepeatForm) => void;
  /** The time zone of the times, for the hint. */
  timeZone: string;
  disabled: boolean;
}) {
  const id = (s: string) => `${idPrefix}-${s}`;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5 sm:col-span-3">
          <Label htmlFor={id("name")}>Name</Label>
          <Input id={id("name")} value={name} onChange={(e) => onName(e.target.value)} maxLength={80} placeholder="Meet notes" disabled={disabled} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={id("kind")}>How often</Label>
          <select id={id("kind")} className={SELECT} value={timing.kind} disabled={disabled} onChange={(e) => onTiming({ ...timing, kind: e.target.value as RepeatForm["kind"] })}>
            <option value="hours">Every few hours</option>
            <option value="day">Every day</option>
            <option value="week">Every week</option>
          </select>
        </div>
        {timing.kind === "hours" ? (
          <div className="space-y-1.5">
            <Label htmlFor={id("hours")}>Hours between runs</Label>
            <Input id={id("hours")} type="number" min={1} max={168} value={timing.hours} disabled={disabled} onChange={(e) => onTiming({ ...timing, hours: Number(e.target.value) })} />
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor={id("time")}>Time</Label>
            <Input id={id("time")} type="time" value={timing.time} disabled={disabled} onChange={(e) => onTiming({ ...timing, time: e.target.value })} />
          </div>
        )}
        {timing.kind === "week" && (
          <div className="space-y-1.5">
            <Label htmlFor={id("day")}>Day</Label>
            <select id={id("day")} className={SELECT} value={timing.weekday} disabled={disabled} onChange={(e) => onTiming({ ...timing, weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{timing.kind === "hours" ? "Runs every few hours from its last run." : `Times are in ${timeZone}.`}</p>
    </div>
  );
}
