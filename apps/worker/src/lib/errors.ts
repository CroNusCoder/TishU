/**
 * Step 1.04: error replies are `{ error, message, requestId }`. `error` is a stable code the app checks; `message`
 * says what happened in plain words; `requestId` matches the logs. A code missing here gets the general message.
 */
const MESSAGES: Record<string, string> = {
  bad_json: "That request couldn't be read. Try again.",
  read_only:
    "TishU is read-only for a short while, so changes can't be saved. You can still look at everything.",
  bad_request: "Something in that request isn't right. Check it and try again.",
  bad_data: "Something in that request isn't right. Check it and try again.",
  bad_move: "That can't be moved there.",
  bad_origin: "That request came from another site, so it was blocked.",
  bad_ttl: "Pick one of the times offered.",
  // Sign-in outcomes (step 1.06). They reach the sign-in screen in its address, not as API replies.
  cancelled: "Sign-in was cancelled. Try again when you're ready.",
  file_size_unknown: "That file's size couldn't be read. Try again.",
  file_type: "That kind of file can't be uploaded.",
  too_many_away: "That is a lot of away days already. Remove some before adding more.",
  bad_files: "One of those files isn't yours to hand in on this task, or was handed in already.",
  files_not_set_up: "Files can't be opened yet: the files address isn't set up.",
  forbidden: "You don't have access to that.",
  review_published: "This review is already published, so it stays as it is.",
  // Step 4.08.
  month_in_future: "That month hasn't happened yet, so there's nothing to write about.",
  goal_limit:
    "This quarter already has 5 active goals. Mark one done or dropped, or archive it, to make room.",
  decision_locked:
    "A decision can only be corrected in the first 24 hours. Record a newer decision to replace it.",
  decision_superseded: "A newer decision has already replaced this one.",
  gone: "That's gone. It was opened already or it ran out of time.",
  invalid_code: "That code didn't work. Check it and try again.",
  json_required: "That request needs to be sent as JSON.",
  // Step 3.08: the live connection. The app falls back to checking every 30 seconds; nobody sees these.
  upgrade_required: "That address only takes a live connection.",
  live_unavailable:
    "Live updates aren't available right now. TishU will check for changes instead.",
  // Step 3.09: quick capture.
  too_many_captures:
    "You have 200 drafts in Captured. Make some into tasks or delete them to make room.",
  too_many_capture_files: "A draft holds up to 5 files. Make it a task to add more.",
  too_many_views: "You have 50 saved views. Delete one to save another.",
  already_revoked: "That person's access is already turned off.",
  already_ended: "That person has already left the team.",
  bad_handover:
    "Something in this handover has changed since you opened it. Reload and choose again.",
  edited_elsewhere: "Someone else saved this while you were editing. Reload to see their version.",
  status_not_allowed:
    "This task can't move to that status right now. Reload to see where it stands.",
  no_reviewer: "This task has no reviewer, so mark it done when it's finished.",
  not_blocked: "This check-in doesn't say anything is blocking them.",
  already_reviewed: "Someone has already reviewed this. Reload to see their answer.",
  email_taken: "Someone in this team already uses that email.",
  too_many_skills:
    "This team has a lot of skills already. Pick one from the list instead of adding another.",
  handle_taken: "Someone already uses that address for their portfolio. Try another.",
  bad_tasks: "One of those tasks isn't among this person's approved work in those dates.",
  last_owner: "The team needs at least one owner, so this can't be changed.",
  // Step 5.01: self-serve teams.
  slug_taken: "Another team already uses that address. Try another.",
  waitlist_pending:
    "Your place on the waitlist hasn't been approved yet. You can start a team once it is.",
  not_on_waitlist:
    "Creating a team is by invitation for now. Join the waitlist and we'll let you know.",
  too_many_teams: "You've created as many teams as one person can. Ask us if you need more.",
  sole_owner: "You're this team's only owner. Make someone else the owner before you leave.",
  not_eligible: "Only someone who is active in this team, and not a guest, can become its owner.",
  // Step 5.02: email.
  email_off: "Email isn't set up here yet. Copy the invite and send it yourself.",
  not_invited: "They've already signed in, so there's no invite to send.",
  no_email: "Add their Google address first.",
  invite_too_soon: "An invite went to them a few minutes ago. Give it a little while to arrive.",
  email_failed:
    "The email service didn't take it. Try again in a few minutes, or copy the invite instead.",
  bad_signature: "That request's signature didn't check out, so it was ignored.",
  // Step 5.03: more ways to sign in.
  email_sign_in_off: "Signing in with an email code isn't set up here yet. Use another way in.",
  wrong_code: "That code didn't work. Check the newest email from TishU, or ask for a new code.",
  last_method: "That's your only way to sign in. Add another before you remove it.",
  current_method: "You're signed in that way right now. Sign in another way first, then remove it.",
  sign_in_method_not_allowed:
    "That team doesn't allow the way you signed in. Sign out and sign in another way to open it.",
  method: "That action isn't allowed here.",
  not_found: "We couldn't find that.",
  not_revoked: "That person still has access, so there's nothing to restore.",
  not_yourself: "You can't do that to your own account. Ask another owner.",
  server_error: "Something went wrong on our side. Try again in a minute.",
  taken: "That's already taken.",
  too_large: "That's too big to send.",
  too_many: "Too many sign-in tries. Wait a few minutes and try again.",
  rate_limited: "Too many requests. Wait a minute and try again.",
  too_many_attempts: "Too many tries. Wait a few minutes and try again.",
  too_many_tries: "Too many wrong passcodes. Wait 15 minutes and try again.",
  passcode_required: "This link needs its passcode.",
  too_many_share_links:
    "Your team has as many live share links as it can. Revoke one to make another.",
  too_many_searches: "Too many searches at once. Wait a moment and try again.",
  too_many_uploads: "Too many uploads at once. Wait a moment and try again.",
  unauthorized: "Sign in to continue.",
  unavailable: "Sign-in isn't set up here yet.",
  // Step 4.01: AI. A feature that gets ai_unavailable also gets a reason; the app shows the shared message for it.
  ai_unavailable: "AI isn't available right now. You can still do this yourself.",
  ai_budget_too_high: "That's more than this deployment lets a team spend on AI each month.",
  // Step 4.03.
  language_not_offered:
    "Your team doesn't offer that language. An owner can add it on the AI page.",
  // Step 5.04: plan limits. Nothing already there is touched; the Usage page says what the next plan gives.
  plan_limit_members:
    "Your team has all the people its plan allows. Someone leaving frees a place, or the owner can see a bigger plan on the Usage page.",
  plan_limit_guests:
    "Your team has all the guests its plan allows. Removing one frees a place, or the owner can see a bigger plan on the Usage page.",
  plan_limit_storage:
    "That file would take your team past its plan's storage. Deleting old files frees room, or the owner can see a bigger plan on the Usage page.",
  plan_limit_ai: "That's more AI each month than your team's plan gives.",
  plan_limit_share_links:
    "Your team has all the outside share links its plan allows. Turning one off frees a place.",
  plan_limit_history: "Your team's plan doesn't go back that far on the map.",
  // Step 5.05: paying for a plan.
  billing_off: "Online payment isn't set up for TishU yet.",
  billing_already_paid:
    "Your team already has a paid plan. Manage it from Plan and usage instead of paying again.",
  billing_no_customer: "Your team hasn't paid for a plan yet, so there's nothing to manage.",
  billing_provider_error:
    "The payment service didn't answer properly. Nothing was charged. Try again in a minute.",
  // Step 5.06: exports and deleting.
  export_in_progress: "An export is already being made. It will be ready to download soon.",
  export_limit: "That's 3 exports in a day, the most allowed. Try again tomorrow.",
  export_not_ready:
    "That export isn't ready to download. It may still be building, or it has expired.",
  team_deleting:
    "This team is being deleted, so nothing can be changed. Only the owner can undo it, from Team data.",
  team_name_mismatch: "That isn't the team's name. Type it exactly to confirm.",
  billing_still_active:
    "Your team still has a paid plan. Cancel it from Plan and usage first, so you aren't charged after the team is gone.",
  // Step 5.07: the operator console.
  team_suspended:
    "This team is paused by the people who run TishU, so nothing can be changed for now. You can still look at everything and download your data.",
  operator_billing_active:
    "This team pays through its subscription, so its plan follows the payments. Change it at the payment provider instead.",
  operator_until_past: "That day has already ended for this team. Pick a later day.",
  operator_already_suspended: "This team is already suspended.",
  operator_not_suspended: "This team isn't suspended.",
  operator_already_approved: "This signup was approved already.",
  operator_no_status_note: "There's no status note to clear.",
  erase_needs_removal:
    "Remove this person from the team first. Only someone who has left can be erased.",
  erase_name_mismatch: "That isn't their name. Type it exactly to confirm.",
  member_erased:
    "This person's details were erased, so they can't be brought back. Add them again as new.",
  // Template gallery (step 5.11).
  too_many_pending:
    "Your team has 10 templates waiting for review. Wait for those, or withdraw one, before sending more.",
  gallery_too_large:
    "This template is too long for the gallery. Shorten its steps or guides and try again.",
  operator_gallery_wrong_status:
    "Someone already dealt with this one. Reload to see where it stands.",
  // Hiring (step 5.12).
  trial_needs_project: "Pick a project for the trial task to go in.",
  too_many_openings: "Your team has 20 open openings. Close one before opening another.",
  no_trial_task:
    "This opening has no trial task set up. Pick a template and a project for it first.",
  no_trial_pass: "Sign in with the address you applied with to see your trial task.",
  trial_not_created: "The trial task couldn't be made. Try again in a moment.",
  // Claude connector consent (step 3.01).
  oauth_client: "That app isn't known to TishU. Start connecting again from Claude.",
  oauth_redirect: "That app asked to send you somewhere TishU doesn't allow, so it was stopped.",
  oauth_request: "That connection request isn't complete. Start connecting again from Claude.",
};

export function errorMessage(code: string) {
  return MESSAGES[code] ?? "Something went wrong. Try again.";
}

export function knownErrorCodes() {
  return Object.keys(MESSAGES);
}
