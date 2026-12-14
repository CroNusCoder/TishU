import { type Attachment, fileBadge, formatFileSize } from "@tishu/shared";
import { type ReactNode, useState } from "react";
import { openFile } from "@/lib/files";
import { cn } from "@/lib/utils";

function fileBadgeTone(type: string) {
  if (type === "application/pdf") return "bg-danger-soft text-danger";
  return type.startsWith("image/") ? "bg-accent text-link" : "bg-muted text-secondary-foreground";
}

/**
 * A file's badge and name. Pressing it asks TishU for a short-lived link and opens the file from the files hostname
 * (step 2.06): images in a new tab, everything else as a download.
 */
export function FileLink({ file, detail }: { file: Attachment; detail?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <button
        type="button"
        data-testid="file-open"
        onClick={() => {
          setFailed(false);
          openFile(file).catch(() => setFailed(true));
        }}
        className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 bg-transparent p-0 text-left text-foreground"
      >
        <span
          aria-hidden="true"
          className={cn(
            "flex size-[34px] flex-none items-center justify-center rounded-sm text-[10px] font-bold",
            fileBadgeTone(file.type),
          )}
        >
          {fileBadge(file.filename)}
        </span>
        <span className="flex min-w-0 flex-col justify-center">
          <span className="truncate text-base font-medium">{file.filename}</span>
          <span className="text-xs text-muted-foreground">
            {formatFileSize(file.size)}
            {detail && <> · {detail}</>}
          </span>
        </span>
      </button>
      {failed && (
        <span role="alert" className="text-sm text-danger">
          Couldn&apos;t open that file. Try again.
        </span>
      )}
    </div>
  );
}
