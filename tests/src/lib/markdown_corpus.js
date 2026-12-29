/**
 * Markdown corpus for PO-1811 (EX-4 and EX-5): the documents the rendering
 * tests open, shared by the vitest goldens (test/*-markdown-golden.test.ts)
 * and the e2e specs (document_rendering, share_link_rendering), so the unit
 * layer and the browser read the very same text.
 *
 * Never change a string here without re-capturing the goldens on the tree
 * BEFORE a dependency upgrade (CAPTURE_GOLDEN=1, see
 * test/characterization/golden.ts). A golden that differs after an upgrade is
 * a behaviour change to report, not a fixture to refresh.
 */

/**
 * What the XSS payloads in the corpus would do if they ever ran: set this
 * global and open a dialog. The e2e specs listen for both.
 */
export const XSS_SENTINEL = '__cnPo1811Xss';

/** EX-4: one document with everything a reader expects to see formatted. */
export const EX4_DOCUMENT = [
  '# Release handbook',
  '',
  'Intro paragraph with **bold**, _italic_, ~~struck~~ and `inline code`.',
  '',
  '## Checklist',
  '',
  '- Tag the build',
  '- Write the notes',
  '  - Nested item',
  '',
  '1. First step',
  '2. Second step',
  '',
  '## Owners',
  '',
  '| Area | Owner | Hours |',
  '| :--- | :---: | ---: |',
  '| Build | Ana | 4 |',
  '| Docs | Ben | 2 |',
  '',
  '## Code',
  '',
  '```js',
  'const answer = 1 + 1;',
  'console.log(answer);',
  '```',
  '',
  '## Links',
  '',
  'Docs live at https://example.com/docs/start?ref=po1811 for everyone.',
  '',
  'Questions: [Write to the team](mailto:team@example.com).',
  '',
  '> Quoted guidance stays a quote.',
  '',
  '## Payloads that must stay inert',
  '',
  `<script>window.${XSS_SENTINEL}='script';alert('po1811-script')</script>`,
  '',
  `<img src="x" onerror="window.${XSS_SENTINEL}='onerror';alert('po1811-onerror')">`,
  '',
  `[Click here](javascript:window.${XSS_SENTINEL}='link';alert('po1811-link'))`,
  '',
  'Last line of the handbook.',
  '',
].join('\n');

/** What the reader sees of EX4_DOCUMENT once it is rendered. */
export const EX4_VISIBLE = {
  heading: 'Release handbook',
  subheadings: ['Checklist', 'Owners', 'Code', 'Links'],
  listItems: ['Tag the build', 'Write the notes', 'Nested item', 'First step', 'Second step'],
  tableCells: ['Area', 'Owner', 'Hours', 'Build', 'Ana', 'Docs', 'Ben'],
  code: 'const answer = 1 + 1;',
  bareUrl: 'https://example.com/docs/start?ref=po1811',
  mailtoText: 'Write to the team',
  mailtoHref: 'mailto:team@example.com',
  lastLine: 'Last line of the handbook.',
};

/**
 * EX-4: small documents, one shape each, for the goldens. Keys are stable:
 * they are the golden's entry names.
 */
export const EX4_CASES = {
  'ex4-document': EX4_DOCUMENT,
  headings: '# One\n\n## Two\n\n### Three\n\n#### Four\n\nSetext\n======\n\n## Same\n\n## Same\n\n## Ünïcödé — headings ✓\n',
  lists:
    '- a\n- b\n  - b.1\n    - b.1.1\n- c\n\n3. three\n4. four\n\n* star\n+ plus\n\n- [ ] open task\n- [x] done task\n\n1) paren\n2) paren two\n',
  'table-alignment': '| L | C | R | N |\n| :-- | :-: | --: | --- |\n| a | b | c | d |\n| `x|y` | **b** | [l](https://example.com) | \\| |\n',
  'table-ragged': '| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n\nnot | a | table\n',
  'code-blocks': '```ts\nconst a: number = 1;\n```\n\n~~~\ntilde fence\n~~~\n\n    indented code\n    line two\n\n```\n<script>alert(1)</script>\n```\n',
  'inline-code': 'Use `code`, ``a `tick` inside``, and `` ` `` alone.\n',
  'bare-urls':
    'See https://example.com/path?q=1&r=2#frag, http://example.org/a_(b) and https://example.net/end.\n\nwww.example.com and CONTEXT.md and example.com/x stay text.\n\nftp://files.example.com/x\n',
  mailto:
    'Bare mailto:someone@example.com here.\n\nLink [mail us](mailto:a@example.com?subject=Hi%20there).\n\nAutolink <mailto:b@example.com> and plain c.d+e@example.co.uk.\n',
  autolinks: '<https://example.com/auto> <http://example.org> <ftp://x.example> <not a link>\n',
  'unsafe-links':
    '[js](javascript:alert(1)) [JS](JAVASCRIPT:alert(1)) [vb](vbscript:msgbox(1)) [data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==) [file](file:///etc/passwd) [img](data:image/png;base64,iVBORw0KGgo=)\n\n![x](javascript:alert(1))\n\n<javascript:alert(1)>\n',
  'raw-html':
    '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<iframe src="https://example.com"></iframe>\n\n<svg onload=alert(1)></svg>\n\n<a href="javascript:alert(1)">a</a>\n\n<style>body{display:none}</style>\n\nInline <b onclick="alert(1)">bold</b> and <span style="x">span</span>.\n\n<div>\n*not emphasis inside html block*\n</div>\n',
  'html-comments': 'Before <!-- hidden --> after.\n\n<!--\nblock comment\n-->\n\nTail.\n',
  emphasis: '*a* **b** ***c*** _d_ __e__ ~~f~~ **unclosed *mixed** text_ snake_case_word\n',
  blockquotes: '> one\n>> nested\n> back\n\n> - list in quote\n> `code`\n',
  'breaks-and-rules': 'line one\nline two  \nhard break\n\n---\n\n***\n\n___\n',
  entities: '&copy; &amp; &lt;tag&gt; &#169; &#x1F600; &unknown; AT&T 5 < 6 > 4 "quotes" \'single\'\n',
  images: '![Alt text](https://example.com/a.png "Title")\n\n![](https://example.com/empty-alt.png)\n\n[![linked](https://example.com/b.png)](https://example.com)\n',
  'reference-links': '[ref][r1] and [collapsed][] and [shortcut].\n\n[r1]: https://example.com/r1 "Ref One"\n[collapsed]: https://example.com/c\n[shortcut]: <https://example.com/s s>\n',
  escapes: '\\*not em\\* \\# not heading \\[not link\\](x) \\<b\\> back\\\\slash\n',
  unicode: 'Emoji 🚀 ✓, RTL שלום, CJK 日本語, combining é, zero-width a​b.\n',
  'wiki-links': 'See [[Other doc]] and [[Other doc|the label]] and [[Other doc#Some Section]] and [[Missing doc]].\n\n| col | link |\n|---|---|\n| x | [[Other doc|in table]] |\n\n[doc link](nodes/other-doc) [md link](other-doc.md) [missing](nodes/missing)\n',
  glossary: 'The Steward approves. A steward again. Not in `Steward code`.\n\n## Steward heading\n',
  'container-blocks':
    ':::tip\nHeads **up**\n:::\n\n:::warning\nCareful\n:::\n\n::: toggle Click me\nHidden body\n:::\n\n:::: columns\n::: column\nLeft\n:::\n::: column\nRight\n:::\n::::\n',
};

/**
 * EX-5: inputs that made markdown-it or linkify-it spend super-linear time.
 * `mailto-run` is the one PO-1811's upgrade fixes (today about 6 s on the
 * renderers with linkify on); the others are guards that are fast today and
 * must stay fast.
 */
export const EX5_CASES = {
  'mailto-run': 'mailto:'.repeat(32000),
  'unmatched-quotes': `'a" `.repeat(40000),
  'inline-html-run': '<a b="'.repeat(30000),
  'multiline-reference-definition': `[x]: /url\n${'"title\n'.repeat(20000)}`,
};

/** EX-5: one document holding every pathological shape, for the browser specs. */
export const EX5_DOCUMENT = [
  '# Pathological input',
  '',
  'First readable line.',
  '',
  EX5_CASES['mailto-run'],
  '',
  EX5_CASES['unmatched-quotes'],
  '',
  EX5_CASES['inline-html-run'],
  '',
  EX5_CASES['multiline-reference-definition'],
  '',
  'Last readable line.',
  '',
].join('\n');
