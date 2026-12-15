import {
  type DraftMonthlyUpdateRequest,
  draftMonthlyUpdateResponseSchema,
  monthlyFactsResponseSchema,
  okResponseSchema,
  queryKeys,
  reviewSummaryResponseSchema,
  type UpdateAudience,
  updateDetailSchema,
  updateFileName,
  updatesResponseSchema,
} from "@tishu/shared";
import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api";

// Step 4.08: drafted updates. The AI only ever hands a draft back; saving, sending and publishing stay with the owner.

export const updatesQuery = queryOptions({
  queryKey: queryKeys.updates,
  queryFn: () => api.get(updatesResponseSchema, "/api/updates"),
});

export const updateQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.update(id),
    queryFn: () => api.get(updateDetailSchema, `/api/updates/${encodeURIComponent(id)}`),
  });

export const fetchMonthFacts = (month: string) =>
  api.get(monthlyFactsResponseSchema, `/api/updates/facts?month=${encodeURIComponent(month)}`);

export const fetchMonthlyDraft = (body: DraftMonthlyUpdateRequest) =>
  api.post(draftMonthlyUpdateResponseSchema, "/api/ai/monthly-update", body);

export const fetchReviewSummary = (reviewId: string) =>
  api.post(reviewSummaryResponseSchema, "/api/ai/review-summary", { reviewId });

export const createUpdate = (body: { month: string; audience: UpdateAudience; bodyMd: string }) =>
  api.post(updateDetailSchema, "/api/updates", body);

export const saveUpdate = (id: string, bodyMd: string) =>
  api.put(updateDetailSchema, `/api/updates/${encodeURIComponent(id)}`, { bodyMd });

export const deleteUpdate = (id: string) =>
  api.delete(okResponseSchema, `/api/updates/${encodeURIComponent(id)}`);

/** Saves the markdown as a file through the browser. Nothing leaves the device. */
export function downloadMarkdown(month: string, audience: UpdateAudience, markdown: string) {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = updateFileName(month, audience);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
