// SPDX-License-Identifier: Apache-2.0
"use client";

import type { ReactNode } from "react";

/** Minimal dependency-free Markdown renderer tuned for the agent's answers. */
function inline(text: string, keyBase: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*)|(`[^`]+`)|(__[^_]+__)|(\*[^*]+\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(<span key={`${keyBase}-t${i++}`}>{text.slice(last, match.index)}</span>);
    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(<code key={`${keyBase}-c${i++}`}>{token.slice(1, -1)}</code>);
    } else {
      nodes.push(
        <strong key={`${keyBase}-b${i++}`}>{token.replace(/^\*\*|^\*|^__|__$/g, "").replace(/\*\*$/g, "")}</strong>,
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(<span key={`${keyBase}-t${i++}`}>{text.slice(last)}</span>);
  return nodes;
}

export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const lines = (text ?? "").split("\n");
  const blocks: ReactNode[] = [];
  let list: Array<{ ordered: boolean; text: string }> | null = null;
  let listKey = 0;

  const flush = () => {
    if (!list?.length) {
      list = null;
      return;
    }
    const ordered = list[0].ordered;
    const items = list.map((l) => l.text);
    const key = `l${listKey++}`;
    blocks.push(
      ordered ? (
        <ol key={key}>{items.map((t, i) => <li key={`${key}-${i}`}>{inline(t, `${key}-${i}`)}</li>)}</ol>
      ) : (
        <ul key={key}>{items.map((t, i) => <li key={`${key}-${i}`}>{inline(t, `${key}-${i}`)}</li>)}</ul>
      ),
    );
    list = null;
  };

  lines.forEach((raw, idx) => {
    const line = raw.trimEnd();
    const key = `b${idx}`;
    if (!line.trim()) {
      flush();
      return;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      const content = inline(heading[2], key);
      blocks.push(
        level === 1 ? <h1 key={key}>{content}</h1> : level === 2 ? <h2 key={key}>{content}</h2> : <h3 key={key}>{content}</h3>,
      );
      return;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bullet) {
      list = list ?? [];
      list.push({ ordered: false, text: bullet[1] });
      return;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      list = list ?? [];
      list.push({ ordered: true, text: numbered[1] });
      return;
    }
    flush();
    if (/^\s*(---|===|\*\*\*)\s*$/.test(line)) {
      blocks.push(<hr key={key} className="my-3 border-[#1e2836]" />);
      return;
    }
    blocks.push(<p key={key}>{inline(line, key)}</p>);
  });
  flush();

  return <div className={`prose-nexus text-[13px] ${className}`}>{blocks}</div>;
}
