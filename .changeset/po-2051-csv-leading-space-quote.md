---
"@promptowl/contextnest-community": patch
---

Fix CSV table parsing splitting quoted values that have leading whitespace after a comma (po-2051).

- In `ui/src/lib/csv-table.ts` (`parseDelimited`), recognize an opening quote after leading whitespace in comma/semicolon CSV (e.g. `Blue, "Big, quiet", 2`) and clear the leading whitespace before entering quoted mode. Quotes inside non-empty unquoted values remain literal.
- Prevents editing one row in Table view from corrupting and column-shifting another untouched row on save/publish.
