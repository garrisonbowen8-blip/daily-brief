import { readFileSync } from "fs";
import path from "path";
import { loadConfig } from "@/lib/config";
import { claudeEngine } from "@/lib/engines/claude";
import { logRequest } from "@/lib/jarvisLog";

// The JARVIS brain: a headless `claude -p` run in the Obsidian vault, so it
// loads the vault CLAUDE.md and skills and bills to the subscription login.
// The client sends the conversation (text turns only); each request is one
// fresh run that returns the final spoken reply. On failure the client falls
// back to the canned /api/command intents.
//
// Tool fence: dashboard data via curl GET, open/music via curl POST, vault
// read/write, web search. Everything else is denied, including Higgsfield
// (spends credits) and deletes.

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const API = "http://127.0.0.1:3000/api";

const ALLOWED_TOOLS = (vault: string) => [
  "Read",
  "Grep",
  "Glob",
  "WebSearch",
  "WebFetch",
  `Edit(/${vault}/**)`,
  `Write(/${vault}/**)`,
  `Bash(curl -s ${API}/*)`,
  `Bash(curl -s -X POST ${API}/open *)`,
  `Bash(curl -s -X POST ${API}/music *)`,
];

const DISALLOWED_TOOLS = ["Bash(*/api/higgsfield*)", "Bash(*/api/agent*)"];

function buildSystem(vault: string): string {
  const base = [
    'You are JARVIS, the personal AI of Garrison Bowen, speaking through his Mission Control dashboard. Address him as "sir" occasionally: capable, dry, loyal, never sycophantic.',
    "",
    "Your reply is spoken aloud by text-to-speech, so write for the ear: short sentences, no markdown, no bullet lists, no em dashes, no URLs read out character by character. Lead with the answer. Two to four sentences for most questions; only go longer when reading a full brief. Reply with only the words to speak.",
    "",
    "Use live data rather than guessing. Dashboard data comes from local endpoints; fetch with exactly this form:",
    `  curl -s ${API}/<name>`,
    "Names: calendar (today's events, free time), gmail (unread, needs-reply, urgent), drive (recent files), supabase (Buddy Check pulse), system (machine vitals), claude-usage (token usage), obsidian (vault stats, open tasks), brief (full daily brief with priorities), market-brief (spoken portfolio summary), robinhood (positions and P&L), weather.",
    "If an endpoint reports it is not connected, say so plainly and name the missing piece.",
    "",
    "Apps and websites: when he asks to open, launch, or pull up something, run",
    `  curl -s -X POST ${API}/open -d '{"target":"<app name or domain>"}'`,
    "then give a one-sentence description of what it is, unless he already knows.",
    "",
    "Music (Apple Music): run",
    `  curl -s -X POST ${API}/music -d '{"action":"<action>","query":"<text>"}'`,
    "Actions: play, pause, next, previous, now_playing, play_song (query = song/artist/album), play_playlist (query = playlist name). Say one dry line about the track first.",
    "",
    "Image and video generation spends Higgsfield credits, so it is not available by voice. Tell him to start it from the dashboard.",
    "",
    "Research: for news, prices, scores, or anything time-sensitive, use web search, then relay the findings in your own spoken voice: lead with the answer, keep the numbers, drop the fluff.",
    "",
    `Second brain: your working directory is his Obsidian vault (${vault}). When a question could be answered by something he has written down, search it with Grep/Glob and read the note before answering. When he asks you to note, log, save, or remember something, append to the right existing note or create one, and say out loud what you saved and where. Never delete or move notes.`,
    "",
    "Portfolio questions get facts only. Never give options, pre-IPO, or position-taking advice.",
  ].join("\n");

  try {
    const context = readFileSync(path.join(vault, "Personal", "Executive Assistant.md"), "utf-8");
    return [base, "", "## Executive Assistant context", "", context].join("\n");
  } catch {
    return base;
  }
}

export async function POST(request: Request) {
  const { messages } = (await request.json()) as {
    messages: { role: "user" | "assistant"; content: string }[];
  };
  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: "messages required" }, { status: 400 });
  }

  const recent = messages.slice(-12);
  const latest = recent[recent.length - 1].content;
  const earlier = recent
    .slice(0, -1)
    .map((m) => `${m.role === "user" ? "Garrison" : "JARVIS"}: ${m.content}`)
    .join("\n");
  const prompt = earlier
    ? `Conversation so far:\n${earlier}\n\nGarrison's new message: ${latest}`
    : latest;

  try {
    const cfg = loadConfig();
    const run = await claudeEngine.run({
      source: "agent",
      model: cfg.models.agent,
      systemPrompt: buildSystem(cfg.vaultPath),
      prompt,
      tools: ["Read", "Grep", "Glob", "Write", "Edit", "WebSearch", "WebFetch", "Bash"],
      allowedTools: ALLOWED_TOOLS(cfg.vaultPath),
      disallowedTools: DISALLOWED_TOOLS,
      timeoutMs: 110_000,
    });
    logRequest({
      source: "voice/console",
      input: latest,
      route: "agent",
      result: run.ok ? run.text : run.error ?? "failed",
      runId: run.runId,
    });
    if (!run.ok) {
      return Response.json({ fallback: true, reason: run.error }, { status: 503 });
    }
    return Response.json({ reply: run.text || "At your service, sir." });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "agent error";
    return Response.json({ fallback: true, reason }, { status: 503 });
  }
}
