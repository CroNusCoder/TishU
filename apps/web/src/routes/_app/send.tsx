import { createFileRoute, useLocation } from "@tanstack/react-router";
import { QuickSend } from "@/components/QuickSend";
import { cleanCode } from "@/lib/quicksend";

function SendRoute() {
  const hash = useLocation({ select: (location) => location.hash });
  // Read once: the panel clears the hash after opening, which must not reset the screen.
  const code = cleanCode(hash);
  return <QuickSend key="send" initialCode={code.length === 6 ? code : ""} />;
}

export const Route = createFileRoute("/_app/send")({ component: SendRoute });
