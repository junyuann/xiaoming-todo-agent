import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { monthDaySchema, requestDates } from "../shared/task-date.ts";

const storedSubtask = z.looseObject({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
});
const storedTask = storedSubtask.extend({
  subtasks: z.array(storedSubtask).optional(),
  time: monthDaySchema.optional(),
});
const taskList = z.array(storedTask);
const completionRecord = z.object({
  id: z.string(),
  title: z.string(),
  parentTitle: z.string().optional(),
  time: monthDaySchema.optional(),
  completedOn: z.iso.date().optional(),
});
const storedState = z.object({ tasks: taskList, completionHistory: z.array(completionRecord) });
type StoredState = z.infer<typeof storedState>;
export type Task = z.infer<typeof storedTask>;
type TaskChanges = Partial<Pick<Task, "title" | "done" | "time" | "subtasks">>;

export interface TaskStore {
  list(): Task[];
  completionHistory(): StoredState["completionHistory"];
  replaceAll(tasks: Task[]): void;
  create(title: string, id?: string, time?: string): Task;
  update(id: string, changes: TaskChanges): Task | undefined;
  remove(id: string): boolean;
}

function completedTasks(tasks: Task[]) {
  return tasks.flatMap(({ id, title, time, done, subtasks }) => [
    ...(done ? [{ id, title, time }] : []),
    ...(subtasks ?? [])
      .filter((subtask) => subtask.done)
      .map((subtask) => ({ id: subtask.id, title: subtask.title, parentTitle: title, time })),
  ]);
}

export function createJsonTaskStore(filename: string): TaskStore {
  function load(): StoredState {
    if (!existsSync(filename)) return { tasks: [], completionHistory: [] };
    const raw: unknown = JSON.parse(readFileSync(filename, "utf8"));
    if (!Array.isArray(raw)) return storedState.parse(raw);

    // 旧清单只有完成状态，保留已有完成项的记录。
    const tasks = taskList.parse(raw);
    return { tasks, completionHistory: completedTasks(tasks) };
  }

  // 清单和完成记录在同一次文件替换中写入。
  function save(previous: StoredState, tasks: Task[]) {
    const previouslyDone = new Set(completedTasks(previous.tasks).map(({ id }) => id));
    const completedOn = requestDates(new Date()).date;
    const newlyCompleted = completedTasks(tasks)
      .filter(({ id }) => !previouslyDone.has(id))
      .map((task) => ({ ...task, completedOn }));
    const next = { tasks, completionHistory: previous.completionHistory.concat(newlyCompleted) };
    mkdirSync(dirname(filename), { recursive: true });
    const temporary = filename + ".tmp";
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n");
    renameSync(temporary, filename);
  }

  return {
    list: () => load().tasks,
    completionHistory: () => load().completionHistory,
    replaceAll: (tasks) => save(load(), tasks),

    create(title, id = randomUUID(), time = requestDates(new Date()).today) {
      const state = load();
      // 调用者复用已有任务的 ID 时，返回原记录。
      const existing = state.tasks.find((task) => task.id === id);
      if (existing) return existing;
      const task = { id, title, done: false, time };
      save(state, [...state.tasks, task]);
      return task;
    },

    update(id, changes) {
      const state = load();
      const task = state.tasks.find((item) => item.id === id);
      if (!task) return undefined;

      const updated = { ...task, ...changes };
      save(
        state,
        state.tasks.map((item) => (item === task ? updated : item)),
      );
      return updated;
    },

    remove(id) {
      const state = load();
      const remaining = state.tasks.filter((task) => task.id !== id);
      if (remaining.length === state.tasks.length) return false;

      save(state, remaining);
      return true;
    },
  };
}
