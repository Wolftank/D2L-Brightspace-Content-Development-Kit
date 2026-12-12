import type { ReactNode } from 'react';
import Markdown from 'react-markdown';

/** A reply's own headings as bold lines, so they stay out of the page's heading outline. */
function Heading({ children }: { children?: ReactNode }) {
  return <p className="reply-heading">{children}</p>;
}

/**
 * An agent reply's markdown as formatted text. HTML in the reply shows as text.
 * A link shows as its words followed by its address, and an image as its
 * description, since the chat opens no page and loads nothing from the web.
 */
export function ReplyText({ text }: { text: string }) {
  return <div className="reply-text">
    <Markdown components={{
      h1: Heading, h2: Heading, h3: Heading, h4: Heading, h5: Heading, h6: Heading,
      a: ({ href, children }) => <>{children}{href && children !== href ? ` (${href})` : ''}</>,
      img: ({ alt }) => <>{alt}</>,
    }}>{text}</Markdown>
  </div>;
}
