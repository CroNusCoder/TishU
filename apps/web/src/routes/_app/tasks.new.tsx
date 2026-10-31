import { createFileRoute } from "@tanstack/react-router";
import { TaskForm } from "@/components/TaskForm";

export const Route = createFileRoute("/_app/tasks/new")({ component: () => <TaskForm /> });
