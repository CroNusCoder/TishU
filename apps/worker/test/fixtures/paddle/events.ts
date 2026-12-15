/**
 * Step 5.05: webhook bodies in the shape Paddle Billing sends (developer.paddle.com, webhooks: subscription.created,
 * subscription.updated, subscription.past_due, subscription.canceled, transaction.completed), trimmed to the fields
 * TishU reads plus a few it doesn't, so the parser is shown to ignore extras. Ids are made up in Paddle's formats.
 *
 * To check them against the real thing, send the same events from Paddle's webhook simulator to staging and compare
 * the bodies kept in billing_events (docs/plans/5.05.md, "You check").
 */

export const TEAM_PRICE = "pri_01jteamplan0000000000000000";
export const OTHER_PRICE = "pri_01jsomethingelse00000000000";
export const CUSTOMER = "ctm_01jcustomer000000000000000";
export const SUBSCRIPTION = "sub_01jsubscription0000000000a";
export const SECOND_SUBSCRIPTION = "sub_01jsubscription0000000000b";

const DAY = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

type SubOptions = {
  eventId: string;
  type:
    | "subscription.created"
    | "subscription.activated"
    | "subscription.updated"
    | "subscription.past_due"
    | "subscription.paused"
    | "subscription.canceled";
  status: "trialing" | "active" | "past_due" | "paused" | "canceled";
  teamId: string;
  occurredAt: number;
  periodStart?: number;
  periodEnd?: number;
  subscriptionId?: string;
  priceId?: string;
  scheduledCancelAt?: number;
  canceledAt?: number;
};

export function subscriptionEvent(o: SubOptions) {
  const start = o.periodStart ?? o.occurredAt;
  const end = o.periodEnd ?? start + 30 * DAY;
  const ended = o.status === "canceled" || o.status === "paused";
  return {
    event_id: o.eventId,
    event_type: o.type,
    occurred_at: iso(o.occurredAt),
    notification_id: `ntf_${o.eventId.slice(4)}`,
    data: {
      id: o.subscriptionId ?? SUBSCRIPTION,
      status: o.status,
      customer_id: CUSTOMER,
      address_id: "add_01jaddress0000000000000000",
      business_id: null,
      currency_code: "USD",
      created_at: iso(start),
      updated_at: iso(o.occurredAt),
      started_at: iso(start),
      first_billed_at: iso(start),
      next_billed_at: ended ? null : iso(end),
      paused_at: o.status === "paused" ? iso(o.occurredAt) : null,
      canceled_at: o.status === "canceled" ? iso(o.canceledAt ?? o.occurredAt) : null,
      collection_mode: "automatic",
      billing_details: null,
      current_billing_period: ended ? null : { starts_at: iso(start), ends_at: iso(end) },
      billing_cycle: { interval: "month", frequency: 1 },
      scheduled_change:
        o.scheduledCancelAt === undefined
          ? null
          : { action: "cancel", effective_at: iso(o.scheduledCancelAt), resume_at: null },
      items: [
        {
          status: "active",
          quantity: 1,
          recurring: true,
          created_at: iso(start),
          updated_at: iso(o.occurredAt),
          previously_billed_at: iso(start),
          next_billed_at: ended ? null : iso(end),
          price: {
            id: o.priceId ?? TEAM_PRICE,
            product_id: "pro_01jteamproduct0000000000000",
            description: "Team plan, monthly",
            unit_price: { amount: "1500", currency_code: "USD" },
          },
        },
      ],
      custom_data: { team_id: o.teamId },
      discount: null,
    },
  };
}

export function transactionCompleted(eventId: string, teamId: string, occurredAt: number) {
  return {
    event_id: eventId,
    event_type: "transaction.completed",
    occurred_at: iso(occurredAt),
    notification_id: `ntf_${eventId.slice(4)}`,
    data: {
      id: "txn_01jtransaction00000000000000",
      status: "completed",
      customer_id: CUSTOMER,
      subscription_id: SUBSCRIPTION,
      origin: "subscription_recurring",
      custom_data: { team_id: teamId },
      details: { totals: { total: "1500", currency_code: "USD" } },
    },
  };
}
