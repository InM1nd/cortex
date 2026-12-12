// deno test workers/transcribe-proxy (Deno runs the Worker code as-is).
import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { createHandler, MAX_AUDIO_BYTES } from "./handler.ts";

const env = { GEMINI_API_KEY: "gemini-key", PROXY_TOKEN: "proxy-token" };

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request("https://proxy.example/", {
    method: "POST",
    headers: { Authorization: "Bearer proxy-token", "Content-Type": "audio/mp4", ...headers },
    body,
  });
}

type Sent = { url: string; init: RequestInit };
const transcribed = (text: string) => Response.json({ steps: [{ content: [{ type: "text", text }] }] });
const flashed = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });

/** Answers the transcribe model and flash with the given responses, recording what was sent. */
function fakeGemini(
  sent: Sent[],
  transcribe: () => Response,
  flash: () => Response = () => flashed("flash"),
) {
  const impl: typeof fetch = (url, init) => {
    sent.push({ url: String(url), init: init! });
    return Promise.resolve(String(url).endsWith("/interactions") ? transcribe() : flash());
  };
  return impl;
}

Deno.test("proxy: rejects bad tokens, methods, types and sizes without calling Gemini", async () => {
  const sent: Sent[] = [];
  const handler = createHandler(fakeGemini(sent, () => transcribed("x")));
  assertEquals((await handler(post("x", { Authorization: "Bearer wrong" }), env)).status, 401);
  assertEquals((await handler(post("x", { Authorization: "" }), env)).status, 401);
  assertEquals((await handler(post("x"), { ...env, PROXY_TOKEN: "" })).status, 401);
  assertEquals((await handler(new Request("https://proxy.example/"), env)).status, 405);
  assertEquals((await handler(post("x", { "Content-Type": "application/json" }), env)).status, 400);
  assertEquals((await handler(post(new Uint8Array()), env)).status, 400);
  assertEquals((await handler(post(new Uint8Array(MAX_AUDIO_BYTES + 1)), env)).status, 413);
  assertEquals(sent.length, 0);
  const preflight = await handler(new Request("https://proxy.example/", { method: "OPTIONS" }), env);
  assertEquals(preflight.status, 204);
  assert(preflight.headers.get("access-control-allow-headers")?.includes("x-cortex-vocabulary"));
});

Deno.test("proxy: transcribes in smart mode with the app's vocabulary", async () => {
  const sent: Sent[] = [];
  const handler = createHandler(fakeGemini(sent, () => transcribed(" Привет, Cortex ")));
  const vocabulary = encodeURIComponent(JSON.stringify(["Кортекс", "Tandem", 42]));
  const response = await handler(post(new Uint8Array([1, 2, 3]), { "x-cortex-vocabulary": vocabulary }), env);
  assertEquals(await response.json(), { text: "Привет, Cortex" });
  assertEquals(sent.length, 1);
  assertEquals((sent[0]!.init.headers as Record<string, string>)["x-goog-api-key"], "gemini-key");
  const body = JSON.parse(sent[0]!.init.body as string);
  assertEquals(body.model, "models/gemini-3.5-transcribe");
  assertEquals(body.input, [{ type: "audio", data: "AQID", mime_type: "audio/mp4" }]);
  assertEquals(body.generation_config.transcription_config, {
    mode: "smart",
    custom_vocabulary: ["Кортекс", "Tandem"],
  });
});

Deno.test("proxy: falls back to flash without thinking when the transcribe model is overloaded", async () => {
  const sent: Sent[] = [];
  const handler = createHandler(
    fakeGemini(sent, () => new Response("high demand", { status: 503 }), () => flashed(" from flash ")),
  );
  assertEquals(await (await handler(post(new Uint8Array([1])), env)).json(), { text: "from flash" });
  assert(sent[1]!.url.endsWith("gemini-3.5-flash:generateContent"));
  const body = JSON.parse(sent[1]!.init.body as string);
  assertEquals(body.generationConfig.thinkingConfig, { thinkingLevel: "MINIMAL" });
  assert(body.contents[0].parts[1].text.includes("filler"));
});

Deno.test("proxy: Gemini errors become 502, rate limits say so", async () => {
  const limited = createHandler(fakeGemini([], () => new Response("quota", { status: 429 })));
  const response = await limited(post(new Uint8Array([1])), env);
  assertEquals(response.status, 502);
  assertEquals((await response.json()).error, "rate limited, try again in a minute");
  const down = createHandler(
    fakeGemini([], () => new Response("boom", { status: 500 }), () => new Response("boom", { status: 500 })),
  );
  assertEquals((await (await down(post(new Uint8Array([1])), env)).json()).error, "transcription failed");
});
