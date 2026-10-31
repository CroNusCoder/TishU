import { createFileRoute, redirect } from "@tanstack/react-router";
import { Screen } from "@/components/Screen";

export const Route = createFileRoute("/_app/")({
  beforeLoad: ({ location }) => {
    // Quick Send links are `/#CODE`, the same as the live site.
    if (/^[A-Za-z0-9]{6}$/.test(location.hash)) {
      throw redirect({ to: "/send", hash: location.hash.toUpperCase(), replace: true });
    }
  },
  component: () => <Screen title="Due soon" />,
});
