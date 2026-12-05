# Math in replies, reports and documents

Every model writes math in LaTeX, and the app draws it with KaTeX, the way ChatGPT and Claude show it. Users do
not have to ask for it.

## The instruction

`apps/desktop/src/main/providers/math-format.ts` holds one shared instruction, `MATH_FORMAT`. It tells the model to:

- write inline math between `$`;
- put equations on their own lines between `$$`;
- use `aligned`, `cases` and `pmatrix` for systems and matrices;
- write money as text.

Every prompt that produces text a person reads includes it:

| Prompt | Used by |
|---|---|
| `buildPrompt` (history.ts) | Chat, Orqestra AI chat and the Manager's strict core |
| `workPrompt` (claude-code.ts) | CLI tools working in a project |
| The Tool Engine's rules (engine.ts) | Every agent kind |
| `instructionsText` (team/prompts.ts) | Workers, open requests and reviewers |

Raw prompts that expect JSON (the planner, connection tests) do not get it.

## Rendering

KaTeX 0.19.1 is vendored in `apps/desktop/vendor/katex`; see `PROVENANCE.md` there for the version, the checksum and
how to update it. The build bundles it offline, so nothing is loaded from the network.

**Delimiters.** `$…$`, `\(…\)`, `$$…$$` and `\[…\]` are all recognized, inline or as blocks. So are standing
environments: `\begin{align}`, `equation`, `gather` and their relatives.

**Prices.** A single `$` followed by a digit stays text, so "$5 och $10" is not read as math.

**While a reply streams.** `withoutOpenMath` holds back math that has not been closed yet, including a lone `$` at
the very end. An open display block keeps its last good render, or shows a quiet "…" until it closes. No raw LaTeX
flashes by.

**When KaTeX cannot draw something.** The expression is shown as readable text (`tex.mjs`), never as code.

**Safety.** KaTeX runs with `trust: false`, so `\href`, `\url`, `\includegraphics` and `\htmlClass` are refused.
The HTML inserted into the page comes from KaTeX, not from the model.

**Where it is used.** `Markdown.jsx` draws math in:

- chat replies;
- agent answers (AgentPanel, TeamRun);
- the document preview and its thumbnail.

**PDF.** `markdownToHtml(..., "katex")` typesets the math, with KaTeX's CSS and fonts embedded as data URLs. The
Google Docs clipboard keeps math as text, since Docs drops KaTeX's styles.

## Verified

- In the packaged customer app, all five Orqestra AI models answered the same Swedish exam question, which did not
  mention LaTeX: claude-sonnet-5-5, claude-haiku-5-5, gpt-5.6-terra, gpt-6.2-sol and gpt-6-luna.
- Every final answer rendered with 0 KaTeX errors, 0 fallbacks and no visible `$` or raw commands, in light and dark
  themes.
- The same text checked out as a document preview and as a PDF.
