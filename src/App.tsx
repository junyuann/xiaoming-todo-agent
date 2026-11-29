import { useRef, useState, type KeyboardEvent } from "react";
import type { ChatMessage } from "../shared/chat.ts";
import { requestReply } from "./chat-client.ts";
import { ChatHistory, type ChatEntry } from "./ChatHistory.tsx";

function isSendShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  // 中文输入法会用 Enter 确认选词，部分浏览器此时只报告键码 229。
  const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
  return event.key === "Enter" && !event.shiftKey && !composing;
}

export default function App() {
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [streamingReply, setStreamingReply] = useState("");
  const [pendingProgress, setPendingProgress] = useState<string[]>([]);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);

  async function send(text: string, preserveDraft = false) {
    const content = text.trim();
    if (!content || pending) return;
    const outgoing: ChatEntry[] = [...messages, { role: "user", content }];
    setMessages(outgoing);
    if (!preserveDraft) setDraft("");
    setPending(true);
    setError("");
    let mayHaveRun = false;
    const progress: string[] = [];
    const history: ChatMessage[] = outgoing.map(({ role, content }) => ({ role, content }));
    try {
      const answer = await requestReply(
        history,
        (content) => {
          mayHaveRun = true;
          setStreamingReply(content);
        },
        (item) => {
          if (item.mayWrite) mayHaveRun = true;
          progress.push(item.text);
          setPendingProgress([...progress]);
        },
      );
      setMessages([...outgoing, { ...answer, progress }]);
    } catch (cause) {
      if (mayHaveRun) {
        setError("回复途中断开，可以查看清单确认操作结果。");
      } else {
        setMessages(messages);
        if (!preserveDraft) setDraft(text);
        setError(cause instanceof Error ? `发送失败：${cause.message}` : "发送失败，请重试。");
      }
    } finally {
      setStreamingReply("");
      setPendingProgress([]);
      setPending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  const visibleMessages: ChatEntry[] = pending
    ? [...messages, { role: "assistant", content: streamingReply, progress: pendingProgress }]
    : messages;
  return (
    <div className="app">
      <header>
        <img src="/logo.png" alt="" />
        <strong>TokeNow</strong>
        <span>小明智能体</span>
      </header>
      <main>
        <ChatHistory
          messages={visibleMessages}
          pending={pending}
          onSelectPrompt={(prompt) => void send(prompt, true)}
        />
        <div className="compose">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              aria-label="消息"
              ref={input}
              placeholder="输入消息…"
              rows={2}
              value={draft}
              readOnly={pending}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isSendShortcut(event)) {
                  event.preventDefault();
                  void send(draft);
                }
              }}
            />
            <button className="send" disabled={pending || !draft.trim()} aria-label="发送消息">
              ↑
            </button>
          </form>
          <small>Enter 发送 · Shift + Enter 换行</small>
        </div>
      </main>
    </div>
  );
}
