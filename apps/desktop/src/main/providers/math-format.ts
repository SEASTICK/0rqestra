// How every model writes math in Orqestra: LaTeX, which the app draws with KaTeX (ui/math.mjs) in the chat, agents'
// answers, reports, document previews and PDFs. One text, given to every model in every kind of prompt: the Manager in
// the chat (history.ts), Work directly (claude-code.ts workPrompt), the Tool Engine's agents (tool-engine/engine.ts) and
// the team's workers and reviewers (team/prompts.ts). The person never has to ask for it.
export const MATH_FORMAT = [
  "Math: write every mathematical expression in LaTeX; the app draws it as typeset math. This includes single symbols and",
  "short formulas in a sentence. Inline math goes between single dollar signs with no space just inside them: $E = mc^2$.",
  "A formula on its own goes on separate lines between $$ and $$. For several aligned steps or an equation system use",
  "\\begin{aligned} … \\end{aligned} or \\begin{cases} … \\end{cases} inside $$ … $$.",
  "Use LaTeX commands for fractions (\\frac{a}{b}), roots (\\sqrt{x}), integrals (\\int_0^1 f(x)\\,dx), derivatives",
  "(\\frac{dy}{dx}, \\frac{\\partial f}{\\partial x}), sums and limits (\\sum_{k=1}^{n}, \\lim_{x \\to 0}), matrices",
  "(\\begin{pmatrix} … \\end{pmatrix}), Greek letters (\\pi, \\alpha), indices (a_{ij}), exponents (x^{2}) and \\cdot, \\le, \\approx.",
  "Never write math as plain text or Unicode, such as P = π² · E · I / L²; write $P = \\frac{\\pi^2 EI}{L^2}$. Do not put math",
  "in code blocks or backticks, and do not escape the dollar signs. Write amounts of money as text, such as 25 kr or 5 USD.",
].join("\n");
