import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout } from "node:timers/promises";
import express, { type ErrorRequestHandler } from "express";
import {
  chatProgressHeader,
  chatRequestSchema,
  chatStreamContentType,
  type ChatMessage,
  type ReportProgress,
} from "../shared/chat.ts";
import type { TaskStore } from "./task-store.ts";
import { taskRouter } from "./tasks.ts";

interface AppDependencies {
  reply(messages: ChatMessage[], reportProgress?: ReportProgress): Promise<string>;
  tasks: TaskStore;
}

async function* chatFrames(reply: string) {
  const characters = Array.from(reply);
  // 短句逐段显示，长清单合并为更大的片段。
  const chunkSize = Math.max(2, Math.ceil(characters.length / 60));
  for (let start = 0; start < characters.length; start += chunkSize) {
    const text = characters.slice(start, start + chunkSize).join("");
    yield JSON.stringify({ type: "text", text }) + "\n";
    if (start + chunkSize < characters.length) await setTimeout(24);
  }
  yield JSON.stringify({ type: "done" }) + "\n";
}

export function createApp({ reply, tasks }: AppDependencies) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.post("/api/chat", async (req, res) => {
    const input = chatRequestSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: "请提供对话记录，并以用户消息结尾。" });
    }
    res.vary("Accept");
    if (req.accepts(["application/json", chatStreamContentType]) !== chatStreamContentType) {
      const answer = await reply(input.data.messages);
      if (res.destroyed) return;
      return res.json({ reply: answer });
    }

    res.vary(chatProgressHeader);

    res.set({
      "Content-Type": chatStreamContentType + "; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    const reportProgress: ReportProgress | undefined =
      req.get(chatProgressHeader) === "1"
        ? (progress) => {
            if (!res.destroyed) res.write(JSON.stringify({ type: "progress", ...progress }) + "\n");
          }
        : undefined;
    let answer: string;
    try {
      answer = await reply(input.data.messages, reportProgress);
    } catch (error) {
      if (!res.headersSent) {
        res.removeHeader("Content-Type");
        throw error;
      }
      console.error(error);
      if (!res.destroyed) {
        res.end(JSON.stringify({ type: "error", text: serviceError }) + "\n");
      }
      return;
    }
    if (res.destroyed) return;

    reportProgress?.({ text: "正在输出结果" });
    try {
      await pipeline(chatFrames(answer), res);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
    }
  });

  app.use("/api/tasks", taskRouter(tasks));
  app.use("/api", (_req, res) => res.status(404).json({ error: "接口不存在。" }));
  app.use(handleApiError);

  app.use(express.static(resolve("public")));
  app.get("/assets/chat.js", (_req, res) => res.sendFile(resolve("dist/chat.js")));
  return app;
}

const serviceError = "服务暂时无法处理请求，请稍后重试。";

const handleApiError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ error: "请求需要使用有效的 JSON。" });
  }
  if (error.type === "entity.too.large") {
    return res.status(413).json({ error: "对话太长，请刷新后开始新的对话。" });
  }
  console.error(error);
  res.status(500).json({ error: serviceError });
};
