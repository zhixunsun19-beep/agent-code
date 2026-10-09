/**
 * 轻量安全 Markdown：加粗、列表、换行、方案页链接。
 */

import type { ReactNode } from "react";

function isSafePlanHref(href: string): boolean {
  if (href.startsWith("/plan/")) return true;
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return /\/plan\/[0-9a-f-]{8,}$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function toInternalHref(href: string): string {
  if (href.startsWith("/plan/")) return href;
  try {
    const url = new URL(href);
    return url.pathname + url.search;
  } catch {
    return href;
  }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  const pushBold = (chunk: string, prefix: string) => {
    const boldRe = /\*\*(.+?)\*\*/g;
    let bLast = 0;
    let bMatch: RegExpExecArray | null;
    let j = 0;
    while ((bMatch = boldRe.exec(chunk)) !== null) {
      if (bMatch.index > bLast) {
        parts.push(chunk.slice(bLast, bMatch.index));
      }
      parts.push(<strong key={`${prefix}-b-${j}`}>{bMatch[1]}</strong>);
      bLast = bMatch.index + bMatch[0].length;
      j += 1;
    }
    if (bLast < chunk.length) parts.push(chunk.slice(bLast));
  };

  while ((match = linkRe.exec(text)) !== null) {
    if (match.index > last) {
      pushBold(text.slice(last, match.index), `${keyPrefix}-t-${i}`);
    }
    const label = match[1] ?? "";
    const href = (match[2] ?? "").trim();
    if (isSafePlanHref(href)) {
      parts.push(
        <a
          key={`${keyPrefix}-a-${i}`}
          href={toInternalHref(href)}
          className="text-neutral-900 underline"
        >
          {label}
        </a>,
      );
    } else {
      parts.push(<span key={`${keyPrefix}-x-${i}`}>{label}</span>);
    }
    last = match.index + match[0].length;
    i += 1;
  }
  if (last < text.length) {
    pushBold(text.slice(last), `${keyPrefix}-t-${i}`);
  }
  return parts;
}

export function SimpleMarkdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let key = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`ul-${key++}`} className="my-1 list-disc space-y-0.5 pl-5">
        {listItems.map((item, idx) => (
          <li key={`li-${idx}`}>{renderInline(item, `li-${idx}`)}</li>
        ))}
      </ul>,
    );
    listItems = [];
  };

  for (const line of lines) {
    const bullet = line.match(/^\s*[·\-*\u2022]\s+(.*)$/);
    if (bullet) {
      listItems.push(bullet[1] ?? "");
      continue;
    }
    flushList();
    if (line.trim() === "") {
      blocks.push(<div key={`br-${key++}`} className="h-2" />);
      continue;
    }
    blocks.push(
      <p key={`p-${key++}`} className="whitespace-pre-wrap">
        {renderInline(line, `p-${key}`)}
      </p>,
    );
  }
  flushList();

  return <div className="space-y-0.5 text-sm">{blocks}</div>;
}
