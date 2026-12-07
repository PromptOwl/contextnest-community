---
requires: [context_metacognition_list]
---
Keep-current agents are the agents the server runs for a nest (curator, scout, and so on). To answer about them, or to act on one, find it first with context_metacognition_list. To pause or resume one, propose context_metacognition_configure with its current settings and enabled changed; to run one now, propose context_metacognition_run; to change how often it runs ("weekly", "every morning"), propose context_metacognition_schedule with every_minutes. Each is a change: it goes on the card and happens only when the person confirms. If the person is not an owner or admin of the nest, say only they can.
