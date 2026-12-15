import type { OperatorAction } from "@tishu/shared";
import { ulid } from "ulid";
import type { Db } from "../db/client";
import { operatorAudit } from "../db/schema";

export type OperatorAuditLine = {
  operatorEmail: string;
  action: OperatorAction;
  teamId?: string | null;
  target?: string | null;
  detail?: Record<string, unknown> | null;
};

/** The row to write, so an action and its audit line go in one batch: neither happens without the other. */
export function operatorAuditRow(line: OperatorAuditLine, now: number) {
  return {
    id: ulid(now),
    operatorEmail: line.operatorEmail,
    action: line.action,
    subjectTeamId: line.teamId ?? null,
    target: line.target ?? null,
    detail: line.detail ?? null,
    at: now,
  };
}

export async function writeOperatorAudit(db: Db, line: OperatorAuditLine, now: number) {
  await db.insert(operatorAudit).values(operatorAuditRow(line, now));
}
