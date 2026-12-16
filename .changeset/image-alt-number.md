---
"@promptowl/contextnest-community": patch
---

A document with an image whose alt text or title is only a number, such as `![390](…)`, opens in the editor again. It used to crash with "t.replace is not a function", because the editor reads a number-like alt text as a number. The image now saves back exactly as written.
