/**
 * Step 5.06: the "What we store" page, in plain words. One note for every table in the schema; a test fails when a
 * table has no note or a note has no table, and when the generated page is out of date. Regenerate it with
 * `pnpm --filter @tishu/worker what-we-store`.
 */

export const STORE_GROUPS = [
  "Your account",
  "Your team's work",
  "Sign-in and security",
  "Running the service",
] as const;
export type StoreGroup = (typeof STORE_GROUPS)[number];

export type StoreNote = { group: StoreGroup; what: string; kept: string };

const WITH_TEAM = "Until the team is deleted, or until it is removed by hand.";
const WITH_ACCOUNT = "Until you delete it, or the team is deleted.";

export const STORE_NOTES: Record<string, StoreNote> = {
  // Your account
  users: {
    group: "Your account",
    what: "Your account: your email, your name and photo from Google, and which team you last opened.",
    kept: "Until you are in no team any more; then it is deleted.",
  },
  members: {
    group: "Your account",
    what: "You in one team: your name and email there, role, end date, notification choices, portfolio switch and handover note, plus running counts kept so pages load fast: where your check-in streak stood, and today's count of your finished and late tasks.",
    kept: "With the team. When an owner removes a former member's data, the name becomes Former member and the rest is cleared.",
  },
  notifications: {
    group: "Your account",
    what: "Notifications in the app for you: what happened and a link to it.",
    kept: WITH_TEAM,
  },
  push_subscriptions: {
    group: "Your account",
    what: "The address your browser or phone gave us for push notifications, tied to one sign-in.",
    kept: "Until you turn push off or sign out on that device.",
  },
  reminders: {
    group: "Your account",
    what: "When to remind you about a task's deadline, and whether it was sent.",
    kept: WITH_TEAM,
  },
  unavailable_days: {
    group: "Your account",
    what: "Days you are away, and the reason if you gave one.",
    kept: WITH_TEAM,
  },
  captures: {
    group: "Your account",
    what: "Things you jotted down to sort later. Only you see them.",
    kept: WITH_ACCOUNT,
  },
  capture_files: {
    group: "Your account",
    what: "Files you attached to a capture: name, size and type. The file itself is in file storage.",
    kept: WITH_ACCOUNT,
  },
  prompt_answers: {
    group: "Your account",
    what: "What you last typed into a prompt's blanks, so it is there next time. Only you see it.",
    kept: WITH_ACCOUNT,
  },
  saved_views: {
    group: "Your account",
    what: "Filters you saved on the task list, and whether you shared them with the team.",
    kept: WITH_ACCOUNT,
  },
  certificates: {
    group: "Your account",
    what: "Internship and work certificates issued to you: dates, role and the summary on the certificate.",
    kept: "With the team, so the public link keeps working, until it is withdrawn or the team is deleted.",
  },

  // Your team's work
  teams: {
    group: "Your team's work",
    what: "The team: its name, timezone, settings, plan and billing status, whether it is suspended, and whether it is being deleted.",
    kept: "Until the team is deleted, plus up to 30 days in which an owner can undo that.",
  },
  projects: {
    group: "Your team's work",
    what: "Projects and branches: name, status, who runs each one.",
    kept: WITH_TEAM,
  },
  project_access: {
    group: "Your team's work",
    what: "Who can see which project.",
    kept: WITH_TEAM,
  },
  tasks: {
    group: "Your team's work",
    what: "Tasks: title, details, who it is for, who reviews it, status, due date and when it was done.",
    kept: WITH_TEAM,
  },
  checklist_items: {
    group: "Your team's work",
    what: "Checklist lines inside tasks.",
    kept: WITH_TEAM,
  },
  comments: {
    group: "Your team's work",
    what: "Comments on tasks and who wrote them.",
    kept: WITH_TEAM,
  },
  mentions: {
    group: "Your team's work",
    what: "Who was mentioned in which comment.",
    kept: WITH_TEAM,
  },
  attachments: {
    group: "Your team's work",
    what: "Files attached to tasks and submissions: name, size, type and who uploaded them. The file itself is in file storage.",
    kept: WITH_TEAM,
  },
  submissions: {
    group: "Your team's work",
    what: "Work handed in for review: the note and links.",
    kept: WITH_TEAM,
  },
  reviews: {
    group: "Your team's work",
    what: "Review decisions and notes on submitted work.",
    kept: WITH_TEAM,
  },
  shipped_reactions: {
    group: "Your team's work",
    what: "Who cheered which piece of shipped work.",
    kept: WITH_TEAM,
  },
  guides: { group: "Your team's work", what: "The team's how-to guides.", kept: WITH_TEAM },
  guide_versions: {
    group: "Your team's work",
    what: "Earlier versions of each guide, and who changed it.",
    kept: WITH_TEAM,
  },
  task_guides: {
    group: "Your team's work",
    what: "Which guide goes with which task.",
    kept: WITH_TEAM,
  },
  prompts: { group: "Your team's work", what: "The team's saved AI prompts.", kept: WITH_TEAM },
  prompt_versions: {
    group: "Your team's work",
    what: "Earlier versions of each prompt, and who wrote them.",
    kept: WITH_TEAM,
  },
  templates: {
    group: "Your team's work",
    what: "Task templates and when repeating ones next run.",
    kept: WITH_TEAM,
  },
  checkins: {
    group: "Your team's work",
    what: "Daily check-ins: what was done, what is next, and whether someone is blocked.",
    kept: WITH_TEAM,
  },
  skills: { group: "Your team's work", what: "Skill names the team uses.", kept: WITH_TEAM },
  task_skills: { group: "Your team's work", what: "Which skills each task used.", kept: WITH_TEAM },
  weekly_reviews: {
    group: "Your team's work",
    what: "Weekly reviews: the week's numbers and the notes added to them.",
    kept: WITH_TEAM,
  },
  goals: {
    group: "Your team's work",
    what: "Goals, why they matter and how far along they are.",
    kept: WITH_TEAM,
  },
  goal_projects: {
    group: "Your team's work",
    what: "Which projects count towards which goal.",
    kept: WITH_TEAM,
  },
  decisions: {
    group: "Your team's work",
    what: "The decision log: what was decided, why, by whom and when.",
    kept: WITH_TEAM,
  },
  share_links: {
    group: "Your team's work",
    what: "Read-only links to a branch for people outside the team: which branch, when each ends, whether it shows names, how often it was opened. The address and passcode are kept only as one-way hashes.",
    kept: "With the team. A revoked or expired link stops working at once and is deleted with the team.",
  },
  gallery_templates: {
    group: "Your team's work",
    what: "Templates your team sent to the public gallery: the public copy made when it was sent, with people, projects, the team, links and contact details taken out, whether an operator approved it, and how often it was used or reported.",
    kept: "With the team. Withdrawing one takes it off the gallery at once; it is deleted with the team.",
  },
  openings: {
    group: "Your team's work",
    what: "Job openings: the title, description and questions shown on the public page, and which template and project the trial task comes from.",
    kept: WITH_TEAM,
  },
  applicants: {
    group: "Your team's work",
    what: "People who applied to an opening: their name, email, answers and where their application stands.",
    kept: "90 days after they applied, then deleted automatically, unless they joined the team. Deleting an application removes it at once.",
  },
  trial_submissions: {
    group: "Your team's work",
    what: "What applicants handed in for their trial task, and the reviewer's answer.",
    kept: "Deleted with the application.",
  },
  map_snapshots: {
    group: "Your team's work",
    what: "Each project's daily counts of open, late and done tasks, for the map's history.",
    kept: WITH_TEAM,
  },
  team_updates: {
    group: "Your team's work",
    what: "Monthly updates written for the team or for outside readers.",
    kept: WITH_TEAM,
  },
  task_questions: {
    group: "Your team's work",
    what: "Questions asked about a task and the AI's answer, with the guide it quoted.",
    kept: WITH_TEAM,
  },
  task_question_guides: {
    group: "Your team's work",
    what: "Which guides were used to answer each question.",
    kept: WITH_TEAM,
  },
  ai_pre_reviews: {
    group: "Your team's work",
    what: "The AI's first look at submitted work, before a person reviews it.",
    kept: WITH_TEAM,
  },
  ai_cache: {
    group: "Your team's work",
    what: "AI answers kept so the same question is not paid for twice.",
    kept: WITH_TEAM,
  },
  data_exports: {
    group: "Your team's work",
    what: "Exports someone asked for: who, which kind, how far along, and when the download link stops working.",
    kept: "The zip is deleted 7 days after it is ready; this record stays with the team.",
  },
  data_export_entries: {
    group: "Your team's work",
    what: "The list of files inside an export's zip, while it is being built.",
    kept: "With its export.",
  },
  data_export_parts: {
    group: "Your team's work",
    what: "The pieces of an export's zip, while it is being uploaded.",
    kept: "With its export.",
  },

  // Sign-in and security
  sign_in_methods: {
    group: "Sign-in and security",
    what: "The ways you sign in: Google, Microsoft or an email code, with that provider's id and your email there.",
    kept: "Until you remove it, or your account is deleted.",
  },
  sessions: {
    group: "Sign-in and security",
    what: "Each device you are signed in on: a fingerprint of its key (never the key), its name and when it was last used.",
    kept: "Until you sign out or it expires.",
  },
  setup_grants: {
    group: "Sign-in and security",
    what: "A short-lived pass to set up a new team after signing in.",
    kept: "Until it is used or expires.",
  },
  trial_passes: {
    group: "Sign-in and security",
    what: "A short-lived pass that lets an applicant see their trial task after signing in, stored only as a fingerprint.",
    kept: "Until it expires, 12 hours after signing in.",
  },
  email_codes: {
    group: "Sign-in and security",
    what: "Sign-in codes sent by email, stored only as fingerprints, with how many tries were made.",
    kept: "Until it is used or expires.",
  },
  join_attempts: {
    group: "Sign-in and security",
    what: "Counts of attempts, used to slow down guessing.",
    kept: "Only for the current time window; each new window replaces it.",
  },
  audit_log: {
    group: "Sign-in and security",
    what: "Who did what to whom: role changes, access, exports, deletions. Ids and kinds of action, not the text of tasks.",
    kept: WITH_TEAM,
  },
  oauth_clients: {
    group: "Sign-in and security",
    what: "Apps, such as Claude, that can be connected to a team.",
    kept: "While the app is in use.",
  },
  oauth_codes: {
    group: "Sign-in and security",
    what: "One-time codes used while you connect an app, stored as fingerprints.",
    kept: "Until it is used or expires.",
  },
  connector_grants: {
    group: "Sign-in and security",
    what: "Apps you connected to your team, what they may do and when they were last used.",
    kept: "Until you disconnect the app.",
  },
  connector_tokens: {
    group: "Sign-in and security",
    what: "Fingerprints of a connected app's keys (never the keys).",
    kept: "Until they expire or the app is disconnected.",
  },

  // Running the service
  email_log: {
    group: "Running the service",
    what: "Emails we sent: which kind, to whom (as a fingerprint of the address) and whether it arrived.",
    kept: WITH_TEAM,
  },
  email_suppressions: {
    group: "Running the service",
    what: "Fingerprints of addresses that bounced or asked to stop, so we never email them again.",
    kept: "For as long as TishU runs, so the address stays protected.",
  },
  ai_usage: {
    group: "Running the service",
    what: "How much AI each feature used and what it cost. Not the text of the prompt or answer.",
    kept: WITH_TEAM,
  },
  billing_events: {
    group: "Running the service",
    what: "Messages from the payment provider about the team's subscription.",
    kept: WITH_TEAM,
  },
  cron_runs: {
    group: "Running the service",
    what: "When each background job last ran.",
    kept: "Replaced on each run.",
  },
  waitlist: {
    group: "Running the service",
    what: "Emails left on the waitlist, the team size and the note.",
    kept: "Until TishU opens to you, or you ask to be taken off.",
  },
  deleted_teams: {
    group: "Running the service",
    what: "That a team was deleted: when, and how many rows and files were removed. No names and no content.",
    kept: "For as long as TishU runs, as proof of deletion.",
  },
  operator_sessions: {
    group: "Running the service",
    what: "Sign-ins to TishU's own operator console, by the people who run TishU. Not your team's.",
    kept: "One hour; cleared daily after that.",
  },
  operator_audit: {
    group: "Running the service",
    what: "What TishU's operators did and why: a plan granted, a team suspended or restored, a waitlist place approved. It names the team, never its content.",
    kept: "For as long as TishU runs, as a record of what operators did.",
  },
  monitor_counts: {
    group: "Running the service",
    what: "How many server errors happened in each five minutes, so TishU's operators hear when something breaks. Numbers only.",
    kept: "One day.",
  },
  monitor_alerts: {
    group: "Running the service",
    what: "Whether each of TishU's own alerts is on, since when, and what it measured, in numbers. Nothing about your team.",
    kept: "For as long as TishU runs, one row for each kind of alert.",
  },
  status_note: {
    group: "Running the service",
    what: 'The note TishU\'s operators show everyone when something is wrong, such as "Email is slow today".',
    kept: "Until an operator clears it.",
  },
};

/** Not in the Drizzle schema: the search index, a virtual table its migration makes. */
export const EXTRA_STORE_NOTES: Record<string, StoreNote & { fields: string[] }> = {
  search_index: {
    group: "Your team's work",
    what: "A copy of task, guide, comment and decision text, so search is fast.",
    kept: WITH_TEAM,
    fields: ["kind", "ref_id", "project_id", "text"],
  },
};
