import { readFileSync } from "fs";
import path from "path";
import { getGoogleAuth } from "@/lib/connectors";
import { claudeEngine } from "@/lib/engines/claude";
import { logRequest } from "@/lib/jarvisLog";
import { google } from "googleapis";

export const dynamic = "force-dynamic";

export async function GET() {
  const vaultPath = process.env.OBSIDIAN_VAULT_PATH;
  // context note the focus items are generated from; override with FOCUS_CONTEXT_FILE
  const contextFile =
    process.env.FOCUS_CONTEXT_FILE ??
    (vaultPath ? path.join(vaultPath, "Personal", "Executive Assistant.md") : null);
  let execContext = "";
  if (contextFile) {
    try { execContext = readFileSync(contextFile, "utf-8"); } catch { /* skip */ }
  }

  // Pull today's calendar events for context
  let calendarSummary = "";
  try {
    const { client } = getGoogleAuth();
    const cal = google.calendar({ version: "v3", auth: client });
    const now = new Date();
    const end = new Date(now); end.setHours(23, 59, 59, 999);
    const res = await cal.events.list({
      calendarId: "primary", timeMin: now.toISOString(), timeMax: end.toISOString(),
      singleEvents: true, orderBy: "startTime", maxResults: 10,
    });
    const events = (res.data.items ?? []).map(e => e.summary ?? "").filter(Boolean);
    if (events.length) calendarSummary = `Today's calendar: ${events.join(", ")}`;
  } catch { /* no calendar context */ }

  if (!execContext) {
    return Response.json({
      connected: false,
      reason: "No focus context — set OBSIDIAN_VAULT_PATH (expects Personal/Executive Assistant.md) or FOCUS_CONTEXT_FILE in .env.local",
    });
  }

  const today = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  const run = await claudeEngine.run({
    source: "focus",
    tools: [],
    systemPrompt: "You generate concise, specific daily focus items for a personal AI dashboard. Return only a JSON array of objects with keys: priority (1-5), category (string like 'Academics', 'Buddy Check', 'A.T.L.A.S.', 'Ithildin', 'Health'), task (specific actionable string, max 12 words), and detail (one sentence of context, max 20 words). No markdown, no explanation, just the JSON array.",
    prompt: `Today is ${today}. ${calendarSummary}\n\nContext:\n${execContext}\n\nGenerate 5 specific, goal-oriented focus items for today based on active projects and upcoming deadlines. Be concrete: not "work on Buddy Check" but "decide which features the Buddy Check v1 keeps". Order by urgency.`,
  });
  logRequest({ source: "dashboard", input: "focus items", route: "focus", result: run.ok ? "ok" : run.error ?? "failed", runId: run.runId });
  if (!run.ok) {
    return Response.json({ connected: false, reason: `claude run failed: ${run.error}` });
  }

  const text = run.text;
  try {
    const clean = text.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    const items = JSON.parse(clean);
    return Response.json({ connected: true, items, date: today });
  } catch {
    return Response.json({ connected: false, reason: "Failed to parse focus items", raw: text });
  }
}
