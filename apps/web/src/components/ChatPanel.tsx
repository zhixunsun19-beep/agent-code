"use client";

import { useEffect, useRef, useState } from "react";

// 组件之间用相对路径：vitest 没有配 `@/` 别名解析，用别名测试会直接解析失败
import { clearSessionId, getOrCreateSessionId } from "../lib/session";

/** 和后端的 MODEL_UNAVAILABLE_REPLY 保持一致（前端不跨包引后端代码） */
const MODEL_UNAVAILABLE_REPLY = "助手暂时开小差了，请稍后再试";
const CODE_DISABLED_REPLY = "这个二维码已停用，请联系服务员";

type ChatBubble = {
  key: number;
  role: "user" | "assistant";
  content: string;
};

export function ChatPanel({ codeId, greeting }: { codeId: string; greeting: string }) {
  const [draft, setDraft] = useState("");
  const [bubbles, setBubbles] = useState<ChatBubble[]>([]);
  const [sending, setSending] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const nextKey = useRef(0);

  function addBubble(role: "user" | "assistant", content: string) {
    nextKey.current += 1;
    const key = nextKey.current;

    setBubbles((previous) => [...previous, { key, role, content }]);
  }

  // 新消息出现时滚到底部。**不用 scrollIntoView** —— 测试用的 jsdom 没实现它。
  useEffect(() => {
    const area = scrollAreaRef.current;

    if (area) {
      area.scrollTop = area.scrollHeight;
    }
  }, [bubbles, sending]);

  function postMessage(sessionId: string, content: string) {
    return fetch(`/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    });
  }

  async function send(content: string) {
    // 1. 立刻把自己的话显示出来、清空输入框、进入"正在输入"
    addBubble("user", content);
    setDraft("");
    setSending(true);

    try {
      let sessionId = await getOrCreateSessionId(codeId);

      if (!sessionId) {
        addBubble("assistant", MODEL_UNAVAILABLE_REPLY);
        return;
      }

      let response = await postMessage(sessionId, content);

      // 本地记的会话在库里没了（比如数据库重置过）→ 清掉重来，**只重试一次**
      if (response.status === 404) {
        clearSessionId(codeId);

        const retried = await getOrCreateSessionId(codeId);

        if (retried) {
          sessionId = retried;
          response = await postMessage(sessionId, content);
        }
      }

      if (response.status === 410) {
        addBubble("assistant", CODE_DISABLED_REPLY);
        return;
      }

      if (!response.ok) {
        addBubble("assistant", MODEL_UNAVAILABLE_REPLY);
        return;
      }

      const payload = (await response.json()) as { reply?: string };

      addBubble("assistant", payload.reply ?? MODEL_UNAVAILABLE_REPLY);
    } catch {
      // 网络错误、解析失败…… 一律给友好提示，绝不抛出去
      addBubble("assistant", MODEL_UNAVAILABLE_REPLY);
    } finally {
      setSending(false);
    }
  }

  const trimmed = draft.trim();
  const canSend = trimmed.length > 0 && !sending;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollAreaRef} className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
        {/* 欢迎语只显示，不发给后端 */}
        <div className="max-w-[85%] rounded-2xl rounded-tl-sm bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm">
          {greeting}
        </div>

        {bubbles.map((bubble) =>
          bubble.role === "user" ? (
            <div
              key={bubble.key}
              className="ml-auto max-w-[85%] rounded-2xl rounded-tr-sm bg-neutral-900 px-3 py-2 text-sm text-white"
            >
              {bubble.content}
            </div>
          ) : (
            <div
              key={bubble.key}
              className="max-w-[85%] rounded-2xl rounded-tl-sm bg-white px-3 py-2 text-sm text-neutral-800 shadow-sm"
            >
              {bubble.content}
            </div>
          ),
        )}

        {sending ? (
          <p role="status" className="text-sm text-neutral-400">
            正在输入…
          </p>
        ) : null}
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();

          if (!canSend) {
            return;
          }

          void send(trimmed);
        }}
        className="flex items-center gap-2 bg-white px-4 py-3"
      >
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={500}
          placeholder="问问助手，比如：你们几点关门"
          aria-label="聊天输入"
          className="min-w-0 flex-1 rounded-xl border border-neutral-300 px-3 py-2 text-sm text-neutral-900"
        />
        <button
          type="submit"
          disabled={!canSend}
          className="shrink-0 rounded-xl bg-neutral-900 px-4 py-2 text-sm text-white disabled:bg-neutral-300"
        >
          发送
        </button>
      </form>
    </div>
  );
}
