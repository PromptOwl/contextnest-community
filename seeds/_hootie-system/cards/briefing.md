---
title: Briefing card
type: card
tags: [hootie, briefing, card]
used_by: Home's briefing card and Hootie's event cards (src/hootie/briefing.ts)
# Why each line is the person's. {who} is a person's name, {nest} a nest,
# {where} a channel or document, {verb} what happened, {due} a date.
why:
  review: "{who} asked for your review"
  deletion: "{who} asked to delete it; you manage {nest}"
  access: "{who} asked for {level} access; you decide access in {nest}"
  external: "Edited outside the app; you can accept or reject it"
  task_by: "{who} assigned it to you"
  task: "Assigned to you"
  due_today: " · due today"
  overdue: " · overdue since {due}"
  due_on: " · due {due}"
  mention: "{who} @mentioned you in {where}"
  reply: "A reply on a thread you are in"
  changed_by: "{who} {verb} it"
  changed: "It was {verb}"
  yours: " · you wrote it"
# The fixed line when nothing is new (EX-22): no model call.
quiet:
  since: "Nothing new since your last visit"
  first: "Nothing new this week"
  none_waiting: "{head}, and nothing waits on you."
  one_waiting: "{head}. One thing still waits on you."
  many_waiting: "{head}. {n} things still wait on you."
---
The words Hootie's briefing uses. Change a line here and the next briefing says it; the facts behind each line come from the product's own reads (My Work, the inbox, the Stream) as the person.
