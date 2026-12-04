// Entry point for self-hosted supabase/edge-runtime (`start --main-service .../main`): each request
// runs in an isolated user worker for the named function, as on Supabase Cloud.
import { resolveFunctionName } from "./router.ts";

interface UserWorker {
  fetch(request: Request): Promise<Response>;
}

declare const EdgeRuntime: {
  userWorkers: {
    create(options: {
      servicePath: string;
      memoryLimitMb: number;
      workerTimeoutMs: number;
      noModuleCache: boolean;
      envVars: [string, string][];
      forceCreate: boolean;
    }): Promise<UserWorker>;
  };
};

const MEMORY_LIMIT_MB = Number(Deno.env.get("CORTEX_WORKER_MEMORY_MB") ?? 256);
const WORKER_TIMEOUT_MS = Number(Deno.env.get("CORTEX_WORKER_TIMEOUT_MS") ?? 400_000);

Deno.serve(async (req) => {
  const name = resolveFunctionName(new URL(req.url).pathname);
  if (!name) return Response.json({ error: "function not found" }, { status: 404 });

  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath: new URL(`../${name}`, import.meta.url).pathname,
      memoryLimitMb: MEMORY_LIMIT_MB,
      workerTimeoutMs: WORKER_TIMEOUT_MS,
      noModuleCache: false,
      envVars: Object.entries(Deno.env.toObject()),
      forceCreate: false,
    });
    return await worker.fetch(req);
  } catch (error) {
    console.error(`worker for ${name} failed:`, error instanceof Error ? error.message : error);
    return Response.json({ error: "function failed to start" }, { status: 500 });
  }
});
