import { DIGEST_LABELS, type DigestKind } from "@tishu/shared";

/**
 * Step 5.02: every email TishU sends. Each is short and plain, with a text version, and says nothing a stranger who
 * sees it over someone's shoulder shouldn't: no task text in invites, no numbers in review emails.
 */

/** A paragraph of plain words, or a link on its own line. */
export type Block = string | { link: string; label: string };

export interface Message {
  subject: string;
  blocks: Block[];
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** One line: subjects are headers, and a line break in one could start another header. */
export const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, " ").trim();

export function renderText(blocks: Block[]) {
  return blocks
    .map((block) => (typeof block === "string" ? block : `${block.label}: ${block.link}`))
    .join("\n\n");
}

export function renderHtml(blocks: Block[]) {
  const body = blocks
    .map((block) =>
      typeof block === "string"
        ? `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`
        : `<p><a href="${escapeHtml(block.link)}">${escapeHtml(block.label)}</a></p>`,
    )
    .join("");
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;max-width:560px">${body}</body></html>`;
}

/** The invite: which team, where to go and which address to sign in with. */
export function inviteEmail(input: {
  teamName: string;
  appOrigin: string;
  email: string;
}): Message {
  const team = oneLine(input.teamName);
  return {
    subject: `You're invited to ${team} on TishU`,
    blocks: [
      `You've been added to the ${team} team on TishU.`,
      `Sign in as ${input.email}. Another address won't find the team.`,
      { link: `${input.appOrigin}/signin`, label: "Open TishU" },
      "If you weren't expecting this, you can ignore this email.",
    ],
  };
}

/** Step 5.12: an applicant was sent a trial task. They sign in with the address they applied with. */
export function trialInviteEmail(input: {
  teamName: string;
  openingTitle: string;
  appOrigin: string;
  email: string;
}): Message {
  const team = oneLine(input.teamName);
  return {
    // Gate E: the subject never carries the team's name. Anyone can name a team and type someone's address into an
    // application, so a subject with their words in it would let them use TishU to send that text.
    subject: "A trial task for your application",
    blocks: [
      `Thanks for applying for ${oneLine(input.openingTitle)} at ${team}. They'd like you to try a short task.`,
      `Sign in as ${input.email} to see it. You won't join the team by doing it, and you'll see nothing else of theirs.`,
      { link: `${input.appOrigin}/signin?returnTo=%2Ftrial`, label: "See the task" },
      "If you didn't apply, you can ignore this email.",
    ],
  };
}

/** Step 5.12: the reviewer answered an applicant's hand-in. The words stay in TishU, behind sign-in. */
export function trialFeedbackEmail(input: {
  teamName: string;
  appOrigin: string;
  email: string;
}): Message {
  return {
    subject: "Your trial task has been reviewed",
    blocks: [
      `${oneLine(input.teamName)} has looked at what you handed in.`,
      `Sign in as ${input.email} to read what they said.`,
      { link: `${input.appOrigin}/signin?returnTo=%2Ftrial`, label: "Read it" },
    ],
  };
}

/** Step 5.12: "Decline". Short and kind, with no reason given. */
export function applicantDeclinedEmail(input: { teamName: string; openingTitle: string }): Message {
  const team = oneLine(input.teamName);
  return {
    subject: "An update on your application",
    blocks: [
      `Thank you for applying for ${oneLine(input.openingTitle)} at ${team}, and for the time you put in.`,
      "They've decided not to go ahead this time. They wish you well with what comes next.",
      "Your application will be deleted from TishU soon.",
    ],
  };
}

/** Step 5.07: a waitlist signup was approved, so this address can now create a team. */
export function waitlistApprovedEmail(input: { appOrigin: string; email: string }): Message {
  return {
    subject: "You can set up your team on TishU",
    blocks: [
      "Thanks for waiting. You can now create your team on TishU.",
      `Sign in as ${input.email} to start. Another address won't be let in yet.`,
      { link: `${input.appOrigin}/signin`, label: "Open TishU" },
      "If you didn't ask to join TishU, you can ignore this email.",
    ],
  };
}

/** The daily summary: the same few lines as the notification, with a link to Home. */
export function summaryEmail(input: {
  teamName: string;
  appOrigin: string;
  title: string;
  body: string;
}): Message {
  return {
    subject: `${oneLine(input.title)} ${oneLine(input.body)}`.slice(0, 140),
    blocks: [
      `${input.title} ${input.body}`,
      { link: `${input.appOrigin}/`, label: `Open ${oneLine(input.teamName)} on TishU` },
    ],
  };
}

/** The weekly review: only that it's ready, and for whom. The facts stay behind the sign-in. */
export function reviewEmail(input: {
  teamName: string;
  appOrigin: string;
  reviewId: string;
  draft: boolean;
}): Message {
  const team = oneLine(input.teamName);
  return {
    subject: input.draft
      ? `${team}: last week's review is ready to check`
      : `${team}: last week's review is out`,
    blocks: [
      input.draft
        ? "Last week's review has been put together. Add your notes and publish it when it reads right."
        : "Last week's review has been published.",
      { link: `${input.appOrigin}/review/${input.reviewId}`, label: "Read the review" },
    ],
  };
}

/** The lines every digest ends with: why it came, and the one-click way to stop it. */
export function unsubscribeBlocks(kind: DigestKind, link: string): Block[] {
  return [
    `You get ${DIGEST_LABELS[kind]} by email because you turned it on in TishU.`,
    { link, label: "Stop these emails" },
  ];
}

/**
 * Step 5.03: the six-digit sign-in code. The code is the whole point, so it goes in the subject's place on the first
 * line too: phones show that in the notification. It says where it came from and what to do if it wasn't them.
 */
export function signInCodeMessage(code: string, minutes: number): Message {
  return {
    subject: "Your TishU sign-in code",
    blocks: [
      `Your TishU sign-in code is ${code}`,
      `Type it on the sign-in screen within ${minutes} minutes. It works once.`,
      "If you didn't ask to sign in, you can ignore this email. Nobody can sign in without the code, and TishU will never ask you to read it out or send it to anyone.",
    ],
  };
}
