import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openExternal, safeMarkdownUrl } from "../lib/links.ts";

/**
 * `[[slug]]` becomes an inline code chip. Raw HTML is never rendered (`skipHtml`, no rehype-raw),
 * only http(s) links survive, and they open in the browser instead of navigating the webview.
 */
export function Markdown({ text }: { text: string }) {
  const source = text.replace(/\[\[([^[\]\n|]+)(?:\|([^[\]\n]*))?\]\]/g, (_m, slug: string, label?: string) => `\`⟦${label || slug}⟧\``);
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={safeMarkdownUrl}
        components={{
          a: ({ href, children }) =>
            href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                onClick={(event) => {
                  event.preventDefault();
                  void openExternal(href).catch((error: unknown) => console.warn(error));
                }}
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
