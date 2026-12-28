import { createInterface } from "node:readline/promises";

export async function prompt(question: string, hidden = false): Promise<string> {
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
      for (const [i, char] of [...chunk].entries()) {
        if (char === "\r" || char === "\n") {
          done();
          // A multi-line paste would otherwise be cut here, with the rest going to the shell.
          if ([...chunk].slice(i + 1).join("").trim()) reject(new Error("only one line can be typed here; use --file or stdin"));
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
