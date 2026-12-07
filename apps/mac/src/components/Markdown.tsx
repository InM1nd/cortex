import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openExternal, safeMarkdownUrl } from "../lib/links.ts";

/**
 * `[[slug]]` becomes an inline code chip. Raw HTML is never rendered (`skipHtml`, no rehype-raw),
 * only http(s) links survive, and they open in the browser instead of navigating the webview.
 * Remote images load only on click, so opening a note never pings a tracking pixel.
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
          img: ({ src, alt }) => (typeof src === "string" && src ? <RemoteImage src={src} alt={alt ?? ""} /> : null),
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

function RemoteImage({ src, alt }: { src: string; alt: string }) {
  const [shown, setShown] = useState(false);
  if (shown) return <img src={src} alt={alt} referrerPolicy="no-referrer" />;
  let host = src;
  try {
    host = new URL(src).host;
  } catch {
    // Not absolute: show as-is.
  }
  return (
    <button type="button" className="md-image-load" title={src} onClick={() => setShown(true)}>
      Load image{alt ? ` “${alt}”` : ""} from {host}
    </button>
  );
}
