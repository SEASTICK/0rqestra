import type { ConnectionRole, ProviderId } from "../providers/types";

// Every provider the Add AI screen offers, and how 0rqestra can connect to each. Checked against the
// providers' official documentation on 2026-11-29 (links in `docs`). A method is "supported" only when it
// fits how 0rqestra starts an agent: one text request, no tools of the provider's own, and the answer comes
// back as text that 0rqestra checks, shows for review and only then writes (team/runner.ts, access/).
// Anything else is listed as unavailable with the reason, so nobody is surprised by what happens.
//
// Wire formats the generic adapter speaks (connections/openai-compatible.ts):
// - "chat": OpenAI Chat Completions (POST {base}/chat/completions, streamed with server-sent events).
// - "responses": OpenAI Responses (POST {base}/responses), used by Perplexity's Agent API.

export type VendorId =
  | "anthropic" | "openai" | "google" | "xai" | "mistral" | "deepseek" | "alibaba"
  | "meta" | "github" | "moonshot" | "perplexity" | "cohere" | "custom";

export type MethodKind = "cli" | "api" | "custom";
export type Wire = "chat" | "responses";

export interface CatalogMethod {
  id: string;
  kind: MethodKind;
  label: string;
  supported: boolean;
  // Why it is not offered yet (shown on the card), or a short note when it is.
  note: string;
  // CLI methods that 0rqestra already runs: the built-in tool id (also the connection's id).
  tool?: ProviderId;
  // API and custom methods.
  wire?: Wire;
  baseUrl?: string;
  // Other official endpoints the user may pick (for example a region).
  baseUrls?: { label: string; url: string }[];
  keyRequired?: boolean;
  modelHint?: string;
  // Model ids from the provider's docs, offered before models are discovered. The user can type any other.
  models?: string[];
  billing: "subscription" | "api" | "local";
  roles: ConnectionRole[];
  // Windows and macOS: "verified" (run on that system with 0rqestra), "expected" (officially supported, not
  // run here), or "no".
  windows: "verified" | "expected" | "no";
  mac: "verified" | "expected" | "no";
  docs: string;
}

export interface CatalogVendor {
  id: VendorId;
  name: string;
  product: string;
  methods: CatalogMethod[];
}

// Roles of a text connection. Edits and commands reach the project only through 0rqestra's own checks,
// the folder permissions and the review before anything is written or run (access/), never through the
// provider's own tools. "tools" (the provider running tools itself) is never on: agents are started without.
const TEXT_ROLES: ConnectionRole[] = ["chat", "planning", "research", "files", "commands"];
const RESEARCH_ROLES: ConnectionRole[] = ["chat", "research"];

const NOT_INTEGRATED = "Not yet integrated: 0rqestra has not checked that this CLI can run one text-only request with all of its own tools off, which is how agents are started. Use the API option for now.";

export const CATALOG: CatalogVendor[] = [
  {
    id: "anthropic", name: "Anthropic", product: "Claude Code",
    methods: [{ id: "claude-cli", kind: "cli", label: "Claude Code (sign in with Claude)", supported: true, tool: "claude", note: "Your Claude subscription through the official CLI. Nothing is billed per use.", billing: "subscription", roles: TEXT_ROLES, windows: "verified", mac: "expected", docs: "https://code.claude.com/docs/en/setup" }],
  },
  {
    id: "openai", name: "OpenAI", product: "Codex",
    methods: [{ id: "codex-cli", kind: "cli", label: "Codex (sign in with ChatGPT)", supported: true, tool: "codex", note: "Your ChatGPT plan through the official CLI. Nothing is billed per use.", billing: "subscription", roles: TEXT_ROLES, windows: "verified", mac: "expected", docs: "https://github.com/openai/codex" }],
  },
  {
    id: "google", name: "Google", product: "Gemini",
    methods: [
      { id: "agy-cli", kind: "cli", label: "Antigravity CLI (sign in with Google)", supported: true, tool: "gemini", note: "Your Google AI Pro or Ultra plan through Google's Antigravity CLI. Text only: it stops if Gemini tries to use a tool.", billing: "subscription", roles: TEXT_ROLES, windows: "verified", mac: "expected", docs: "https://github.com/google-antigravity/antigravity-cli" },
      { id: "gemini-api", kind: "api", label: "Gemini API key", supported: true, wire: "chat", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyRequired: true, modelHint: "gemini-3.8-flash", models: ["gemini-3.8-flash"], note: "Google's OpenAI-compatible endpoint with a key from Google AI Studio.", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://ai.google.dev/gemini-api/docs/openai" },
    ],
  },
  {
    id: "xai", name: "xAI", product: "Grok",
    methods: [
      { id: "grok-cli", kind: "cli", label: "Grok Build CLI", supported: false, note: NOT_INTEGRATED, billing: "subscription", roles: [], windows: "expected", mac: "expected", docs: "https://docs.x.ai/build/overview" },
      { id: "xai-api", kind: "api", label: "xAI API key", supported: true, wire: "chat", baseUrl: "https://api.x.ai/v1", keyRequired: true, modelHint: "a Grok model id from the xAI console", note: "xAI's OpenAI-compatible API.", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://docs.x.ai/api/integrations" },
    ],
  },
  {
    id: "mistral", name: "Mistral", product: "Mistral and Devstral",
    methods: [
      { id: "vibe-cli", kind: "cli", label: "Mistral Vibe CLI", supported: false, note: NOT_INTEGRATED, billing: "subscription", roles: [], windows: "expected", mac: "expected", docs: "https://docs.mistral.ai/vibe/code/cli/install-setup" },
      { id: "mistral-api", kind: "api", label: "Mistral API key (includes Devstral)", supported: true, wire: "chat", baseUrl: "https://api.mistral.ai/v1", keyRequired: true, modelHint: "devstral-latest", models: ["devstral-latest", "devstral-small-latest", "mistral-medium-latest"], note: "Mistral's chat completions API. Find models to see the ones your key can use.", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://docs.mistral.ai/api" },
    ],
  },
  {
    id: "deepseek", name: "DeepSeek", product: "DeepSeek",
    methods: [
      { id: "deepseek-api", kind: "api", label: "DeepSeek API key", supported: true, wire: "chat", baseUrl: "https://api.deepseek.com", keyRequired: true, modelHint: "deepseek-flash", models: ["deepseek-flash", "deepseek-v4-pro"], note: "DeepSeek's OpenAI-compatible API. DeepSeek models on another compatible host: use Local or self-hosted model.", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://api-docs.deepseek.com/" },
    ],
  },
  {
    id: "alibaba", name: "Alibaba", product: "Qwen",
    methods: [
      { id: "qwen-cli", kind: "cli", label: "Qwen Code sign-in", supported: false, note: "Qwen OAuth sign-in was discontinued on 2026-04-15 (Qwen Code docs); Qwen Code now needs an API key or coding plan. Use the Qwen API option.", billing: "subscription", roles: [], windows: "expected", mac: "expected", docs: "https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/" },
      { id: "qwen-api", kind: "api", label: "Qwen API key (Model Studio)", supported: true, wire: "chat", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", baseUrls: [{ label: "Singapore", url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" }, { label: "US (Virginia)", url: "https://dashscope-us.aliyuncs.com/compatible-mode/v1" }, { label: "China (Beijing)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" }], keyRequired: true, modelHint: "a Qwen model id, e.g. qwen-plus", note: "Alibaba Cloud Model Studio's OpenAI-compatible mode. The key's region must match the endpoint.", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://www.alibabacloud.com/help/en/model-studio/qwen-code" },
    ],
  },
  {
    id: "meta", name: "Meta", product: "Llama",
    methods: [
      { id: "llama-ollama", kind: "custom", label: "Llama through Ollama (on this computer)", supported: true, wire: "chat", baseUrl: "http://localhost:11434/v1", keyRequired: false, modelHint: "llama3.2", note: "Ollama's OpenAI-compatible API. Free and local; pull a Llama model in Ollama first.", billing: "local", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://docs.ollama.com/api/openai-compatibility" },
      { id: "llama-hosted", kind: "custom", label: "Llama on another runtime or hosted endpoint", supported: true, wire: "chat", baseUrl: "", keyRequired: false, modelHint: "the host's Llama model id", note: "Any OpenAI-compatible server (LM Studio, vLLM, llama.cpp server, or a hosted provider).", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://docs.ollama.com/api/openai-compatibility" },
    ],
  },
  {
    id: "github", name: "GitHub", product: "Copilot",
    methods: [
      { id: "copilot-cli", kind: "cli", label: "Copilot CLI (sign in with GitHub)", supported: false, note: NOT_INTEGRATED, billing: "subscription", roles: [], windows: "expected", mac: "expected", docs: "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference" },
    ],
  },
  {
    id: "moonshot", name: "Moonshot", product: "Kimi",
    methods: [
      { id: "kimi-cli", kind: "cli", label: "Kimi Code CLI (Kimi membership)", supported: false, note: "Not yet integrated. Kimi Code is a Kimi membership benefit with its own endpoint and keys; Moonshot warns that tools posing as another coding client can lose membership benefits, so 0rqestra does not reuse it. Use the Moonshot API option.", billing: "subscription", roles: [], windows: "expected", mac: "expected", docs: "https://www.kimi.com/help/kimi-code/membership-guide" },
      { id: "moonshot-api", kind: "api", label: "Moonshot API key (Kimi Open Platform)", supported: true, wire: "chat", baseUrl: "https://api.moonshot.ai/v1", baseUrls: [{ label: "International", url: "https://api.moonshot.ai/v1" }, { label: "China", url: "https://api.moonshot.cn/v1" }], keyRequired: true, modelHint: "a Kimi model id from the platform", note: "A key from the Kimi Open Platform (not a Kimi Code membership key: the endpoint must match the key).", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://platform.moonshot.ai/docs" },
    ],
  },
  {
    id: "perplexity", name: "Perplexity", product: "Sonar",
    methods: [
      { id: "perplexity-api", kind: "api", label: "Perplexity API key (research)", supported: true, wire: "responses", baseUrl: "https://api.perplexity.ai/v1", keyRequired: true, modelHint: "sonar", models: ["sonar", "sonar-pro"], note: "Web-grounded answers for research. Sonar chat completions retired on 2026-09-27, so 0rqestra uses Perplexity's Agent API (Responses format).", billing: "api", roles: RESEARCH_ROLES, windows: "expected", mac: "expected", docs: "https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar" },
    ],
  },
  {
    id: "cohere", name: "Cohere", product: "Command",
    methods: [
      { id: "cohere-api", kind: "api", label: "Cohere API key", supported: true, wire: "chat", baseUrl: "https://api.cohere.ai/compatibility/v1", keyRequired: true, modelHint: "command-a-plus-05-2026", models: ["command-a-plus-05-2026"], note: "Cohere's Compatibility API for Command models.", billing: "api", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://docs.cohere.com/docs/compatibility-api" },
    ],
  },
  {
    id: "custom", name: "Local or self-hosted model", product: "Ollama, LM Studio, vLLM or any OpenAI-compatible server",
    methods: [
      { id: "custom-ollama", kind: "custom", label: "Ollama on this computer", supported: true, wire: "chat", baseUrl: "http://localhost:11434/v1", keyRequired: false, modelHint: "a model you pulled in Ollama, e.g. llama3.2", note: "Preset for Ollama at http://localhost:11434/v1. No key needed. Press Find models to pick a model you pulled, or type its id.", billing: "local", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://docs.ollama.com/api/openai-compatibility" },
      { id: "custom-openai", kind: "custom", label: "Any OpenAI-compatible endpoint", supported: true, wire: "chat", baseUrl: "", keyRequired: false, modelHint: "the server's model id", note: "Local or self-hosted (LM Studio, vLLM, llama.cpp server) or a hosted endpoint. A key is optional.", billing: "local", roles: TEXT_ROLES, windows: "expected", mac: "expected", docs: "https://platform.openai.com/docs/api-reference/chat" },
    ],
  },
];

export function findMethod(methodId: string): { vendor: CatalogVendor; method: CatalogMethod } | null {
  for (const vendor of CATALOG) {
    const method = vendor.methods.find((m) => m.id === methodId);
    if (method) return { vendor, method };
  }
  return null;
}
