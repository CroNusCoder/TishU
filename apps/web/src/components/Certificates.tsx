import {
  ApiError,
  type Certificate,
  type CertificateDetailResponse,
  certificateDetailResponseSchema,
  certificateFactsResponseSchema,
  certificateIdResponseSchema,
  CERTIFICATE_KIND_LABELS,
  type CertificateKind,
  type CertificateSettings,
  certificateSettingsSchema,
  certificatesResponseSchema,
  fillCertificateText,
  formatCertificateDay,
  listMembersResponseSchema,
  MAX_SHOWN_TASKS,
  okResponseSchema,
  type PortfolioSettings,
  portfolioSettingsSchema,
  type PublicPortfolioResponse,
  queryKeys,
  type VerifyResponse,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { BackIcon, PlusIcon } from "@/components/icons";
import { Markdown } from "@/components/Markdown";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { qrPath, suggestHandle } from "@/lib/certificates";
import { useCan, useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 2.11: certificates and experience letters, their printable sheets, the verify page and portfolios.

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-button px-4 text-md font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground no-underline hover:text-foreground disabled:cursor-default disabled:opacity-60";

export const certificatesQuery = {
  queryKey: queryKeys.certificates,
  queryFn: () => api.get(certificatesResponseSchema, "/api/certificates"),
};

const certificateQuery = (id: string) => ({
  queryKey: queryKeys.certificate(id),
  queryFn: () => api.get(certificateDetailResponseSchema, `/api/certificates/${id}`),
});

const portfolioQuery = {
  queryKey: queryKeys.portfolio,
  queryFn: () => api.get(portfolioSettingsSchema, "/api/portfolio"),
};

const errorText = (error: unknown) =>
  error instanceof ApiError && error.message ? error.message : "That didn't work. Try again.";

const verifyUrl = (publicId: string) => `${window.location.origin}/verify/${publicId}`;

function dateRange(fromDay: string, toDay: string) {
  return `${formatCertificateDay(fromDay)} to ${formatCertificateDay(toDay)}`;
}

function statusOf(certificate: Certificate) {
  if (certificate.revokedAt !== null) return { label: "Revoked", tone: "text-danger" };
  if (certificate.hiddenAt !== null)
    return { label: "Hidden from portfolio", tone: "text-muted-foreground" };
  return { label: "Valid", tone: "text-ok" };
}

/** `/certificates`: everyone's own certificates and portfolio switch; owners and admins also issue and set the words. */
export function CertificatesScreen() {
  const canIssue = useCan("issue_certificates");
  const me = useMe();
  const list = useQuery(certificatesQuery);
  const mine = list.data?.certificates.filter((c) => c.member.id === me?.member.id) ?? [];
  const others = list.data?.certificates.filter((c) => c.member.id !== me?.member.id) ?? [];

  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title font-bold tracking-[-0.02em]">Certificates</h1>
        {canIssue && (
          <Link to="/certificates/new" className={primary}>
            <PlusIcon size={18} />
            Issue
          </Link>
        )}
      </div>
      {list.isPending && <ListSkeleton className="max-w-xl" />}
      {list.isError && (
        <p role="alert" className="text-sm text-danger">
          We couldn&apos;t load certificates. Reload to try again.
        </p>
      )}
      <div className="flex flex-col gap-[22px] lg:grid lg:grid-cols-2 lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-[22px]">
          {list.data && (
            <CertificateList
              title="Yours"
              certificates={mine}
              empty="None yet. When an owner or admin issues you a certificate or letter, it appears here."
            />
          )}
          {canIssue && list.data && (
            <CertificateList
              title="Issued to others"
              certificates={others}
              empty="Nothing issued yet. Use Issue to make one from someone's approved work."
              showName
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-[22px]">
          <PortfolioCard hasCertificates={mine.some((c) => c.revokedAt === null)} />
          {canIssue && <CertificateWording />}
        </div>
      </div>
    </div>
  );
}

function CertificateList({
  title,
  certificates,
  empty,
  showName = false,
}: {
  title: string;
  certificates: Certificate[];
  empty: string;
  showName?: boolean;
}) {
  return (
    <section className="flex max-w-xl flex-col gap-2.5">
      <h2 className={sectionTitle}>{title}</h2>
      {certificates.length === 0 ? (
        <p className="text-sm leading-normal text-muted-foreground">{empty}</p>
      ) : (
        <ul className={card}>
          {certificates.map((certificate, index) => {
            const status = statusOf(certificate);
            return (
              <li key={certificate.id} className={index > 0 ? "border-t border-muted" : ""}>
                <Link
                  to="/certificates/$id"
                  params={{ id: certificate.id }}
                  data-testid="certificate-row"
                  className="flex min-h-[54px] flex-col justify-center gap-0.5 px-3.5 py-2.5 text-foreground no-underline hover:text-foreground"
                >
                  <span className="text-md font-semibold">
                    {showName ? `${certificate.member.name} · ` : ""}
                    {CERTIFICATE_KIND_LABELS[certificate.kind]}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {certificate.roleTitle} · {dateRange(certificate.fromDay, certificate.toDay)} ·{" "}
                    <span className={status.tone}>{status.label}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Their public page. Off until they turn it on; kept out of search engines unless they allow it. */
function PortfolioCard({ hasCertificates }: { hasCertificates: boolean }) {
  const queryClient = useQueryClient();
  const me = useMe();
  const settings = useQuery(portfolioQuery);
  if (settings.isPending) return <ListSkeleton className="max-w-xl" />;
  if (!settings.data) return null;
  return (
    <PortfolioForm
      key={JSON.stringify(settings.data)}
      saved={settings.data}
      suggested={suggestHandle(me?.member.name ?? "")}
      hasCertificates={hasCertificates}
      onSaved={(next) => queryClient.setQueryData(queryKeys.portfolio, next)}
    />
  );
}

function PortfolioForm({
  saved,
  suggested,
  hasCertificates,
  onSaved,
}: {
  saved: PortfolioSettings;
  suggested: string;
  hasCertificates: boolean;
  onSaved: (next: PortfolioSettings) => void;
}) {
  const [on, setOn] = useState(saved.on);
  const [handle, setHandle] = useState(saved.handle ?? suggested);
  const [indexable, setIndexable] = useState(saved.indexable);
  const save = useMutation({
    mutationFn: (next: { on: boolean; handle: string; indexable: boolean }) =>
      api.put(portfolioSettingsSchema, "/api/portfolio", next),
    onSuccess: onSaved,
  });
  const address = `${window.location.origin}/p/${handle.trim().toLowerCase()}`;
  const changed =
    on !== saved.on ||
    indexable !== saved.indexable ||
    handle.trim().toLowerCase() !== saved.handle;

  return (
    <section className="flex max-w-xl flex-col gap-2.5">
      <h2 className={sectionTitle}>Your portfolio</h2>
      <form
        className={cn(card, "gap-3 p-3.5")}
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({ on, handle, indexable });
        }}
      >
        <p className="text-sm leading-normal text-muted-foreground">
          A public page that lists your certificates and the work your team chose to show. Nobody
          sees it until you turn it on, and you can turn it off at any time.
        </p>
        <label className="flex min-h-11 items-center justify-between gap-3 text-md">
          Public page on
          <input
            type="checkbox"
            checked={on}
            onChange={(event) => setOn(event.target.checked)}
            className="size-5 accent-[var(--button)]"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Address</span>
          <input
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            className={field}
            autoCapitalize="none"
            spellCheck={false}
            maxLength={40}
          />
          <span className="text-xs break-all text-muted-foreground">{address}</span>
        </label>
        <label className="flex min-h-11 items-center justify-between gap-3 text-md">
          Let search engines list it
          <input
            type="checkbox"
            checked={indexable}
            onChange={(event) => setIndexable(event.target.checked)}
            className="size-5 accent-[var(--button)]"
          />
        </label>
        {on && !hasCertificates && (
          <p className="text-sm text-muted-foreground">
            You have no certificates yet, so the page will say so until one is issued.
          </p>
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-danger">
            {errorText(save.error)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={primary} disabled={!changed || save.isPending}>
            Save portfolio
          </button>
          {saved.on && saved.handle && (
            <a href={`/p/${saved.handle}`} className={secondary} target="_blank" rel="noreferrer">
              Open page
            </a>
          )}
        </div>
      </form>
    </section>
  );
}

/** The signatory and the words on every certificate and letter. Owners and admins only. */
function CertificateWording() {
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: queryKeys.certificateSettings,
    queryFn: () => api.get(certificateSettingsSchema, "/api/certificates/settings"),
  });
  if (!settings.data) return null;
  return (
    <WordingForm
      key={JSON.stringify(settings.data)}
      saved={settings.data}
      onSaved={(next) => {
        queryClient.setQueryData(queryKeys.certificateSettings, next);
        void queryClient.invalidateQueries({ queryKey: queryKeys.certificates });
      }}
    />
  );
}

function WordingForm({
  saved,
  onSaved,
}: {
  saved: CertificateSettings;
  onSaved: (next: CertificateSettings) => void;
}) {
  const [values, setValues] = useState(saved);
  const save = useMutation({
    mutationFn: () => api.put(certificateSettingsSchema, "/api/certificates/settings", values),
    onSuccess: onSaved,
  });
  const set = (key: keyof CertificateSettings) => (value: string) =>
    setValues((current) => ({ ...current, [key]: value }));

  return (
    <section className="flex max-w-xl flex-col gap-2.5">
      <h2 className={sectionTitle}>Certificate wording</h2>
      <form
        className={cn(card, "gap-3 p-3.5")}
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Signed by"
            value={values.signatoryName}
            onChange={set("signatoryName")}
          />
          <TextField
            label="Their title"
            value={values.signatoryTitle}
            onChange={set("signatoryTitle")}
          />
        </div>
        <TextArea
          label="Certificate text"
          value={values.certificateText}
          onChange={set("certificateText")}
          rows={4}
        />
        <TextArea
          label="Letter text"
          value={values.letterText}
          onChange={set("letterText")}
          rows={7}
        />
        <p className="text-xs leading-normal text-muted-foreground">
          {"{name}, {role}, {team}, {from} and {to} are filled in on each one. **Bold** works."}
        </p>
        {save.isError && (
          <p role="alert" className="text-sm text-danger">
            {errorText(save.error)}
          </p>
        )}
        <button type="submit" className={cn(primary, "self-start")} disabled={save.isPending}>
          Save wording
        </button>
      </form>
    </section>
  );
}

function TextField({
  label,
  value,
  onChange,
  maxLength = 80,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className={fieldLabel}>{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={field}
        maxLength={maxLength}
      />
    </label>
  );
}

function TextArea({
  label,
  value,
  onChange,
  rows,
  maxLength = 4000,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
  maxLength?: number;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className={fieldLabel}>{label}</span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        maxLength={maxLength}
        className={cn(field, "py-2 leading-normal")}
      />
    </label>
  );
}

/**
 * `/certificates/new`: pick the person, see what their approved work says, edit the summary and pick the tasks to
 * show, preview it, then issue. Nothing is saved, and nothing is public, until Issue.
 */
export function IssueCertificate({ initialMemberId }: { initialMemberId?: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe();
  const people = useQuery({
    queryKey: queryKeys.members,
    queryFn: () => api.get(listMembersResponseSchema, "/api/members"),
  });
  const candidates =
    people.data?.members.filter((m) => m.role !== "guest" && m.status !== "invited") ?? [];
  const [memberId, setMemberId] = useState(initialMemberId ?? "");
  const [kind, setKind] = useState<CertificateKind>("certificate");
  const [roleTitle, setRoleTitle] = useState("");
  const [days, setDays] = useState<{ fromDay: string; toDay: string } | null>(null);
  const [summaryMd, setSummaryMd] = useState("");
  const [taskIds, setTaskIds] = useState<string[]>([]);
  const [previewing, setPreviewing] = useState(false);

  const query = days ? `&fromDay=${days.fromDay}&toDay=${days.toDay}` : "";
  const facts = useQuery({
    queryKey: queryKeys.certificateFacts(memberId, days?.fromDay ?? "", days?.toDay ?? ""),
    queryFn: () =>
      api.get(
        certificateFactsResponseSchema,
        `/api/certificates/facts?memberId=${memberId}${query}`,
      ),
    enabled: Boolean(memberId),
  });
  const wording = useQuery({
    queryKey: queryKeys.certificateSettings,
    queryFn: () => api.get(certificateSettingsSchema, "/api/certificates/settings"),
  });
  const shownDays =
    days ?? (facts.data ? { fromDay: facts.data.fromDay, toDay: facts.data.toDay } : null);
  const issue = useMutation({
    mutationFn: () =>
      api.post(certificateIdResponseSchema, "/api/certificates", {
        memberId,
        kind,
        roleTitle,
        fromDay: shownDays?.fromDay,
        toDay: shownDays?.toDay,
        summaryMd,
        taskIds,
      }),
    onSuccess: async ({ id }) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.certificates });
      await navigate({ to: "/certificates/$id", params: { id } });
    },
  });

  const pickPerson = (id: string) => {
    setMemberId(id);
    setDays(null);
    setTaskIds([]);
    setPreviewing(false);
  };
  const toggleTask = (id: string) =>
    setTaskIds((current) =>
      current.includes(id)
        ? current.filter((t) => t !== id)
        : [...current, id].slice(0, MAX_SHOWN_TASKS),
    );
  const ready = Boolean(memberId && roleTitle.trim() && shownDays && facts.data);

  const preview: CertificateDetailResponse | null =
    ready && facts.data && shownDays && me && wording.data
      ? {
          certificate: {
            id: "preview",
            publicId: "",
            kind,
            member: facts.data.member,
            roleTitle: roleTitle.trim(),
            fromDay: shownDays.fromDay,
            toDay: shownDays.toDay,
            summaryMd,
            facts: {
              ...facts.data.facts,
              taskTitles: taskIds
                .map((id) => facts.data.candidates.find((c) => c.taskId === id)?.title)
                .filter((t): t is string => Boolean(t)),
            },
            issuedBy: me.member.name,
            issuedAt: 0,
            revokedAt: null,
            hiddenAt: null,
          },
          team: { name: me.team.name },
          settings: wording.data,
        }
      : null;

  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <div className="flex items-center gap-2">
        <Link
          to="/certificates"
          aria-label="Back to certificates"
          className="flex size-11 items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">Issue a certificate</h1>
      </div>

      {previewing && preview ? (
        <div className="flex flex-col gap-4">
          <p className="max-w-xl text-sm leading-normal text-muted-foreground">
            This is how it will look. Nothing is saved or public until you issue it. Once issued,
            anyone with its link can check it, and you can revoke it later.
          </p>
          <CertificateSheet detail={preview} preview />
          {issue.isError && (
            <p role="alert" className="text-sm text-danger">
              {errorText(issue.error)}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={secondary} onClick={() => setPreviewing(false)}>
              Back to edit
            </button>
            <button
              type="button"
              className={primary}
              onClick={() => issue.mutate()}
              disabled={issue.isPending}
            >
              Issue {kind === "letter" ? "letter" : "certificate"}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="flex max-w-xl flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) setPreviewing(true);
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className={fieldLabel}>Person</span>
            <select
              value={memberId}
              onChange={(e) => pickPerson(e.target.value)}
              className={field}
              required
            >
              <option value="">Pick someone</option>
              {candidates.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.status === "ended" ? " (left)" : m.status === "revoked" ? " (access off)" : ""}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="flex flex-col gap-1.5">
            <legend className={cn(fieldLabel, "mb-1.5")}>Kind</legend>
            <div className="grid grid-cols-2 gap-2">
              {(["certificate", "letter"] as const).map((k) => (
                <label
                  key={k}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-2 text-base font-semibold",
                    kind === k
                      ? "border-button bg-accent text-link"
                      : "border-border bg-background",
                  )}
                >
                  <input
                    type="radio"
                    name="kind"
                    value={k}
                    checked={kind === k}
                    onChange={() => setKind(k)}
                    className="sr-only"
                  />
                  {CERTIFICATE_KIND_LABELS[k]}
                </label>
              ))}
            </div>
          </fieldset>
          <TextField label="Role" value={roleTitle} onChange={setRoleTitle} />
          {memberId && facts.isPending && <ListSkeleton />}
          {facts.isError && (
            <p role="alert" className="text-sm text-danger">
              {errorText(facts.error)}
            </p>
          )}
          {shownDays && facts.data && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className={fieldLabel}>From</span>
                  <input
                    type="date"
                    value={shownDays.fromDay}
                    max={shownDays.toDay}
                    onChange={(e) =>
                      e.target.value && setDays({ ...shownDays, fromDay: e.target.value })
                    }
                    className={field}
                  />
                </label>
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className={fieldLabel}>To</span>
                  <input
                    type="date"
                    value={shownDays.toDay}
                    min={shownDays.fromDay}
                    onChange={(e) =>
                      e.target.value && setDays({ ...shownDays, toDay: e.target.value })
                    }
                    className={field}
                  />
                </label>
              </div>
              <div data-testid="certificate-facts" className={cn(card, "gap-1 p-3.5 text-base")}>
                <div className="font-semibold">From their approved work</div>
                <FactsLine facts={facts.data.facts} />
              </div>
              <TextArea
                label="Summary"
                value={summaryMd}
                onChange={setSummaryMd}
                rows={4}
                maxLength={2000}
              />
              <fieldset className="flex flex-col gap-1.5">
                <legend className={cn(fieldLabel, "mb-1.5")}>
                  Tasks to show ({taskIds.length} of up to {MAX_SHOWN_TASKS})
                </legend>
                {facts.data.candidates.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No approved tasks in these dates.</p>
                ) : (
                  <div className={card}>
                    {facts.data.candidates.map((task, index) => (
                      <label
                        key={task.taskId}
                        className={cn(
                          "flex min-h-11 cursor-pointer items-center gap-3 px-3.5 py-2 text-base",
                          index > 0 && "border-t border-muted",
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={taskIds.includes(task.taskId)}
                          disabled={
                            !taskIds.includes(task.taskId) && taskIds.length >= MAX_SHOWN_TASKS
                          }
                          onChange={() => toggleTask(task.taskId)}
                          className="size-5 flex-none accent-[var(--button)]"
                        />
                        <span className="min-w-0 break-words">{task.title}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            </>
          )}
          <button type="submit" className={cn(primary, "self-start")} disabled={!ready}>
            Preview
          </button>
        </form>
      )}
    </div>
  );
}

function FactsLine({ facts }: { facts: Certificate["facts"] }) {
  const tasks = `${facts.tasksApproved} ${facts.tasksApproved === 1 ? "task" : "tasks"} approved`;
  const first = facts.tasksApproved > 0 ? `, ${facts.firstTime} on the first review` : "";
  return (
    <div className="text-muted-foreground">
      {tasks}
      {first}
      {facts.topSkills.length > 0 && <div>Top skills: {facts.topSkills.join(", ")}</div>}
    </div>
  );
}

/** `/certificates/$id`: the printable sheet, with print, hide and revoke for owners and admins. */
export function CertificateView({ id }: { id: string }) {
  const detail = useQuery(certificateQuery(id));
  const canIssue = useCan("issue_certificates");
  const queryClient = useQueryClient();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.certificate(id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.certificates, exact: true }),
    ]);
  const revoke = useMutation({
    mutationFn: () => api.post(okResponseSchema, `/api/certificates/${id}/revoke`, {}),
    onSuccess: refresh,
  });
  const hide = useMutation({
    mutationFn: (hidden: boolean) =>
      api.patch(okResponseSchema, `/api/certificates/${id}`, { hidden }),
    onSuccess: refresh,
  });

  if (detail.isError) {
    return (
      <p role="alert" className="p-5 text-base text-danger">
        We couldn&apos;t find that certificate.
      </p>
    );
  }
  if (!detail.data) return <ListSkeleton className="m-5 max-w-xl" />;
  const { certificate } = detail.data;
  const status = statusOf(certificate);

  return (
    <div className="flex flex-col gap-4 px-5 pt-6 pb-6 md:px-8 md:pt-7 md:pb-10 print:p-0">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Link
          to="/certificates"
          aria-label="Back to certificates"
          className="flex size-11 items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">
          {CERTIFICATE_KIND_LABELS[certificate.kind]} for {certificate.member.name}
        </h1>
      </div>
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <span className={cn("text-sm font-semibold", status.tone)} data-testid="certificate-status">
          {status.label}
        </span>
        <button type="button" className={secondary} onClick={() => window.print()}>
          Print or save as PDF
        </button>
        <a
          href={`/verify/${certificate.publicId}`}
          className={secondary}
          target="_blank"
          rel="noreferrer"
        >
          Verify page
        </a>
        {canIssue && certificate.revokedAt === null && (
          <>
            <button
              type="button"
              className={secondary}
              onClick={() => hide.mutate(certificate.hiddenAt === null)}
              disabled={hide.isPending}
            >
              {certificate.hiddenAt === null ? "Hide from portfolio" : "Show on portfolio"}
            </button>
            <button
              type="button"
              className={cn(secondary, "text-danger")}
              disabled={revoke.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    "Revoke this? Its verify page will say it was revoked, and it leaves their portfolio. This can't be undone.",
                  )
                ) {
                  revoke.mutate();
                }
              }}
            >
              Revoke
            </button>
          </>
        )}
      </div>
      {(revoke.isError || hide.isError) && (
        <p role="alert" className="text-sm text-danger print:hidden">
          {errorText(revoke.error ?? hide.error)}
        </p>
      )}
      <CertificateSheet detail={detail.data} />
    </div>
  );
}

/** The A4 sheet. On screen it shows as a sheet of paper in either theme; printed, it fills the page. */
export function CertificateSheet({
  detail,
  preview = false,
}: {
  detail: CertificateDetailResponse;
  preview?: boolean;
}) {
  const { certificate, team, settings } = detail;
  const words = fillCertificateText(
    certificate.kind === "letter" ? settings.letterText : settings.certificateText,
    {
      name: certificate.member.name,
      role: certificate.roleTitle,
      team: team.name,
      from: formatCertificateDay(certificate.fromDay),
      to: formatCertificateDay(certificate.toDay),
    },
  );
  const issuedDay = preview
    ? "on issue"
    : formatCertificateDay(new Date(certificate.issuedAt).toISOString().slice(0, 10));
  const url = preview ? null : verifyUrl(certificate.publicId);

  return (
    <article
      data-testid="certificate-sheet"
      aria-label={`${CERTIFICATE_KIND_LABELS[certificate.kind]} for ${certificate.member.name}`}
      className={cn(
        "paper",
        certificate.kind === "certificate" ? "paper-certificate" : "paper-letter",
      )}
    >
      <header className="paper-head">
        <div className="paper-team">{team.name}</div>
        {certificate.kind === "certificate" ? (
          <h2 className="paper-title">Certificate</h2>
        ) : (
          <div className="paper-date">{issuedDay}</div>
        )}
      </header>
      {certificate.kind === "certificate" && (
        <div className="paper-name">{certificate.member.name}</div>
      )}
      <Markdown source={words} className="paper-words" />
      {certificate.summaryMd && (
        <Markdown source={certificate.summaryMd} className="paper-summary" />
      )}
      <section className="paper-facts">
        <p>
          {certificate.facts.tasksApproved}{" "}
          {certificate.facts.tasksApproved === 1 ? "task" : "tasks"} approved
          {certificate.facts.tasksApproved > 0 &&
            `, ${certificate.facts.firstTime} on the first review`}
          .
          {certificate.facts.topSkills.length > 0 &&
            ` Skills: ${certificate.facts.topSkills.join(", ")}.`}
        </p>
        {certificate.facts.taskTitles.length > 0 && (
          <ul>
            {certificate.facts.taskTitles.map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
        )}
      </section>
      <footer className="paper-foot">
        <div className="paper-sign">
          <div className="paper-sign-line" />
          <div className="paper-sign-name">{settings.signatoryName || certificate.issuedBy}</div>
          <div>{settings.signatoryTitle || team.name}</div>
          {certificate.kind === "certificate" && <div>Issued {issuedDay}</div>}
        </div>
        <div className="paper-verify">
          {url ? <QrCode value={url} /> : <div className="paper-qr-placeholder">QR on issue</div>}
          <div className="paper-verify-text">
            Check this at
            <br />
            {url ?? "its verify link"}
          </div>
        </div>
      </footer>
      {certificate.revokedAt !== null && <div className="paper-revoked">Revoked</div>}
    </article>
  );
}

/** A QR code drawn as one SVG path: no markup from strings, nothing fetched. */
export function QrCode({ value, size = 96 }: { value: string; size?: number }) {
  const { path, viewBox } = useMemo(() => qrPath(value), [value]);
  return (
    <svg
      role="img"
      aria-label={`QR code for ${value}`}
      data-testid="verify-qr"
      width={size}
      height={size}
      viewBox={`0 0 ${viewBox} ${viewBox}`}
      shapeRendering="crispEdges"
    >
      <rect width={viewBox} height={viewBox} className="fill-paper" />
      <path d={path} className="fill-paper-ink" />
    </svg>
  );
}

const publicVerifyQuery = (publicId: string) => ({
  queryKey: ["public", "verify", publicId] as const,
  queryFn: async (): Promise<VerifyResponse | null> => {
    const res = await fetch(`/api/public/verify/${encodeURIComponent(publicId)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as VerifyResponse;
  },
  retry: false,
});

function PublicFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center bg-background px-5 py-10 text-foreground">
      <main className="flex w-full max-w-md flex-1 flex-col gap-5">{children}</main>
      <a href="/" className="mt-10 text-sm text-muted-foreground">
        Made with TishU
      </a>
    </div>
  );
}

/** `/verify/$publicId`, for anyone: who, what, when, and whether it still stands. Nothing else. */
export function VerifyPage({ publicId }: { publicId: string }) {
  const result = useQuery(publicVerifyQuery(publicId));
  return (
    <PublicFrame>
      <meta name="robots" content="noindex" />
      <h1 className="text-title font-bold tracking-[-0.02em]">Check a certificate</h1>
      {result.isPending && <ListSkeleton />}
      {result.isError && (
        <p role="alert" className="text-base text-danger">
          We couldn&apos;t check it just now. Try again in a minute.
        </p>
      )}
      {result.data === null && (
        <p role="alert" data-testid="verify-result" className="text-base leading-normal">
          We couldn&apos;t find a certificate at this address. Check that the link is complete.
        </p>
      )}
      {result.data && (
        <div data-testid="verify-result" className={cn(card, "gap-3 p-4")}>
          <div
            className={cn(
              "self-start rounded-lg px-2.5 py-1 text-sm font-bold",
              result.data.status === "valid" ? "bg-ok-soft text-ok" : "bg-danger-soft text-danger",
            )}
          >
            {result.data.status === "valid" ? "Valid" : "Revoked"}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-base">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-semibold">{result.data.name}</dd>
            <dt className="text-muted-foreground">Team</dt>
            <dd>{result.data.team}</dd>
            <dt className="text-muted-foreground">Kind</dt>
            <dd>{CERTIFICATE_KIND_LABELS[result.data.kind]}</dd>
            <dt className="text-muted-foreground">Role</dt>
            <dd>{result.data.roleTitle}</dd>
            <dt className="text-muted-foreground">Dates</dt>
            <dd>{dateRange(result.data.fromDay, result.data.toDay)}</dd>
            <dt className="text-muted-foreground">Issued</dt>
            <dd>
              {formatCertificateDay(new Date(result.data.issuedAt).toISOString().slice(0, 10))}
            </dd>
          </dl>
        </div>
      )}
    </PublicFrame>
  );
}

/** `/p/$handle`, for anyone, while its owner keeps it on. */
export function PortfolioPage({ handle }: { handle: string }) {
  const result = useQuery({
    queryKey: ["public", "portfolio", handle] as const,
    queryFn: async (): Promise<PublicPortfolioResponse | null> => {
      const res = await fetch(`/api/public/portfolio/${encodeURIComponent(handle)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as PublicPortfolioResponse;
    },
    retry: false,
  });
  return (
    <PublicFrame>
      {result.data?.indexable !== true && <meta name="robots" content="noindex" />}
      {result.isPending && <ListSkeleton />}
      {result.isError && (
        <p role="alert" className="text-base text-danger">
          We couldn&apos;t load this page just now. Try again in a minute.
        </p>
      )}
      {result.data === null && (
        <>
          <h1 className="text-title font-bold tracking-[-0.02em]">Page not found</h1>
          <p className="text-base leading-normal text-muted-foreground">
            There&apos;s no portfolio at this address, or its owner has turned it off.
          </p>
        </>
      )}
      {result.data && (
        <>
          <div className="flex flex-col gap-1">
            <h1 className="text-title font-bold tracking-[-0.02em]">{result.data.name}</h1>
            <div className="text-md text-muted-foreground">{result.data.team}</div>
          </div>
          {result.data.items.length === 0 ? (
            <p className="text-base text-muted-foreground">Nothing to show yet.</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {result.data.items.map((item) => (
                <li
                  key={item.publicId}
                  data-testid="portfolio-item"
                  className={cn(card, "gap-2 p-4")}
                >
                  <div className="text-md font-semibold">
                    {CERTIFICATE_KIND_LABELS[item.kind]} · {item.roleTitle}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {dateRange(item.fromDay, item.toDay)}
                  </div>
                  {item.taskTitles.length > 0 && (
                    <ul className="list-disc pl-5 text-base">
                      {item.taskTitles.map((title) => (
                        <li key={title}>{title}</li>
                      ))}
                    </ul>
                  )}
                  <a
                    href={`/verify/${item.publicId}`}
                    className="min-h-11 content-center text-sm font-semibold"
                  >
                    Check it
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </PublicFrame>
  );
}
