import { memo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ElementContent } from 'hast';
import { Icon } from './Icons.tsx';
import { safeUrl } from '../links.ts';

// Model text as markdown (from an earlier project). react-markdown builds
// React elements (raw HTML is not rendered); links keep only http, https, mailto and tel addresses (safeUrl), so no
// javascript: link. Images show as links, so a reply cannot make the browser fetch anything by itself. Every link opens
// in a new browsing context, and external ones leave the app (links.ts); a link to an upload opens the file viewer.

const textOf = (nodes: readonly ElementContent[]): string =>
  nodes.map(n => (n.type === 'text' ? n.value : n.type === 'element' ? textOf(n.children) : '')).join('');

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: nothing to do.
    }
  };
  return (
    <button type="button" className="copy-btn" onClick={() => void copy()} aria-label={copied ? 'Copied' : label}>
      <Icon name={copied ? 'check' : 'copy'} size={13} />
      {copied ? 'Copied' : label}
    </button>
  );
}

const components: Components = {
  // A link safeUrl dropped has an empty href: its text only.
  a: ({ node: _node, href, ...props }) => (href
    ? <a {...props} href={href} target="_blank" rel="noopener noreferrer" />
    : <span className="md-dropped-link">{props.children}</span>),
  img: ({ src, alt }) => (typeof src === 'string' && src
    ? <a href={src} target="_blank" rel="noopener noreferrer">{alt || src}</a>
    : <>{alt}</>),
  table: ({ node: _node, ...props }) => <div className="md-table"><table {...props} /></div>,
  pre: ({ node, children }) => {
    const code = node?.children.find(c => c.type === 'element' && c.tagName === 'code');
    const text = code && code.type === 'element' ? textOf(code.children) : textOf(node?.children ?? []);
    return (
      <div className="md-code">
        <div className="md-code-head"><CopyButton text={text.replace(/\n$/, '')} /></div>
        <pre>{children}</pre>
      </div>
    );
  },
};

const plugins = [remarkGfm];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={plugins} components={components} urlTransform={safeUrl}>{text}</ReactMarkdown>
    </div>
  );
});
