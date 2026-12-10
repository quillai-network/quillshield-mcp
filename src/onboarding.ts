/**
 * The quillshield_onboarding prompt: a first run in a new agent. It greets, says in four bullets
 * what the agent can do here, then shows the org wallet. Without a key it explains the one step
 * a person has to take, so the agent neither retries nor asks for the key in chat.
 */
import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import { API_KEYS_URL } from "./cli/config.ts";

export const ONBOARDING_PROMPT = "quillshield_onboarding";

/** What the agent can do here, one bullet each. */
export const ONBOARDING_BULLETS = [
  "Quote a review of a Foundry project (a git URL, a folder, a .zip or one .sol file) at a fixed price, before anything is charged.",
  "Start the review only after you say yes, paid from your organization's QuillShield wallet.",
  "Follow the review while it runs and tell you when it finishes.",
  "List the findings and fetch the report.",
];

const INTRO =
  "Greet me and say in one sentence that QuillShield runs an AI-Powered Code Review of Solidity code in Foundry projects. " +
  "Then list what you can do from here, in these 4 bullets:\n" +
  ONBOARDING_BULLETS.map((b) => `- ${b}`).join("\n");

const WITH_KEY =
  "Then call get_wallet and tell me the balance in dollars: prepaid credit, refund credit and the new-account credit. " +
  `If get_wallet says the key was not accepted, tell me a person should check or recreate it in Settings, API keys (${API_KEYS_URL}). ` +
  "Never ask me to paste a key into chat.";

const WITHOUT_KEY =
  "QuillShield is not set up in this MCP config yet: there is no QUILLSHIELD_API_KEY, so don't call get_wallet. " +
  `Explain that an organization owner or admin creates a qs_live_ key in Settings, API keys (${API_KEYS_URL}), ` +
  "where the dashboard also shows the MCP config to use. " +
  "They add the key to that config's env as QUILLSHIELD_API_KEY and restart the agent. " +
  "Never ask me to paste the key into chat.";

export function onboardingPrompt(hasKey: boolean): GetPromptResult {
  return {
    description: hasKey ? "Get started: what QuillShield does here, then the wallet." : "Get started: set up the API key first.",
    messages: [{ role: "user", content: { type: "text", text: `${INTRO}\n\n${hasKey ? WITH_KEY : WITHOUT_KEY}` } }],
  };
}
