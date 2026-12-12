// Workers treat every named export of the entry module as an entrypoint, so the logic lives in handler.ts.
import { createHandler } from "./handler.ts";

export default { fetch: createHandler() };
