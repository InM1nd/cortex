#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  AUTH_EXIT_CODE,
  createConnectionProvider,
  createCortexClient,
  loginWithPassword,
  NotLoggedInError,
  readSession,
  sendOtp,
  verifyOtp,
  type Session,
} from "./auth.ts";
import { checkFreshness, formatCheckReport } from "./check.ts";
import { validateServerUrl } from "@cortex/core";
import { configDir, DEFAULT_URL, errorMessage, fetchOnline, mirrorDir, OfflineError } from "./config.ts";
import { runMcpServer } from "./mcp.ts";
import { syncMirror, watchMirror } from "./mirror.ts";
import { detectRepo } from "./repo.ts";
import { SupabaseStore } from "./store.ts";
import { brainSearch } from "./tools.ts";

const HELP = `brain — Cortex CLI and MCP server

Usage:
  brain login [--url <url>] [--anon-key <key>] [--email <email>] [--password <pw> | --otp]
  brain status                     session, server reachability, repo key for cwd
  brain mcp                        MCP server on stdio (brain_search, brain_get, brain_save)
  brain mirror [--watch] [--dir <path>]
                                   read-only .md mirror (default ~/brain, or CORTEX_MIRROR_DIR)
  brain capture <text...>          inbox capture for LLM triage
  brain search <query...> [--project <key|*>] [--type <type>] [--limit <n>]
  brain check [dir]                flag notes whose source file changed (git hash-object)
  brain --help

Environment: CORTEX_CONFIG_DIR (default ~/.config/cortex), CORTEX_MIRROR_DIR, CORTEX_ANON_KEY, CORTEX_PASSWORD.
`;

async function prompt(question: string, hidden = false): Promise<string> {
  if (!process.stdin.isTTY) throw new Error(`missing ${question.replace(/:\s*$/, "")} (no TTY to prompt)`);
  if (!hidden) {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
    }
  }
  process.stderr.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          done();
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          done();
          reject(new Error("cancelled"));
          return;
        }
        value = char === "\u007f" ? value.slice(0, -1) : value + char;
      }
    };
    const done = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write("\n");
    };
    process.stdin.on("data", onData);
  });
}

async function login(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: "string" },
      "anon-key": { type: "string" },
      email: { type: "string" },
      password: { type: "string" },
      otp: { type: "boolean", default: false },
    },
  });
  const previous = await readSession().catch(() => null);
  const checked = validateServerUrl(values.url ?? previous?.url ?? (DEFAULT_URL || (await prompt("Server URL (https://…): "))));
  if (!checked.ok) throw new Error(`invalid --url: ${checked.error}`);
  const url = checked.url;
  const anonKey =
    values["anon-key"] ??
    process.env.CORTEX_ANON_KEY ??
    (previous?.url === url ? previous.anonKey : undefined) ??
    (await prompt("Anon key: "));
  const email = values.email ?? previous?.email ?? (await prompt("Email: "));
  const target = { url, anonKey };

  let session: Session;
  if (values.otp) {
    await sendOtp(target, email);
    session = await verifyOtp(target, email, await prompt(`Code sent to ${email}: `));
  } else {
    const password = values.password ?? process.env.CORTEX_PASSWORD ?? (await prompt("Password: ", true));
    session = await loginWithPassword(target, email, password);
  }

  const { error } = await createCortexClient(session).rpc("ensure_user_defaults");
  if (error) console.error(`warning: ensure_user_defaults failed: ${error.message}`);
  console.log(`logged in as ${session.email ?? session.userId} at ${url}`);
}

async function status(): Promise<void> {
  const session = await readSession();
  const repo = detectRepo(process.cwd());
  const lines = [
    `config: ${configDir()}`,
    `mirror: ${mirrorDir()}`,
    `repo:   ${repo ? `${repo.key}${repo.aliases.length > 1 ? ` (aliases: ${repo.aliases.join(", ")})` : ""}` : "not a git repository"}`,
  ];
  if (!session) {
    lines.push("session: not logged in (brain login)");
  } else {
    const minutes = Math.round((session.expiresAt * 1000 - Date.now()) / 60_000);
    lines.push(`session: ${session.email ?? session.userId} @ ${session.url} (token ${minutes >= 0 ? `valid ${minutes} min` : "expired, refreshes on use"})`);
    try {
      const response = await fetchOnline(fetch, `${session.url}/auth/v1/health`, { headers: { apikey: session.anonKey } });
      lines.push(`server: ${response.ok ? "online" : `HTTP ${response.status}`}`);
    } catch (error) {
      lines.push(`server: ${error instanceof OfflineError ? "offline" : errorMessage(error)} (brain search falls back to the mirror)`);
    }
  }
  console.log(lines.join("\n"));
}

async function connectStore(timeoutMs?: number): Promise<SupabaseStore> {
  const connect = createConnectionProvider(timeoutMs === undefined ? {} : { timeoutMs });
  return new SupabaseStore(await connect());
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  switch (command) {
    case "login":
      return login(rest);
    case "status":
      return status();
    case "mcp":
      return runMcpServer({ cwd: process.cwd(), mirrorDir: mirrorDir() });
    case "mirror": {
      const { values } = parseArgs({
        args: rest,
        options: { watch: { type: "boolean", default: false }, dir: { type: "string" } },
      });
      const dir = mirrorDir(values.dir);
      // Attachments up to 25 MB: allow slow downloads.
      const connect = createConnectionProvider({ timeoutMs: 120_000 });
      if (values.watch) return watchMirror(connect, dir);
      const stats = await syncMirror(new SupabaseStore(await connect()), dir);
      console.log(
        `mirror ${dir}: ${stats.written} written, ${stats.unchanged} unchanged, ${stats.pruned} pruned, ` +
          `${stats.downloaded} assets downloaded, ${stats.assetsSkipped} assets current`,
      );
      for (const error of stats.assetErrors) console.error(`asset failed: ${error}`);
      return;
    }
    case "capture": {
      const text = rest.join(" ").trim();
      if (!text) throw new Error("usage: brain capture <text>");
      const store = await connectStore();
      console.log(`capture ${await store.insertCapture(text, randomUUID())} queued for triage`);
      return;
    }
    case "search": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { project: { type: "string" }, type: { type: "string" }, limit: { type: "string" } },
      });
      const result = await brainSearch(
        { cwd: process.cwd(), mirrorDir: mirrorDir(), store: () => connectStore() },
        {
          query: positionals.join(" "),
          ...(values.project ? { project: values.project } : {}),
          ...(values.type ? { type: values.type } : {}),
          ...(values.limit ? { limit: Number(values.limit) } : {}),
        },
      );
      for (const item of result.content) if (item.type === "text") console.log(item.text);
      return;
    }
    case "check": {
      const report = await checkFreshness(await connectStore(), rest[0] ?? process.cwd());
      console.log(formatCheckReport(report));
      return;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(HELP);
      return;
    default:
      process.stderr.write(`unknown command: ${command}\n\n${HELP}`);
      process.exitCode = 2;
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`brain: ${errorMessage(error)}`);
  process.exitCode = error instanceof NotLoggedInError ? AUTH_EXIT_CODE : 1;
});
